// RAG answering: question -> query embedding -> pgvector search restricted to the caller's documents ->
// context selection -> GPT-OSS answer with numbered citations. Informational only: the model has no tools
// and this service has no write path, so it cannot change claims, policies, payments or customer data.
import { createHash } from 'node:crypto';
import { AppError, type Db, type Logger, type Principal } from '@insurance/service-kit';
import {
  NO_CONTEXT_ANSWER,
  buildMessages,
  citedIndexes,
  cleanQuestion,
  excerpt,
  normalizeForCache,
  retrievalQuery,
  selectContext,
  type ChatTurn,
  type RetrievedChunk,
} from '../domain/rag.js';
import { AiError, type AiClient } from './foundry.js';
import { kbAccessPredicate, toVectorLiteral } from './kb-repo.js';

export interface AskInput {
  question: string;
  history?: ChatTurn[];
  /** Optional metadata filter: only documents in these categories. */
  categories?: string[];
}

export interface AnswerSource {
  ref: number;
  documentId: string;
  title: string;
  fileName: string;
  category: string;
  section: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  score: number;
  excerpt: string;
  cited: boolean;
}

export interface AskResult {
  answer: string;
  /** True when the answer is based on retrieved documents (and cites them). */
  grounded: boolean;
  sources: AnswerSource[];
  model: string | null;
  cached: boolean;
  timings: { embedMs: number; retrievalMs: number; generationMs: number; totalMs: number };
}

export interface AssistantOptions {
  topK: number;
  minScore: number;
  maxContextChars: number;
  cacheTtlMs: number;
  cacheMaxEntries: number;
}

/** Small LRU with TTL (Map keeps insertion order). */
class Lru<V> {
  private readonly map = new Map<string, { v: V; exp: number }>();
  constructor(
    private readonly max: number,
    private readonly ttlMs: number,
  ) {}
  get(k: string): V | undefined {
    const e = this.map.get(k);
    if (!e) return undefined;
    this.map.delete(k);
    if (e.exp < Date.now()) return undefined;
    this.map.set(k, e);
    return e.v;
  }
  set(k: string, v: V) {
    if (this.ttlMs <= 0) return;
    this.map.delete(k);
    this.map.set(k, { v, exp: Date.now() + this.ttlMs });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }
  clear() {
    this.map.clear();
  }
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex');

export class Assistant {
  private readonly answers: Lru<AskResult>;
  private readonly queryVectors: Lru<number[]>;

  constructor(
    private readonly db: Db,
    private readonly ai: AiClient,
    private readonly logger: Logger,
    private readonly o: AssistantOptions,
  ) {
    this.answers = new Lru(o.cacheMaxEntries, o.cacheTtlMs);
    this.queryVectors = new Lru(o.cacheMaxEntries, 60 * 60_000);
  }

  /** Drops cached answers (called when documents change; the cache key also includes a KB signature). */
  invalidate() {
    this.answers.clear();
  }

  /**
   * Cache scope: the caller's identity AND the exact set of documents they can see. A cached answer is never
   * served to another user, and an agent's answers change when their client assignments change.
   */
  private async scopeKey(user: Principal): Promise<string> {
    const sig = await this.db.one<{ n: number; m: string }>(
      `SELECT count(*)::int AS n, coalesce(max(updated_at)::text, '') AS m FROM kb_documents`,
    );
    let scope = `${user.role}:${user.userId}`;
    if (user.role === 'agent') {
      const rows = await this.db.query<{ client_id: string }>(
        'SELECT client_id FROM agent_assignments WHERE agent_id = $1 AND active = true ORDER BY client_id',
        [user.userId],
      );
      scope += `:${hash(rows.map((r) => r.client_id).join(','))}`;
    }
    return `${scope}|kb:${sig?.n}:${sig?.m}`;
  }

  private unavailable(user: Principal, err: AiError): AppError {
    // Admins see the precise reason (e.g. missing setting); others get a generic message.
    const detail =
      user.role === 'admin'
        ? `AI service problem: ${err.message}`
        : 'The AI assistant is temporarily unavailable. Please try again in a moment.';
    return new AppError(err.kind === 'rate_limited' ? 'RATE_LIMITED' : 'DEPENDENCY_UNAVAILABLE', detail);
  }

  /** Nearest chunks among the documents the user may read. The access filter is part of the SQL. */
  async retrieve(user: Principal, vector: number[], categories: string[] | undefined, limit: number) {
    const params: unknown[] = [toVectorLiteral(vector)];
    const where = [
      `d.status = 'indexed'`,
      'c.document_version = d.version',
      kbAccessPredicate(user, 'c.', params),
    ];
    if (categories?.length) {
      params.push(categories);
      where.push(`c.category = ANY($${params.length}::text[])`);
    }
    params.push(limit);
    return this.db.tx(async (tx) => {
      // Search more of the HNSW graph, and keep scanning when the access filter removes candidates.
      await tx.query('SET LOCAL hnsw.ef_search = 100');
      await tx.query('SET LOCAL hnsw.iterative_scan = relaxed_order');
      const rows = await tx.query<RetrievedChunk>(
        `SELECT c.id AS "chunkId", c.document_id AS "documentId", d.title AS "documentTitle",
                d.file_name AS "fileName", c.category, c.chunk_index AS "chunkIndex", c.section,
                c.page_start AS "pageStart", c.page_end AS "pageEnd", c.content,
                1 - (c.embedding <=> $1::vector) AS score
         FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id
         WHERE ${where.join(' AND ')}
         ORDER BY c.embedding <=> $1::vector
         LIMIT $${params.length}`,
        params,
      );
      return rows.map((r) => ({ ...r, score: Number(r.score) })).sort((a, b) => b.score - a.score);
    });
  }

  async ask(user: Principal, input: AskInput): Promise<AskResult> {
    const started = Date.now();
    const question = cleanQuestion(input.question);
    const history = input.history ?? [];
    const timings = { embedMs: 0, retrievalMs: 0, generationMs: 0, totalMs: 0 };

    const cacheKey = hash(
      [
        await this.scopeKey(user),
        normalizeForCache(question),
        hash(JSON.stringify(history)),
        [...(input.categories ?? [])].sort().join(','),
      ].join('|'),
    );
    const hit = this.answers.get(cacheKey);
    if (hit) {
      const result = { ...hit, cached: true, timings: { ...timings, totalMs: Date.now() - started } };
      this.logger.info(
        { role: user.role, cached: true, totalMs: result.timings.totalMs },
        'assistant answered',
      );
      return result;
    }

    if (this.ai.embeddingProblem()) {
      throw this.unavailable(user, new AiError(this.ai.embeddingProblem()!, 'not_configured', false));
    }

    // 1. Query embedding (same model as the chunks).
    const queryText = retrievalQuery(question, history);
    let vector = this.queryVectors.get(queryText);
    const t0 = Date.now();
    if (!vector) {
      try {
        vector = (await this.ai.embed([queryText]))[0]!;
      } catch (err) {
        if (err instanceof AiError) throw this.unavailable(user, err);
        throw err;
      }
      this.queryVectors.set(queryText, vector);
    }
    timings.embedMs = Date.now() - t0;

    // 2. Vector search with the access filter inside the query, then threshold + context budget.
    const t1 = Date.now();
    let candidates: RetrievedChunk[];
    try {
      candidates = await this.retrieve(user, vector, input.categories, this.o.topK * 3);
    } catch (err) {
      this.logger.error({ err }, 'vector search failed');
      throw new AppError('DEPENDENCY_UNAVAILABLE', 'Document search is temporarily unavailable');
    }
    const context = selectContext(candidates, {
      topK: this.o.topK,
      minScore: this.o.minScore,
      maxChars: this.o.maxContextChars,
    });
    timings.retrievalMs = Date.now() - t1;

    // 3. No relevant context -> clear fallback; the LLM is not asked to answer from general knowledge.
    if (context.length === 0) {
      timings.totalMs = Date.now() - started;
      this.logger.info(
        {
          role: user.role,
          questionChars: question.length,
          candidates: candidates.length,
          topScore: candidates[0]?.score ?? null,
          timings,
        },
        'assistant found no relevant context',
      );
      return { answer: NO_CONTEXT_ANSWER, grounded: false, sources: [], model: null, cached: false, timings };
    }

    // 4. Grounded generation.
    const t2 = Date.now();
    let completion;
    try {
      completion = await this.ai.chat(buildMessages(question, context, history));
    } catch (err) {
      if (err instanceof AiError) throw this.unavailable(user, err);
      throw err;
    }
    timings.generationMs = Date.now() - t2;
    timings.totalMs = Date.now() - started;

    const cited = new Set(citedIndexes(completion.content, context.length));
    const sources: AnswerSource[] = context.map((c, i) => ({
      ref: i + 1,
      documentId: c.documentId,
      title: c.documentTitle,
      fileName: c.fileName,
      category: c.category,
      section: c.section,
      pageStart: c.pageStart,
      pageEnd: c.pageEnd,
      score: Math.round(c.score * 1000) / 1000,
      excerpt: excerpt(c.content),
      cited: cited.has(i + 1),
    }));
    const result: AskResult = {
      answer: completion.content,
      grounded: cited.size > 0,
      sources,
      model: completion.model,
      cached: false,
      timings,
    };
    this.answers.set(cacheKey, result);
    this.logger.info(
      {
        role: user.role,
        questionChars: question.length,
        retrieved: context.length,
        cited: cited.size,
        topScore: context[0]!.score,
        finishReason: completion.finishReason,
        usage: completion.usage,
        timings,
      },
      'assistant answered',
    );
    return result;
  }
}
