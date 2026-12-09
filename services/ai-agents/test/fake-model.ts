// Scripted LangChain chat model for tests: returns queued replies (text, JSON or tool calls) in order and
// records every prompt it received. No network, no key, same result on every run.
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';

export type Reply =
  | string
  | { toolCalls: { name: string; args: Record<string, unknown> }[] }
  | { error: Error & { status?: number } }
  | ((messages: BaseMessage[]) => string | AIMessage);

export class ScriptedChatModel extends BaseChatModel {
  readonly calls: BaseMessage[][] = [];
  private readonly queue: Reply[];
  /** Reply used when the queue is empty (default: an error, so unexpected calls fail loudly). */
  fallback: Reply | undefined;

  constructor(replies: Reply[] = [], fallback?: Reply) {
    super({});
    this.queue = [...replies];
    this.fallback = fallback;
  }

  push(...replies: Reply[]): void {
    this.queue.push(...replies);
  }

  get remaining(): number {
    return this.queue.length;
  }

  _llmType(): string {
    return 'scripted-fake';
  }

  // Tools are described to real models; the script decides the calls, so binding is a no-op.
  override bindTools(): this {
    return this;
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.calls.push(messages);
    const next = this.queue.length ? this.queue.shift()! : this.fallback;
    if (next === undefined) throw new Error('ScriptedChatModel: no reply scripted for this call');
    let message: AIMessage;
    if (typeof next === 'string') message = new AIMessage(next);
    else if (typeof next === 'function') {
      const r = next(messages);
      message = typeof r === 'string' ? new AIMessage(r) : r;
    } else if ('error' in next) throw next.error;
    else
      message = new AIMessage({
        content: '',
        tool_calls: next.toolCalls.map((c, i) => ({ id: `call_${this.calls.length}_${i}`, ...c })),
      });
    return { generations: [{ text: typeof message.content === 'string' ? message.content : '', message }] };
  }
}

/** Text of every message sent to the model in call `i`. */
export function promptText(model: ScriptedChatModel, i: number): string {
  return (model.calls[i] ?? [])
    .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    .join('\n');
}
