// Contract tests: knowledge-base and assistant responses match contracts/openapi/notification-document.yaml.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openApiResponseErrors } from '@insurance/service-kit/testing';
import { buildPdf } from '../src/domain/pdf.js';
import { bearer, multipart, startService, type TestService } from './helpers.js';
import { FakeAi } from './kb-fakes.js';

const SERVICE = 'notification-document';
let s: TestService;
beforeAll(async () => {
  s = await startService({}, { ai: new FakeAi() });
  await s.seedUsers();
});
afterAll(() => s.close());

async function expectContract(
  res: { statusCode: number; headers: Record<string, unknown>; json: () => unknown },
  method: string,
  template: string,
) {
  const body = String(res.headers['content-type'] ?? '').includes('json') ? res.json() : undefined;
  expect(
    await openApiResponseErrors(SERVICE, method, template, res.statusCode, body),
    `${method} ${template} ${res.statusCode}`,
  ).toEqual([]);
}

describe('knowledge base contract', () => {
  it('[AC-AI-02] every knowledge-base and assistant response matches the OpenAPI contract', async () => {
    const admin = bearer(s.tokens.admin);
    const mp = multipart({ category: 'health', title: 'Contract doc' }, [
      {
        filename: 'c.pdf',
        contentType: 'application/pdf',
        data: buildPdf('Cover', [
          'Hospital cover',
          'Inpatient hospital care and surgery are covered by the plan.',
        ]),
      },
    ]);
    const up = await s.app.inject({
      method: 'POST',
      url: '/v1/knowledge-base/documents',
      headers: { ...admin, ...mp.headers },
      payload: mp.payload,
    });
    expect(up.statusCode).toBe(201);
    await expectContract(up, 'POST', '/v1/knowledge-base/documents');
    const id = up.json().id;
    await s.indexer.runOnce();

    const dup = await s.app.inject({
      method: 'POST',
      url: '/v1/knowledge-base/documents',
      headers: { ...admin, ...mp.headers },
      payload: mp.payload,
    });
    expect(dup.statusCode).toBe(409);
    await expectContract(dup, 'POST', '/v1/knowledge-base/documents');

    for (const [method, url, template] of [
      ['GET', '/v1/knowledge-base/documents', '/v1/knowledge-base/documents'],
      ['GET', `/v1/knowledge-base/documents/${id}`, '/v1/knowledge-base/documents/{id}'],
      ['GET', `/v1/knowledge-base/documents/${id}/chunks`, '/v1/knowledge-base/documents/{id}/chunks'],
      ['GET', '/v1/knowledge-base/status', '/v1/knowledge-base/status'],
      ['POST', `/v1/knowledge-base/documents/${id}/reindex`, '/v1/knowledge-base/documents/{id}/reindex'],
    ] as const) {
      const res = await s.app.inject({ method, url, headers: admin });
      expect(res.statusCode, url).toBeLessThan(300);
      await expectContract(res, method, template);
    }
    await s.indexer.runOnce();

    const ask = await s.app.inject({
      method: 'POST',
      url: '/v1/assistant/ask',
      headers: bearer(s.tokens.carol),
      payload: { question: 'Is inpatient hospital care covered?' },
    });
    expect(ask.statusCode).toBe(200);
    expect(ask.json().sources.length).toBeGreaterThan(0);
    await expectContract(ask, 'POST', '/v1/assistant/ask');

    const forbidden = await s.app.inject({
      method: 'GET',
      url: '/v1/knowledge-base/status',
      headers: bearer(s.tokens.carol),
    });
    await expectContract(forbidden, 'GET', '/v1/knowledge-base/status');

    const del = await s.app.inject({
      method: 'DELETE',
      url: `/v1/knowledge-base/documents/${id}`,
      headers: admin,
    });
    expect(del.statusCode).toBe(204);
  });
});
