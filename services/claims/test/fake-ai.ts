// TEST-ONLY AI double for the claims service: replies are scripted per call kind (assessment vs follow-up
// questions), and every prompt is recorded so tests can check what the model was told.
import {
  messageText,
  type AiClient,
  type AiError,
  type ChatMessage,
  type ChatOptions,
  type ChatResult,
} from '@insurance/service-kit';

export class FakeAi implements AiClient {
  readonly embeddingModel = '';
  readonly chatModel = 'fake-chat';
  readonly dimensions = 1;
  readonly calls: { messages: ChatMessage[]; options: ChatOptions | undefined }[] = [];
  /** Replies for assessment calls, used in order; the last one repeats. */
  assessment: string[] = [
    JSON.stringify({
      recommendation: 'approve',
      confidence: 0.82,
      suggestedAmount: 2500,
      summary: 'Documents support the collision repair.',
      reasons: ['Repair estimate matches the claimed amount'],
      concerns: [],
      evidence: [{ source: 'automatic_checks', fact: 'Required documents provided' }],
      missingInformation: [],
    }),
  ];
  followUps: string[] = [JSON.stringify({ questions: ['Was anyone injured in the collision?'] })];
  fail: AiError | undefined;
  configured = true;

  embeddingProblem() {
    return 'not used';
  }
  chatProblem() {
    return this.configured ? undefined : 'Missing configuration: AZURE_AI_FOUNDRY_ENDPOINT';
  }
  async embed(): Promise<number[][]> {
    throw new Error('not used');
  }
  async chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult> {
    this.calls.push({ messages, options });
    if (this.fail) throw this.fail;
    const isFollowUp = messageText(messages[0]!).includes('intake assistant');
    const queue = isFollowUp ? this.followUps : this.assessment;
    const content = queue.length > 1 ? queue.shift()! : queue[0]!;
    return { content, model: this.chatModel, finishReason: 'stop' };
  }
  prompts(kind: 'assessment' | 'followUp'): string[] {
    return this.calls
      .filter((c) => messageText(c.messages[0]!).includes('intake assistant') === (kind === 'followUp'))
      .map((c) => c.messages.map(messageText).join('\n'));
  }
}
