// The chat model behind all three agents, built with LangChain's ChatOpenAI.
//   - Azure AI Foundry (OpenAI-compatible v1 API, `api-key` header) when AZURE_AI_FOUNDRY_* are set;
//   - otherwise OpenAI when OPENAI_API_KEY is set;
//   - otherwise no model: the agents still work in rules-only / basic mode and say so.
// Tests inject a scripted fake model instead (test/fake-model.ts).
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { AIMessage, BaseMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';
import { v1BaseUrl } from '@insurance/service-kit';

export interface ModelSettings {
  AZURE_AI_FOUNDRY_ENDPOINT?: string | undefined;
  AZURE_AI_FOUNDRY_API_KEY?: string | undefined;
  AZURE_AI_FOUNDRY_MODEL_ID?: string | undefined;
  OPENAI_API_KEY?: string | undefined;
  OPENAI_MODEL: string;
  LLM_REASONING_EFFORT?: 'low' | 'medium' | 'high' | undefined;
  LLM_MAX_TOKENS: number;
  AI_REQUEST_TIMEOUT_MS: number;
  AI_MAX_RETRIES: number;
}

/** The configured model, or undefined when no provider is set up. Secrets are never logged. */
export interface AgentModel {
  model: BaseChatModel;
  /** Provider and model name, for display and the stored results (never the key). */
  label: string;
}

export function createModel(s: ModelSettings): AgentModel | undefined {
  const common = {
    maxTokens: s.LLM_MAX_TOKENS,
    timeout: s.AI_REQUEST_TIMEOUT_MS,
    maxRetries: s.AI_MAX_RETRIES,
    ...(s.LLM_REASONING_EFFORT ? { reasoning: { effort: s.LLM_REASONING_EFFORT } } : {}),
  };
  if (s.AZURE_AI_FOUNDRY_ENDPOINT && s.AZURE_AI_FOUNDRY_API_KEY && s.AZURE_AI_FOUNDRY_MODEL_ID) {
    const model = new ChatOpenAI({
      ...common,
      model: s.AZURE_AI_FOUNDRY_MODEL_ID,
      apiKey: s.AZURE_AI_FOUNDRY_API_KEY,
      configuration: {
        baseURL: v1BaseUrl(s.AZURE_AI_FOUNDRY_ENDPOINT),
        defaultHeaders: { 'api-key': s.AZURE_AI_FOUNDRY_API_KEY },
      },
    });
    return { model, label: `azure:${s.AZURE_AI_FOUNDRY_MODEL_ID}` };
  }
  if (s.OPENAI_API_KEY) {
    const model = new ChatOpenAI({ ...common, model: s.OPENAI_MODEL, apiKey: s.OPENAI_API_KEY });
    return { model, label: `openai:${s.OPENAI_MODEL}` };
  }
  return undefined;
}

/** Plain text of a model reply (string content or text parts). */
export function replyText(m: BaseMessage | AIMessage): string {
  const c = m.content;
  if (typeof c === 'string') return c;
  return c
    .map((p) => (typeof p === 'string' ? p : p.type === 'text' && 'text' in p ? String(p.text) : ''))
    .join('');
}

/** Parses the first JSON object in a model reply (tolerates ```json fences and text around it). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) return undefined;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** True for model errors worth retrying later (rate limits, timeouts, 5xx, network). */
export function isTransientModelError(err: unknown): boolean {
  const e = err as { status?: number; code?: string; name?: string; message?: string };
  if (typeof e?.status === 'number') return [408, 409, 429, 500, 502, 503, 504].includes(e.status);
  const text = `${e?.name ?? ''} ${e?.code ?? ''} ${e?.message ?? ''}`;
  return /timeout|timed out|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network|socket|rate limit/i.test(
    text,
  );
}
