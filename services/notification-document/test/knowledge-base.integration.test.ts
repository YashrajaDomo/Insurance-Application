// Knowledge base + AI assistant: ingestion pipeline, validation, RBAC, retrieval access control, failures, cache.
// Uses real PGlite + pgvector and the real routes/indexer/assistant; only the AI provider is a test double.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AiError } from '../src/knowledge/foundry.js';
import { LocalFileStorage } from '../src/storage.js';
import { buildPdf } from '../src/domain/pdf.js';
import { ID, bearer, multipart, PNG_BYTES, startService, type TestService } from './helpers.js';
import { FakeAi, FlakyStorage, buildDocx } from './kb-fakes.js';

const ai = new FakeAi();
let flaky: FlakyStorage;
let s: TestService;

const HEALTH_LINES = [
  'Section 1. Hospitalisation Cover',
  'The sample health plan pays for inpatient hospitalisation, room rent up to the plan limit, ICU charges,',
  'surgeon fees and medicines during the hospital stay. Day-care procedures such as cataract surgery are covered.',
  '',
  'Section 2. Exclusions',
  'Cosmetic surgery, self-inflicted injury, experimental treatment and dental work that is not caused by an',
  'accident are excluded. Pre-existing diseases are excluded for the first 36 months of continuous cover.',
];
const MOTOR_TEXT =
  'Motor claim documents\n\nFor a motor insurance claim submit the claim form, a copy of the driving licence, ' +
  'the vehicle registration certificate, the police FIR for theft or third-party injury, repair estimates ' +
  'from the garage and photographs of the damage.';

async function upload(
  token: string,
  file: { filename: string; contentType: string; data: Buffer },
  fields: Record<string, string> = { category: 'general' },
) {
  const mp = multipart(fields, [file]);
  return s.app.inject({
    method: 'POST',
    url: '/v1/knowledge-base/documents',
    headers: { ...bearer(token), ...mp.headers },
    payload: mp.payload,
  });
}

const ask = (token: string, question: string, extra: object = {}) =>
  s.app.inject({
    method: 'POST',
    url: '/v1/assistant/ask',
    headers: bearer(token),
    payload: { question, ...extra },
  });

const getDoc = async (id: string) =>
  (
    await s.app.inject({
      method: 'GET',
      url: `/v1/knowledge-base/documents/${id}`,
      headers: bearer(s.tokens.admin),
    })
  ).json();

async function indexAll() {
  await s.indexer.runOnce();
}

let healthId: string;
let motorId: string;

beforeAll(async () => {
  s = await startService(
    {},
    { ai, kbStorage: (dir) => (flaky = new FlakyStorage(new LocalFileStorage(dir))) },
  );
  await s.seedUsers();
});
afterAll(async () => s.close());
beforeEach(() => {
  ai.failChat = undefined;
  ai.failEmbed = undefined;
  flaky.failPut = false;
  flaky.failRead = false;
});

describe('ingestion pipeline', () => {
  it('[AC-AI-02] admin upload stores the original, records metadata and indexes PDF text into pgvector', async () => {
    const res = await upload(
      s.tokens.admin,
      {
        filename: 'health-policy.pdf',
        contentType: 'application/pdf',
        data: buildPdf('Health Policy', HEALTH_LINES),
      },
      { category: 'health', title: 'Sample Health Policy' },
    );
    expect(res.statusCode).toBe(201);
    const doc = res.json();
    healthId = doc.id;
    expect(doc).toMatchObject({
      title: 'Sample Health Policy',
      status: 'uploaded',
      visibility: 'public',
      contentType: 'application/pdf',
      storageProvider: 'local',
      version: 1,
    });

    expect(await s.indexer.runOnce()).toBe(1);
    const indexed = await getDoc(healthId);
    expect(indexed).toMatchObject({ status: 'indexed', embeddingModel: 'fake-embedding', lastError: null });
    expect(indexed.chunkCount).toBeGreaterThan(0);
    expect(indexed.pageCount).toBe(1);

    const chunks = (
      await s.app.inject({
        method: 'GET',
        url: `/v1/knowledge-base/documents/${healthId}/chunks`,
        headers: bearer(s.tokens.admin),
      })
    ).json().data;
    expect(chunks.length).toBe(indexed.chunkCount);
    expect(chunks[0]).toMatchObject({ embeddingDimensions: 1536, pageStart: 1, documentVersion: 1 });
    expect(chunks.map((c: { content: string }) => c.content).join(' ')).toContain('Pre-existing diseases');

    // The original bytes are downloadable unchanged.
    const content = await s.app.inject({
      method: 'GET',
      url: `/v1/knowledge-base/documents/${healthId}/content`,
      headers: bearer(s.tokens.carol),
    });
    expect(content.statusCode).toBe(200);
    expect(content.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('[AC-AI-02] indexes TXT and DOCX files too', async () => {
    const txt = await upload(
      s.tokens.admin,
      { filename: 'motor-claims.txt', contentType: 'text/plain', data: Buffer.from(MOTOR_TEXT) },
      { category: 'motor' },
    );
    expect(txt.statusCode).toBe(201);
    motorId = txt.json().id;
    expect(txt.json().title).toBe('motor claims');

    const docx = await upload(
      s.tokens.admin,
      {
        filename: 'renewal.docx',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        data: await buildDocx([
          'Renewal guidelines',
          'Renew the policy before the renewal date; a 30 day grace period applies to premium payment.',
        ]),
      },
      { category: 'general' },
    );
    expect(docx.statusCode).toBe(201);
    await indexAll();
    expect((await getDoc(motorId)).status).toBe('indexed');
    expect((await getDoc(docx.json().id)).status).toBe('indexed');
  });

  it('[AC-AI-03] rejects unsupported, empty, spoofed and duplicate files', async () => {
    expect(
      (await upload(s.tokens.admin, { filename: 'x.png', contentType: 'image/png', data: PNG_BYTES }))
        .statusCode,
    ).toBe(415);
    expect(
      (await upload(s.tokens.admin, { filename: 'x.txt', contentType: 'text/plain', data: Buffer.alloc(0) }))
        .statusCode,
    ).toBe(400);
    // PNG bytes declared as PDF
    expect(
      (await upload(s.tokens.admin, { filename: 'x.pdf', contentType: 'application/pdf', data: PNG_BYTES }))
        .statusCode,
    ).toBe(415);
    // binary content named .txt
    expect(
      (
        await upload(s.tokens.admin, {
          filename: 'x.txt',
          contentType: 'text/plain',
          data: Buffer.from([0, 1, 2, 255, 254]),
        })
      ).statusCode,
    ).toBe(415);
    const dup = await upload(
      s.tokens.admin,
      { filename: 'copy.txt', contentType: 'text/plain', data: Buffer.from(MOTOR_TEXT) },
      { category: 'motor' },
    );
    expect(dup.statusCode).toBe(409);
    expect(JSON.stringify(dup.json())).toContain(motorId);
    // client visibility needs an existing client
    const bad = await upload(
      s.tokens.admin,
      { filename: 'c.txt', contentType: 'text/plain', data: Buffer.from('unique client text 1') },
      { category: 'general', visibility: 'client' },
    );
    expect(bad.statusCode).toBe(400);
  });

  it('[AC-AI-04] only admins can upload, replace, re-index, delete or inspect chunks', async () => {
    const file = {
      filename: 'n.txt',
      contentType: 'text/plain',
      data: Buffer.from('agent upload attempt text'),
    };
    for (const who of ['carol', 'alice'] as const) {
      expect((await upload(s.tokens[who], file)).statusCode).toBe(403);
      for (const [method, url] of [
        ['POST', `/v1/knowledge-base/documents/${healthId}/reindex`],
        ['DELETE', `/v1/knowledge-base/documents/${healthId}`],
        ['GET', `/v1/knowledge-base/documents/${healthId}/chunks`],
        ['GET', '/v1/knowledge-base/status'],
      ] as const) {
        expect((await s.app.inject({ method, url, headers: bearer(s.tokens[who]) })).statusCode).toBe(403);
      }
    }
    expect((await s.app.inject({ method: 'GET', url: '/v1/knowledge-base/documents' })).statusCode).toBe(401);
    expect(
      (await s.app.inject({ method: 'POST', url: '/v1/assistant/ask', payload: { question: 'hi there' } }))
        .statusCode,
    ).toBe(401);
  });
});

describe('answering', () => {
  it('[AC-AI-06] answers from retrieved chunks and returns source references', async () => {
    const res = await ask(s.tokens.carol, 'Which documents are required for a motor insurance claim?');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.grounded).toBe(true);
    expect(body.model).toBe('fake-chat');
    expect(body.sources[0]).toMatchObject({ ref: 1, documentId: motorId, cited: true, category: 'motor' });
    expect(body.timings).toEqual(
      expect.objectContaining({
        embedMs: expect.any(Number),
        retrievalMs: expect.any(Number),
        generationMs: expect.any(Number),
      }),
    );
    // The motor excerpt was sent to the LLM inside the context block, with the informational-only rules.
    const last = ai.chatCalls.at(-1)!;
    expect(last[0]!.content).toContain('never approve or reject claims');
    expect(last.at(-1)!.content).toContain('driving licence');
  });

  it('[AC-AI-06] uses metadata filters and follow-up history', async () => {
    const res = await ask(s.tokens.carol, 'What is excluded?', {
      categories: ['health'],
      history: [
        { role: 'user', content: 'Tell me about the health plan hospitalisation cover' },
        { role: 'assistant', content: 'It covers inpatient care [1].' },
      ],
    });
    const body = res.json();
    expect(body.sources.length).toBeGreaterThan(0);
    expect(body.sources.every((x: { category: string }) => x.category === 'health')).toBe(true);
    expect(ai.chatCalls.at(-1)!.some((m) => m.role === 'assistant')).toBe(true);
  });

  it('[AC-AI-06] gives a clear fallback without calling the LLM when nothing relevant is found', async () => {
    const before = ai.chatCalls.length;
    const res = await ask(s.tokens.carol, 'Quantum chromodynamics lattice gauge theory');
    expect(res.json()).toMatchObject({ grounded: false, sources: [], model: null });
    expect(res.json().answer).toMatch(/couldn't find/);
    expect(ai.chatCalls.length).toBe(before);
  });

  it('[AC-AI-09] caches answers per user and invalidates when documents change', async () => {
    const q = 'Which documents are required for a motor insurance claim?';
    expect((await ask(s.tokens.carol, q)).json().cached).toBe(true);
    // Another user never gets Carol's cached entry.
    expect((await ask(s.tokens.dave, q)).json().cached).toBe(false);
    await s.app.inject({
      method: 'POST',
      url: `/v1/knowledge-base/documents/${motorId}/reindex`,
      headers: bearer(s.tokens.admin),
    });
    await indexAll();
    expect((await ask(s.tokens.carol, q)).json().cached).toBe(false);
  });
});

describe('retrieval access control', () => {
  const CAROL_SECRET = 'Carol zebra-umbrella endorsement rider forty-two';
  const INTERNAL_SECRET = 'Internal underwriting margin playbook quasar';
  let carolDocId: string;
  let internalId: string;

  beforeAll(async () => {
    const c = await upload(
      s.tokens.admin,
      {
        filename: 'carol-endorsement.txt',
        contentType: 'text/plain',
        data: Buffer.from(`${CAROL_SECRET}. This endorsement applies to Carol's policy only.`),
      },
      { category: 'general', visibility: 'client', ownerClientId: ID.carol },
    );
    carolDocId = c.json().id;
    const i = await upload(
      s.tokens.admin,
      {
        filename: 'internal.txt',
        contentType: 'text/plain',
        data: Buffer.from(`${INTERNAL_SECRET}. Staff only guidance.`),
      },
      { category: 'general', visibility: 'internal' },
    );
    internalId = i.json().id;
    await indexAll();
  });

  it('[AC-AI-05] client A retrieves their own document; client B cannot, and its text never reaches the LLM', async () => {
    const own = (await ask(s.tokens.carol, CAROL_SECRET)).json();
    expect(own.sources.some((x: { documentId: string }) => x.documentId === carolDocId)).toBe(true);

    ai.chatCalls.length = 0;
    const other = (await ask(s.tokens.dave, CAROL_SECRET)).json();
    expect(other.sources.some((x: { documentId: string }) => x.documentId === carolDocId)).toBe(false);
    expect(ai.allPromptText()).not.toContain('zebra-umbrella endorsement');
    // Listing, metadata and download are hidden as well (404, no existence disclosure).
    for (const url of [
      `/v1/knowledge-base/documents/${carolDocId}`,
      `/v1/knowledge-base/documents/${carolDocId}/content`,
    ]) {
      expect((await s.app.inject({ method: 'GET', url, headers: bearer(s.tokens.dave) })).statusCode).toBe(
        404,
      );
    }
    const list = (
      await s.app.inject({
        method: 'GET',
        url: '/v1/knowledge-base/documents?pageSize=100',
        headers: bearer(s.tokens.dave),
      })
    ).json();
    expect(list.data.map((d: { id: string }) => d.id)).not.toContain(carolDocId);
  });

  it("[AC-AI-05] an agent sees an assigned client's document but not an unassigned client's", async () => {
    const alice = (await ask(s.tokens.alice, CAROL_SECRET)).json(); // alice is assigned carol
    expect(alice.sources.some((x: { documentId: string }) => x.documentId === carolDocId)).toBe(true);
    ai.chatCalls.length = 0;
    const bob = (await ask(s.tokens.bob, CAROL_SECRET)).json(); // bob is assigned erin only
    expect(bob.sources.some((x: { documentId: string }) => x.documentId === carolDocId)).toBe(false);
    expect(ai.allPromptText()).not.toContain('zebra-umbrella endorsement');
  });

  it('[AC-AI-05] admin-only (internal) documents are invisible to clients and agents', async () => {
    for (const who of ['carol', 'alice'] as const) {
      ai.chatCalls.length = 0;
      const res = (await ask(s.tokens[who], INTERNAL_SECRET)).json();
      expect(res.sources.some((x: { documentId: string }) => x.documentId === internalId)).toBe(false);
      expect(ai.allPromptText()).not.toContain('quasar');
    }
    const admin = (await ask(s.tokens.admin, INTERNAL_SECRET)).json();
    expect(admin.sources.some((x: { documentId: string }) => x.documentId === internalId)).toBe(true);
  });
});

describe('failures and lifecycle', () => {
  it('[AC-AI-07] blob upload failure -> 503 and nothing is recorded', async () => {
    flaky.failPut = true;
    const res = await upload(s.tokens.admin, {
      filename: 'f.txt',
      contentType: 'text/plain',
      data: Buffer.from('storage failure probe text'),
    });
    expect(res.statusCode).toBe(503);
    const rows = await s.db.query(`SELECT 1 FROM kb_documents WHERE file_name = 'f.txt'`);
    expect(rows).toHaveLength(0);
  });

  it('[AC-AI-07] extraction failure is permanent and reported on the document', async () => {
    const res = await upload(s.tokens.admin, {
      filename: 'broken.pdf',
      contentType: 'application/pdf',
      data: Buffer.from('%PDF-1.4 this is not really a pdf'),
    });
    await indexAll();
    const doc = await getDoc(res.json().id);
    expect(doc.status).toBe('failed');
    expect(doc.lastError).toMatch(/Could not read the file|No extractable text/);
    expect(await s.indexer.runOnce()).toBe(0); // not retried automatically
    await s.app.inject({
      method: 'DELETE',
      url: `/v1/knowledge-base/documents/${doc.id}`,
      headers: bearer(s.tokens.admin),
    });
  });

  it('[AC-AI-07] embedding and storage-read failures are retried, then succeed', async () => {
    const res = await upload(s.tokens.admin, {
      filename: 'retry.txt',
      contentType: 'text/plain',
      data: Buffer.from('Premium grace period retry probe document text'),
    });
    const id = res.json().id;
    ai.failEmbed = new AiError('AI service returned 503', 'unavailable', true, 503);
    await indexAll();
    expect(await getDoc(id)).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: 'AI service returned 503',
    });

    ai.failEmbed = undefined;
    flaky.failRead = true;
    await s.db.query('UPDATE kb_documents SET next_attempt_at = now() WHERE id = $1', [id]);
    await indexAll();
    expect(await getDoc(id)).toMatchObject({ status: 'failed', attempts: 2 });
    expect((await getDoc(id)).lastError).toMatch(/Storage read failed/);

    flaky.failRead = false;
    await s.db.query('UPDATE kb_documents SET next_attempt_at = now() WHERE id = $1', [id]);
    await indexAll();
    expect(await getDoc(id)).toMatchObject({ status: 'indexed', attempts: 3, lastError: null });
  });

  it('[AC-AI-07] LLM failure -> 503; generic message for clients, the reason for admins', async () => {
    ai.failChat = new AiError('AI service returned 500', 'unavailable', true, 500);
    const client = await ask(s.tokens.erin, 'How do I submit a health insurance claim for hospitalisation?');
    expect(client.statusCode).toBe(503);
    expect(client.json().detail).toMatch(/temporarily unavailable/);
    const admin = await ask(s.tokens.admin, 'How do I submit a health insurance claim for hospitalisation?');
    expect(admin.statusCode).toBe(503);
    expect(admin.json().detail).toContain('AI service returned 500');
    ai.failChat = new AiError('rate limited', 'rate_limited', true, 429);
    expect((await ask(s.tokens.erin, 'What does the health plan hospitalisation cover?')).statusCode).toBe(
      429,
    );
  });

  it('[AC-AI-07] vector database failure -> 503 for questions; indexing marks the document failed', async () => {
    await s.db.query('ALTER TABLE kb_chunks RENAME TO kb_chunks_offline');
    try {
      expect((await ask(s.tokens.erin, 'What is the claim procedure for motor accidents?')).statusCode).toBe(
        503,
      );
      await s.app.inject({
        method: 'POST',
        url: `/v1/knowledge-base/documents/${motorId}/reindex`,
        headers: bearer(s.tokens.admin),
      });
      await indexAll();
      expect((await getDoc(motorId)).status).toBe('failed');
    } finally {
      await s.db.query('ALTER TABLE kb_chunks_offline RENAME TO kb_chunks');
    }
    await s.db.query('UPDATE kb_documents SET next_attempt_at = now() WHERE id = $1', [motorId]);
    await indexAll();
    expect((await getDoc(motorId)).status).toBe('indexed');
  });

  it('[AC-AI-08] re-index replaces chunks idempotently and reuses unchanged embeddings', async () => {
    const before = await getDoc(healthId);
    const embedded = ai.embeddedTexts;
    const res = await s.app.inject({
      method: 'POST',
      url: `/v1/knowledge-base/documents/${healthId}/reindex`,
      headers: bearer(s.tokens.admin),
    });
    expect(res.statusCode).toBe(202);
    await indexAll();
    const after = await getDoc(healthId);
    expect(after).toMatchObject({
      status: 'indexed',
      version: before.version + 1,
      chunkCount: before.chunkCount,
    });
    expect(after.embeddingsReused).toBe(before.chunkCount);
    expect(ai.embeddedTexts).toBe(embedded); // nothing re-embedded
    const rows = await s.db.query<{ n: number; v: number }>(
      'SELECT count(*)::int AS n, min(document_version) AS v FROM kb_chunks WHERE document_id = $1',
      [healthId],
    );
    expect(rows[0]).toEqual({ n: before.chunkCount, v: after.version });
  });

  it('[AC-AI-08] replacing the file creates a new version; delete removes vectors and the stored file', async () => {
    const mp = multipart({}, [
      {
        filename: 'motor-v2.txt',
        contentType: 'text/plain',
        data: Buffer.from(`${MOTOR_TEXT}\n\nNew in version 2: claims must be reported within 48 hours.`),
      },
    ]);
    const put = await s.app.inject({
      method: 'PUT',
      url: `/v1/knowledge-base/documents/${motorId}/content`,
      headers: { ...bearer(s.tokens.admin), ...mp.headers },
      payload: mp.payload,
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ status: 'uploaded', fileName: 'motor-v2.txt' });
    await indexAll();
    expect((await getDoc(motorId)).status).toBe('indexed');

    const key = (await s.db.one<{ k: string }>('SELECT storage_key AS k FROM kb_documents WHERE id = $1', [
      motorId,
    ]))!.k;
    const del = await s.app.inject({
      method: 'DELETE',
      url: `/v1/knowledge-base/documents/${motorId}`,
      headers: bearer(s.tokens.admin),
    });
    expect(del.statusCode).toBe(204);
    expect(await s.db.query('SELECT 1 FROM kb_chunks WHERE document_id = $1', [motorId])).toHaveLength(0);
    expect(flaky.removed).toContain(key);
    await expect(flaky.read(key)).rejects.toThrow();
    const audit = await s.db.query(
      `SELECT action FROM audit_log WHERE resource_id = $1 ORDER BY occurred_at`,
      [motorId],
    );
    expect(audit.map((a) => (a as { action: string }).action)).toEqual(
      expect.arrayContaining(['kb_document.upload', 'kb_document.replace', 'kb_document.delete']),
    );
  });

  it('[AC-AI-04] status endpoint reports storage, models and counts', async () => {
    const res = await s.app.inject({
      method: 'GET',
      url: '/v1/knowledge-base/status',
      headers: bearer(s.tokens.admin),
    });
    expect(res.json()).toMatchObject({
      storage: { provider: 'local' },
      embedding: { model: 'fake-embedding', dimensions: 1536, configured: true },
      llm: { model: 'fake-chat', configured: true },
    });
    expect(res.json().chunks).toBeGreaterThan(0);
  });
});
