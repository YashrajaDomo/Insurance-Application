// Azure AI Foundry client: embeddings + chat completions through the OpenAI-compatible v1 data-plane API
// (<endpoint>/openai/v1/...). Deployments are addressed by name in the `model` field; auth is the
// resource key in the `api-key` header. Timeouts, retries (429/5xx with Retry-After) and safe logging here.
// Shared by notification-document (knowledge base, claim document reading) and claims (claim assessment).
import type { Logger } from './logger.js';

/** A piece of a multimodal user message: text, or an image as a `data:` URL (vision models). */
export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface ChatOptions {
  /** Ask the model for a single JSON object (`response_format: json_object`). The prompt must mention JSON. */
  json?: boolean;
}

/** The text of a message, ignoring image parts (logging, tests, prompt-size checks). */
export function messageText(m: ChatMessage): string {
  return typeof m.content === 'string'
    ? m.content
    : m.content.map((p) => (p.type === 'text' ? p.text : '[image]')).join('\n');
}

export interface ChatResult {
  content: string;
  model: string;
  finishReason: string | null;
  usage?: { promptTokens: number; completionTokens: number };
}

/** What the services need from an AI provider. Tests substitute a deterministic fake. */
export interface AiClient {
  readonly embeddingModel: string;
  readonly chatModel: string;
  readonly dimensions: number;
  /** Why embeddings cannot be generated (missing settings), or undefined when configured. */
  embeddingProblem(): string | undefined;
  /** Why chat cannot be used (missing settings), or undefined when configured. */
  chatProblem(): string | undefined;
  embed(texts: string[]): Promise<number[][]>;
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult>;
}

export class AiError extends Error {
  constructor(
    message: string,
    readonly kind:
      'not_configured' | 'rate_limited' | 'timeout' | 'unavailable' | 'bad_response' | 'rejected',
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

export interface FoundryOptions {
  endpoint?: string;
  apiKey?: string;
  chatDeployment?: string;
  embeddingDeployment?: string;
  dimensions: number;
  timeoutMs: number;
  maxRetries: number;
  batchSize: number;
  maxTokens: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  logger: Logger;
  fetchImpl?: typeof fetch;
  /** Injectable for tests (no real waiting). */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Accepts any of the resource's endpoints (…openai.azure.com, …services.ai.azure.com,
 * …cognitiveservices.azure.com), with or without a trailing /openai/v1 or /models, and returns the v1 base.
 */
export function v1BaseUrl(endpoint: string): string {
  const u = new URL(endpoint);
  const path = u.pathname.replace(/\/+$/, '').replace(/\/(openai\/v1|openai|models)$/, '');
  return `${u.origin}${path}/openai/v1`;
}

const RETRYABLE_STATUS = new Set([408, 409, 429, 500, 502, 503, 504]);

export class FoundryClient implements AiClient {
  readonly embeddingModel: string;
  readonly chatModel: string;
  readonly dimensions: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly o: FoundryOptions) {
    this.embeddingModel = o.embeddingDeployment ?? '';
    this.chatModel = o.chatDeployment ?? '';
    this.dimensions = o.dimensions;
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private missing(names: [string, string | undefined][]): string | undefined {
    const absent = names.filter(([, v]) => !v).map(([n]) => n);
    return absent.length ? `Missing configuration: ${absent.join(', ')}` : undefined;
  }

  embeddingProblem() {
    return this.missing([
      ['AZURE_AI_FOUNDRY_ENDPOINT', this.o.endpoint],
      ['AZURE_AI_FOUNDRY_API_KEY', this.o.apiKey],
      ['AZURE_AI_FOUNDRY_EMBEDDING_DEPLOYMENT', this.o.embeddingDeployment],
    ]);
  }

  chatProblem() {
    return this.missing([
      ['AZURE_AI_FOUNDRY_ENDPOINT', this.o.endpoint],
      ['AZURE_AI_FOUNDRY_API_KEY', this.o.apiKey],
      ['AZURE_AI_FOUNDRY_MODEL_ID', this.o.chatDeployment],
    ]);
  }

  async embed(texts: string[]): Promise<number[][]> {
    const problem = this.embeddingProblem();
    if (problem) throw new AiError(problem, 'not_configured', false);
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += this.o.batchSize) {
      const batch = texts.slice(i, i + this.o.batchSize);
      const body = await this.post<{ data: { index: number; embedding: number[] }[] }>('embeddings', {
        model: this.embeddingModel,
        input: batch,
        dimensions: this.dimensions,
      });
      if (!Array.isArray(body.data) || body.data.length !== batch.length) {
        throw new AiError('Embedding response has the wrong number of vectors', 'bad_response', false);
      }
      for (const d of [...body.data].sort((a, b) => a.index - b.index)) {
        if (!Array.isArray(d.embedding) || d.embedding.length !== this.dimensions) {
          throw new AiError(
            `Embedding has ${d.embedding?.length ?? 0} dimensions, expected ${this.dimensions}`,
            'bad_response',
            false,
          );
        }
        out.push(d.embedding);
      }
    }
    return out;
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<ChatResult> {
    const problem = this.chatProblem();
    if (problem) throw new AiError(problem, 'not_configured', false);
    type Body = {
      model?: string;
      choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
      usage?: { prompt_tokens: number; completion_tokens: number };
    };
    // Reasoning models (GPT-OSS, GPT-5) spend tokens on hidden reasoning first; if that exhausts the budget the
    // answer is empty with finish_reason=length. One retry with twice the budget recovers from that.
    let body: Body | undefined;
    let choice: NonNullable<Body['choices']>[number] | undefined;
    let content = '';
    for (const maxTokens of [this.o.maxTokens, this.o.maxTokens * 2]) {
      body = await this.post<Body>('chat/completions', {
        model: this.chatModel,
        messages,
        // max_completion_tokens is accepted by every chat model on the v1 API (max_tokens is rejected by GPT-5 /
        // o-series); those models also only accept the default temperature.
        max_completion_tokens: maxTokens,
        ...(/^(gpt-5|o\d)/i.test(this.chatModel) ? {} : { temperature: 0.2 }),
        ...(this.o.reasoningEffort ? { reasoning_effort: this.o.reasoningEffort } : {}),
        ...(options.json ? { response_format: { type: 'json_object' } } : {}),
      });
      choice = body.choices?.[0];
      content = choice?.message?.content?.trim() ?? '';
      if (content || choice?.finish_reason !== 'length') break;
      this.o.logger.warn(
        { maxTokens },
        'model hit the token limit before answering; retrying with a larger budget',
      );
    }
    if (!content || !body) {
      throw new AiError(
        `The model returned no answer text (finish_reason=${choice?.finish_reason ?? 'unknown'})`,
        'bad_response',
        false,
      );
    }
    return {
      content,
      model: body.model ?? this.chatModel,
      finishReason: choice?.finish_reason ?? null,
      ...(body.usage
        ? {
            usage: { promptTokens: body.usage.prompt_tokens, completionTokens: body.usage.completion_tokens },
          }
        : {}),
    };
  }

  /** POST with timeout and retries. Never logs the key, the prompt or the response body. */
  private async post<T>(path: string, payload: unknown): Promise<T> {
    const url = `${v1BaseUrl(this.o.endpoint!)}/${path}`;
    let attempt = 0;
    for (;;) {
      const started = Date.now();
      let err: AiError;
      let retryAfterMs: number | undefined;
      try {
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'api-key': this.o.apiKey! },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(this.o.timeoutMs),
        });
        if (res.ok) {
          const json = (await res.json().catch(() => undefined)) as T | undefined;
          if (json === undefined)
            throw new AiError('AI response was not JSON', 'bad_response', true, res.status);
          this.o.logger.debug({ path, status: res.status, ms: Date.now() - started, attempt }, 'ai call ok');
          return json;
        }
        const detail = await res
          .json()
          .then((j) => {
            const e = (j as { error?: { code?: string; message?: string } }).error;
            return e?.code ?? e?.message ?? '';
          })
          .catch(() => '');
        retryAfterMs = retryAfter(res.headers);
        const msg = `AI service returned ${res.status}${detail ? ` (${String(detail).slice(0, 120)})` : ''}`;
        err =
          res.status === 429
            ? new AiError(msg, 'rate_limited', true, 429)
            : RETRYABLE_STATUS.has(res.status)
              ? new AiError(msg, 'unavailable', true, res.status)
              : new AiError(msg, res.status === 404 ? 'not_configured' : 'rejected', false, res.status);
      } catch (e) {
        if (e instanceof AiError) err = e;
        else if ((e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError')
          err = new AiError(`AI request timed out after ${this.o.timeoutMs} ms`, 'timeout', true);
        else err = new AiError(`AI service unreachable: ${(e as Error).message}`, 'unavailable', true);
      }
      this.o.logger.warn(
        { path, status: err.status, kind: err.kind, attempt, ms: Date.now() - started },
        'ai call failed',
      );
      if (!err.retryable || attempt >= this.o.maxRetries) throw err;
      attempt++;
      const backoff = Math.min(20_000, retryAfterMs ?? 500 * 2 ** attempt + Math.floor(Math.random() * 250));
      await this.sleep(backoff);
    }
  }
}

function retryAfter(h: Headers): number | undefined {
  const ms = Number(h.get('retry-after-ms'));
  if (Number.isFinite(ms) && ms > 0) return ms;
  const s = Number(h.get('retry-after'));
  if (Number.isFinite(s) && s > 0) return s * 1000;
  return undefined;
}
