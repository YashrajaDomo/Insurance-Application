// Integration tests for documents: upload validation, storage keys, list/filter/sort, metadata and download headers.
import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ID,
  JPEG_BYTES,
  PDF_BYTES,
  PNG_BYTES,
  bearer,
  multipart,
  startService,
  type TestService,
} from './helpers.js';

let s: TestService;
beforeAll(async () => {
  s = await startService();
  await s.seedUsers();
});
afterAll(() => s.close());

function upload(token: string, fields: Record<string, string>, files: Parameters<typeof multipart>[1]) {
  const body = multipart(fields, files);
  return s.app.inject({
    method: 'POST',
    url: '/v1/documents',
    headers: { ...bearer(token), ...body.headers },
    payload: body.payload,
  });
}

describe('documents', () => {
  it('[AC-DOC-03] client uploads a PDF; stored under a random key with sha256 and DocumentUploaded emitted', async () => {
    const res = await upload(s.tokens.carol, { kind: 'claim_evidence' }, [
      { filename: 'receipt.pdf', contentType: 'application/pdf', data: PDF_BYTES },
    ]);
    expect(res.statusCode).toBe(201);
    const doc = res.json();
    expect(doc).toMatchObject({
      ownerClientId: ID.carol,
      kind: 'claim_evidence',
      fileName: 'receipt.pdf',
      contentType: 'application/pdf',
      sizeBytes: PDF_BYTES.length,
      createdBy: ID.carol,
      relatedId: null,
    });
    expect(doc.sha256).toMatch(/^[a-f0-9]{64}$/);
    const files = readdirSync(s.storageDir);
    expect(files.every((f) => /^[0-9a-f-]{36}$/.test(f))).toBe(true);
    await s.runtime.relay.flush();
    expect(
      s.broker.published.some(
        (e) => e.eventType === 'DocumentUploaded' && e.payload['documentId'] === doc.id,
      ),
    ).toBe(true);
  });

  it('[AC-DOC-03] accepts PNG and JPEG, sanitises traversal filenames', async () => {
    const png = await upload(s.tokens.carol, { kind: 'other' }, [
      { filename: '../../etc/passwd.png', contentType: 'image/png', data: PNG_BYTES },
    ]);
    expect(png.statusCode).toBe(201);
    expect(png.json().fileName).toBe('passwd.png');
    const jpg = await upload(s.tokens.carol, { kind: 'other' }, [
      { filename: '..\\..\\win.jpg', contentType: 'image/jpeg', data: JPEG_BYTES },
    ]);
    expect(jpg.statusCode).toBe(201);
    expect(jpg.json().fileName).toBe('win.jpg');
  });

  it('[AC-DOC-03] rejects oversize files with 413', async () => {
    const big = Buffer.concat([PDF_BYTES, Buffer.alloc(10 * 1024 * 1024)]);
    const res = await upload(s.tokens.carol, { kind: 'other' }, [
      { filename: 'big.pdf', contentType: 'application/pdf', data: big },
    ]);
    expect(res.statusCode).toBe(413);
    expect(res.json().code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('[AC-DOC-03] rejects wrong magic bytes, disallowed types and bad fields', async () => {
    const fake = await upload(s.tokens.carol, { kind: 'other' }, [
      { filename: 'x.pdf', contentType: 'application/pdf', data: Buffer.from('<html>evil</html>') },
    ]);
    expect(fake.statusCode).toBe(400);
    const mismatch = await upload(s.tokens.carol, { kind: 'other' }, [
      { filename: 'x.png', contentType: 'image/png', data: PDF_BYTES },
    ]);
    expect(mismatch.statusCode).toBe(400);
    const html = await upload(s.tokens.carol, { kind: 'other' }, [
      { filename: 'x.html', contentType: 'text/html', data: Buffer.from('<html>') },
    ]);
    expect(html.statusCode).toBe(415);
    const kind = await upload(s.tokens.carol, { kind: 'policy_document' }, [
      { filename: 'x.pdf', contentType: 'application/pdf', data: PDF_BYTES },
    ]);
    expect(kind.statusCode).toBe(400);
    const noFile = await upload(s.tokens.carol, { kind: 'other' }, []);
    expect(noFile.statusCode).toBe(400);
    const two = await upload(s.tokens.carol, { kind: 'other' }, [
      { filename: 'a.pdf', contentType: 'application/pdf', data: PDF_BYTES },
      { filename: 'b.pdf', contentType: 'application/pdf', data: PDF_BYTES },
    ]);
    expect(two.statusCode).toBe(400);
    const json = await s.app.inject({
      method: 'POST',
      url: '/v1/documents',
      headers: bearer(s.tokens.carol),
      payload: { kind: 'other' },
    });
    expect(json.statusCode).toBe(415);
  });

  it('[AC-DOC-02] agent uploads for an assigned client; ownerClientId required for agents/admins', async () => {
    const ok = await upload(s.tokens.alice, { kind: 'claim_evidence', ownerClientId: ID.dave }, [
      { filename: 'a.pdf', contentType: 'application/pdf', data: PDF_BYTES },
    ]);
    expect(ok.statusCode).toBe(201);
    expect(ok.json().ownerClientId).toBe(ID.dave);
    const missing = await upload(s.tokens.admin, { kind: 'other' }, [
      { filename: 'a.pdf', contentType: 'application/pdf', data: PDF_BYTES },
    ]);
    expect(missing.statusCode).toBe(400);
  });

  it('[AC-DOC-04] download sets attachment disposition, nosniff and the stored content type', async () => {
    const up = await upload(s.tokens.carol, { kind: 'other' }, [
      { filename: 'rapport é.pdf', contentType: 'application/pdf', data: PDF_BYTES },
    ]);
    const res = await s.app.inject({
      method: 'GET',
      url: `/v1/documents/${up.json().id}/content`,
      headers: bearer(s.tokens.carol),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="rapport _.pdf"; filename*=UTF-8''rapport%20%C3%A9.pdf`,
    );
    expect(res.rawPayload.equals(PDF_BYTES)).toBe(true);
    const meta = await s.app.inject({
      method: 'GET',
      url: `/v1/documents/${up.json().id}`,
      headers: bearer(s.tokens.carol),
    });
    expect(meta.json()).toEqual(up.json());
  });

  it('[AC-LST-01] lists documents with filters and sort', async () => {
    const res = await s.app.inject({
      method: 'GET',
      url: '/v1/documents?kind=other&sort=fileName',
      headers: bearer(s.tokens.carol),
    });
    expect(res.statusCode).toBe(200);
    const names = res.json().data.map((d: { fileName: string }) => d.fileName);
    expect(names).toEqual([...names].sort());
    expect(
      res
        .json()
        .data.every(
          (d: { kind: string; ownerClientId: string }) => d.kind === 'other' && d.ownerClientId === ID.carol,
        ),
    ).toBe(true);
    const admin = await s.app.inject({
      method: 'GET',
      url: `/v1/documents?ownerClientId=${ID.dave}`,
      headers: bearer(s.tokens.admin),
    });
    expect(admin.json().data.every((d: { ownerClientId: string }) => d.ownerClientId === ID.dave)).toBe(true);
    expect(admin.json().page.totalItems).toBe(1);
    const bad = await s.app.inject({
      method: 'GET',
      url: '/v1/documents?sort=sha256',
      headers: bearer(s.tokens.carol),
    });
    expect(bad.statusCode).toBe(400);
  });
});
