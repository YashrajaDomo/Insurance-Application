// RAG answering (AC-AI-06, AC-SAF-01/02/04/06): prompt validation -> hybrid retrieval (pattern/keyword full-text
// search + pgvector similarity, both restricted to the caller's documents) -> fusion and relevance check -> LLM
// answer with numbered citations -> response validation (one stricter retry, then a safe fallback). Informational only: the model has no tools
// and this service has no write path, so it cannot change claims, policies, payments or customer data.
import { createHash } from 'node:crypto';
import {
  AppError,
  analyzeQuery,
  fuseResults,
  scanUntrustedText,
  screenPrompt,
  toPrefixTsQuery,
  type Db,
  type Logger,
  type Principal,
  type PromptRejection,
} from '@insurance/service-kit';
import {
  MAX_QUESTION_CHARS,
  NO_CONTEXT_ANSWER,
  UNVERIFIED_ANSWER,
  buildMessages,
  strictRetryInstruction,
  validateAnswer,
  cleanQuestion,
  excerpt,
  normalizeForCache,
  retrievalQuery,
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
  retrieval: 'vector' | 'keyword' | 'hybrid';
  excerpt: string;
  cited: boolean;
}

export interface AnswerSafety {
  blocked: boolean;
  reason?: PromptRejection;
  validated: boolean;
  retried: boolean;
  fallback: boolean;
}

export interface AskResult {
  answer: string;
  /** True when the answer is based on retrieved documents (and cites them). */
  grounded: boolean;
  sources: AnswerSource[];
  model: string | null;
  cached: boolean;
  safety: AnswerSafety;
  timings: { embedMs: number; retrievalMs: number; generationMs: number; totalMs: number };
}

export interface AssistantOptions {
  topK: number;
  minScore: number;
  maxContextChars: number;
  cacheTtlMs: number;
  cacheMaxEntries: number;
  /** Share of the question's keywords a keyword-only result must contain (hybrid relevance check). */
  minKeywordCoverage?: number;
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

  /**
   * Keyword (full-text) search over the same chunks with the same access filter (AC-SAF-01). The tsquery is
   * built from sanitised keywords only; the score is ts_rank_cd normalised to 0..1.
   */
  async retrieveByKeywords(
    user: Principal,
    keywords: string[],
    categories: string[] | undefined,
    limit: number,
  ): Promise<RetrievedChunk[]> {
    const tsquery = toPrefixTsQuery(keywords);
    if (!tsquery) return [];
    const params: unknown[] = [tsquery];
    const where = [
      `d.status = 'indexed'`,
      'c.document_version = d.version',
      kbAccessPredicate(user, 'c.', params),
      `to_tsvector('simple', c.content) @@ to_tsquery('simple', $1)`,
    ];
    if (categories?.length) {
      params.push(categories);
      where.push(`c.category = ANY($${params.length}::text[])`);
    }
    params.push(limit);
    const rows = await this.db.query<RetrievedChunk>(
      `SELECT c.id AS "chunkId", c.document_id AS "documentId", d.title AS "documentTitle",
              d.file_name AS "fileName", c.category, c.chunk_index AS "chunkIndex", c.section,
              c.page_start AS "pageStart", c.page_end AS "pageEnd", c.content,
              ts_rank_cd(to_tsvector('simple', c.content), to_tsquery('simple', $1), 32) AS score
       FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id
       WHERE ${where.join(' AND ')}
       ORDER BY score DESC, c.id
       LIMIT $${params.length}`,
      params,
    );
    return rows.map((r) => ({ ...r, score: Number(r.score) }));
  }

  async ask(user: Principal, input: AskInput): Promise<AskResult> {
    const started = Date.now();
    const timings = { embedMs: 0, retrievalMs: 0, generationMs: 0, totalMs: 0 };
    const safety: AnswerSafety = { blocked: false, validated: false, retried: false, fallback: false };

    // 0. Prompt validation before anything reaches the model (AC-SAF-04). History is client-supplied too:
    //    user turns that fail the screen and assistant turns with embedded instructions are dropped.
    const screen = screenPrompt(input.question, { maxChars: MAX_QUESTION_CHARS });
    if (!screen.ok) {
      timings.totalMs = Date.now() - started;
      this.logger.warn(
        { role: user.role, reason: screen.reason, questionChars: input.question.length },
        'assistant question blocked by prompt validation',
      );
      return {
        answer: screen.message,
        grounded: false,
        sources: [],
        model: null,
        cached: false,
        safety: { ...safety, blocked: true, reason: screen.reason },
        timings,
      };
    }
    const question = cleanQuestion(screen.text);
    const history = (input.history ?? []).filter((t) =>
      t.role === 'user'
        ? screenPrompt(t.content, { maxChars: 8000 }).ok
        : scanUntrustedText(t.content).length === 0,
    );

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

    // 1. Query understanding: normalisation, insurance question patterns and keywords.
    const queryText = retrievalQuery(question, history);
    const analysis = analyzeQuery(queryText);

    // 2. Query embedding (same model as the chunks).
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

    // 3. Hybrid search: vector + keyword, both with the access filter inside the query, then fusion,
    //    de-duplication, relevance check and context budget.
    const t1 = Date.now();
    let byVector: RetrievedChunk[];
    let byKeyword: RetrievedChunk[];
    try {
      [byVector, byKeyword] = await Promise.all([
        this.retrieve(user, vector, input.categories, this.o.topK * 3),
        this.retrieveByKeywords(user, analysis.keywords, input.categories, this.o.topK * 3),
      ]);
    } catch (err) {
      this.logger.error({ err }, 'document search failed');
      throw new AppError('DEPENDENCY_UNAVAILABLE', 'Document search is temporarily unavailable');
    }
    const withId = (c: RetrievedChunk) => ({ ...c, id: c.chunkId });
    const context = fuseResults(byVector.map(withId), byKeyword.map(withId), {
      topK: this.o.topK,
      maxChars: this.o.maxContextChars,
      minVectorScore: this.o.minScore,
      minKeywordCoverage: this.o.minKeywordCoverage ?? 0.5,
      keywords: analysis.focus,
    });
    timings.retrievalMs = Date.now() - t1;
    const flagged = context.filter((c) => scanUntrustedText(c.content).length).length;
    if (flagged)
      this.logger.warn({ flagged }, 'retrieved excerpts contain instruction-like text (treated as data)');

    // 4. No relevant context -> clear fallback; the LLM is not asked to answer from general knowledge.
    if (context.length === 0) {
      timings.totalMs = Date.now() - started;
      this.logger.info(
        {
          role: user.role,
          questionChars: question.length,
          vectorCandidates: byVector.length,
          keywordCandidates: byKeyword.length,
          patterns: analysis.patterns,
          topScore: byVector[0]?.score ?? null,
          timings,
        },
        'assistant found no relevant context',
      );
      return {
        answer: NO_CONTEXT_ANSWER,
        grounded: false,
        sources: [],
        model: null,
        cached: false,
        safety: { ...safety, validated: true },
        timings,
      };
    }

    // 5. Grounded generation, then response validation with one stricter retry (AC-SAF-02/06).
    const t2 = Date.now();
    const messages = buildMessages(question, context, history);
    const generate = async (extra?: string) => {
      try {
        return await this.ai.chat(extra ? [...messages, { role: 'user', content: extra }] : messages);
      } catch (err) {
        if (err instanceof AiError) throw this.unavailable(user, err);
        throw err;
      }
    };
    let completion = await generate();
    let check = validateAnswer(completion.content, context);
    if (!check.ok) {
      this.logger.warn(
        { problems: check.problems, unsupported: check.unsupported.length },
        'assistant answer failed validation; retrying with a stricter prompt',
      );
      safety.retried = true;
      completion = await generate(strictRetryInstruction(check));
      check = validateAnswer(completion.content, context);
      if (!check.ok) {
        safety.fallback = true;
        this.logger.warn(
          { problems: check.problems, unsupported: check.unsupported.length },
          'assistant answer failed validation twice; returning the safe fallback',
        );
      }
    }
    safety.validated = check.ok;
    timings.generationMs = Date.now() - t2;
    timings.totalMs = Date.now() - started;

    const cited = new Set(safety.fallback ? [] : check.cited);
    const sources: AnswerSource[] = context.map((c, i) => ({
      ref: i + 1,
      documentId: c.documentId,
      title: c.documentTitle,
      fileName: c.fileName,
      category: c.category,
      section: c.section,
      pageStart: c.pageStart,
      pageEnd: c.pageEnd,
      score: Math.round((c.vectorScore ?? c.keywordScore ?? 0) * 1000) / 1000,
      retrieval: c.retrieval,
      excerpt: excerpt(c.content),
      cited: cited.has(i + 1),
    }));
    const result: AskResult = {
      answer: safety.fallback ? UNVERIFIED_ANSWER : check.answer,
      grounded: cited.size > 0,
      sources,
      model: completion.model,
      cached: false,
      safety,
      timings,
    };
    if (!safety.fallback) this.answers.set(cacheKey, result);
    this.logger.info(
      {
        role: user.role,
        questionChars: question.length,
        retrieved: context.length,
        retrieval: {
          vector: context.filter((c) => c.retrieval === 'vector').length,
          keyword: context.filter((c) => c.retrieval === 'keyword').length,
          hybrid: context.filter((c) => c.retrieval === 'hybrid').length,
        },
        patterns: analysis.patterns,
        cited: cited.size,
        safety,
        finishReason: completion.finishReason,
        usage: completion.usage,
        timings,
      },
      'assistant answered',
    );
    return result;
  }
}
