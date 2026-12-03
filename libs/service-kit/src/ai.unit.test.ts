import { describe, expect, it } from 'vitest';
import { createLogger } from './logger.js';
import { AiError, FoundryClient, messageText, v1BaseUrl } from './ai.js';

const logger = createLogger('test', 'silent');

function client(
  responses: (() => Response | Promise<Response>)[],
  extra: Partial<ConstructorParameters<typeof FoundryClient>[0]> = {},
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const sleeps: number[] = [];
  const c = new FoundryClient({
    endpoint: 'https://res.openai.azure.com/',
    apiKey: 'k-secret',
    chatDeployment: 'gpt-oss-20b',
    embeddingDeployment: 'text-embedding-3-small',
    dimensions: 3,
    timeoutMs: 1000,
    maxRetries: 2,
    batchSize: 2,
    maxTokens: 100,
    logger,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const next = responses.shift();
      if (!next) throw new Error('no more responses');
      return next();
    }) as unknown as typeof fetch,
    ...extra,
  });
  return { c, calls, sleeps };
}

const json =
  (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });

describe('FoundryClient', () => {
  it('[AC-AI-10] derives the v1 base URL from any of the resource endpoints', () => {
    expect(v1BaseUrl('https://r.openai.azure.com/')).toBe('https://r.openai.azure.com/openai/v1');
    expect(v1BaseUrl('https://r.services.ai.azure.com/models')).toBe(
      'https://r.services.ai.azure.com/openai/v1',
    );
    expect(v1BaseUrl('https://r.cognitiveservices.azure.com/openai/v1/')).toBe(
      'https://r.cognitiveservices.azure.com/openai/v1',
    );
  });

  it('[AC-AI-10] embeds in batches with the deployment name and api-key header', async () => {
    const { c, calls } = client([
      json({
        data: [
          { index: 1, embedding: [0, 1, 0] },
          { index: 0, embedding: [1, 0, 0] },
        ],
      }),
      json({ data: [{ index: 0, embedding: [0, 0, 1] }] }),
    ]);
    expect(await c.embed(['a', 'b', 'c'])).toEqual([
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe('https://res.openai.azure.com/openai/v1/embeddings');
    expect((calls[0]!.init.headers as Record<string, string>)['api-key']).toBe('k-secret');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      model: 'text-embedding-3-small',
      input: ['a', 'b'],
      dimensions: 3,
    });
  });

  it('[AC-AI-10] rejects vectors with the wrong dimension', async () => {
    const { c } = client([json({ data: [{ index: 0, embedding: [1, 0] }] })]);
    await expect(c.embed(['a'])).rejects.toMatchObject({ kind: 'bad_response', retryable: false });
  });

  it('[AC-AI-10] retries 429 using Retry-After, and 5xx with backoff, then succeeds', async () => {
    const { c, sleeps, calls } = client([
      json({ error: { code: 'RateLimit' } }, 429, { 'retry-after': '2' }),
      json({ error: { code: 'ServerError' } }, 503),
      json({
        choices: [{ message: { content: 'Answer [1]' }, finish_reason: 'stop' }],
        model: 'gpt-oss-20b',
      }),
    ]);
    const r = await c.chat([{ role: 'user', content: 'q' }]);
    expect(r).toMatchObject({ content: 'Answer [1]', model: 'gpt-oss-20b', finishReason: 'stop' });
    expect(sleeps[0]).toBe(2000);
    expect(sleeps).toHaveLength(2);
    expect(calls[2]!.url).toBe('https://res.openai.azure.com/openai/v1/chat/completions');
    expect(JSON.parse(calls[2]!.init.body as string).model).toBe('gpt-oss-20b');
  });

  it('[AC-AI-10] gives up after maxRetries and does not retry 4xx rejections', async () => {
    const busy = client([json({}, 503), json({}, 503), json({}, 503)]);
    await expect(busy.c.chat([{ role: 'user', content: 'q' }])).rejects.toMatchObject({
      kind: 'unavailable',
      status: 503,
    });
    const bad = client([json({ error: { code: 'DeploymentNotFound' } }, 404)]);
    await expect(bad.c.embed(['a'])).rejects.toMatchObject({ kind: 'not_configured', retryable: false });
    expect(bad.calls).toHaveLength(1);
  });

  it('[AC-AI-10] maps timeouts and empty answers to retryable errors', async () => {
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    const { c } = client([
      () => {
        throw timeout;
      },
      json({ choices: [{ message: { content: '' }, finish_reason: 'length' }] }),
      json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }),
    ]);
    expect((await c.chat([{ role: 'user', content: 'q' }])).content).toBe('ok');
  });

  it('[AC-AI-10] reports missing configuration without calling the network', async () => {
    const { c, calls } = client([], { apiKey: undefined, chatDeployment: undefined });
    expect(c.chatProblem()).toBe(
      'Missing configuration: AZURE_AI_FOUNDRY_API_KEY, AZURE_AI_FOUNDRY_MODEL_ID',
    );
    await expect(c.chat([])).rejects.toBeInstanceOf(AiError);
    expect(calls).toHaveLength(0);
  });

  it('[AC-CLM-11] sends image parts and asks for JSON output when requested', async () => {
    const { c, calls } = client([
      json({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }] }),
    ]);
    const img = 'data:image/png;base64,iVBORw0KGgo=';
    const message = {
      role: 'user' as const,
      content: [
        { type: 'text' as const, text: 'Read this bill (JSON)' },
        { type: 'image_url' as const, image_url: { url: img } },
      ],
    };
    expect((await c.chat([message], { json: true })).content).toBe('{"ok":true}');
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0].content[1]).toEqual({ type: 'image_url', image_url: { url: img } });
    expect(messageText(message)).toBe('Read this bill (JSON)\n[image]');
  });

  it('[AC-AI-10] omits response_format for plain chat', async () => {
    const { c, calls } = client([json({ choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }] })]);
    await c.chat([{ role: 'user', content: 'q' }]);
    expect(JSON.parse(calls[0]!.init.body as string).response_format).toBeUndefined();
  });
});
