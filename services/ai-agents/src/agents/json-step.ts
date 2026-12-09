// One "ask the model for a JSON object" step, shared by the Policy Approval and Fraud Check graphs.
// Model errors are returned (not thrown) so the graph can route to its rules-only fallback.
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import type { z } from 'zod';
import { extractJson, isTransientModelError, replyText } from '../llm.js';

export type JsonStep<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'invalid'; problem: string }
  | { kind: 'error'; message: string; transient: boolean };

export async function askJson<S extends z.ZodType>(
  model: BaseChatModel,
  system: string,
  user: string,
  schema: S,
): Promise<JsonStep<z.infer<S>>> {
  let text: string;
  try {
    const reply = await model.invoke([new SystemMessage(system), new HumanMessage(user)]);
    text = replyText(reply);
  } catch (err) {
    return {
      kind: 'error',
      // Provider error text can echo request details; keep only the class of failure.
      message: isTransientModelError(err)
        ? 'The AI service is busy or unreachable.'
        : 'The AI service refused the request.',
      transient: isTransientModelError(err),
    };
  }
  const raw = extractJson(text);
  if (raw === undefined) return { kind: 'invalid', problem: 'not_json' };
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { kind: 'invalid', problem: 'schema_mismatch' };
  return { kind: 'ok', value: parsed.data };
}
