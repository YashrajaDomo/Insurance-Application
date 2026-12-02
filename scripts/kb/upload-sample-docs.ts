// Uploads the sample knowledge-base PDFs through the REAL app: browser-style OIDC login as the seeded admin via the
// gateway, then POST /api/v1/knowledge-base/documents for each file (the same API the admin UI uses), then waits
// until the background pipeline (storage -> extraction -> chunking -> embeddings -> pgvector) reports each one.
// Already-present files (409 duplicate) are reported, not re-uploaded.
//
// Usage: npx tsx scripts/kb/upload-sample-docs.ts [--base-url http://localhost:5173] [--email admin@insure.local]
//        Password: SEED_PASSWORD env var, else .env, else the dev-local default.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '../../tests/e2e/client.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : def;
};
function seedPassword(): string {
  if (process.env.SEED_PASSWORD) return process.env.SEED_PASSWORD;
  const envFile = path.join(root, '.env');
  if (existsSync(envFile)) {
    const m = /^SEED_PASSWORD=(.*)$/m.exec(readFileSync(envFile, 'utf8'));
    if (m && m[1] && m[1] !== 'CHANGE_ME') return m[1].trim().replace(/^'(.*)'$/, '$1');
  }
  return 'Dev-Local-Passw0rd!';
}

const baseUrl = arg('base-url', process.env.KB_BASE_URL ?? 'http://localhost:5173');
const email = arg('email', 'admin@insure.local');
const dir = path.join(root, 'docs/knowledge-base/samples');

interface ManifestDoc {
  id: string;
  file: string;
  title: string;
  category: string;
  visibility: string;
  description: string;
  sha256: string;
}

const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as {
  documents: ManifestDoc[];
};
const admin = await new Client(baseUrl).login(email, seedPassword());
console.log(`Signed in as ${email} via ${baseUrl}\n`);

const ids = new Map<string, string>();
for (const d of manifest.documents) {
  const data = readFileSync(path.join(dir, d.file));
  const res = await admin.upload(
    '/api/v1/knowledge-base/documents',
    { title: d.title, category: d.category, visibility: d.visibility, description: d.description },
    { name: d.file, type: 'application/pdf', data },
  );
  if (res.status === 201) {
    ids.set(d.file, res.body.id);
    console.log(`uploaded   ${d.id}  ${d.file}  -> ${res.body.id} (${res.body.storageProvider})`);
  } else if (res.status === 409) {
    const existing = /duplicate of document ([0-9a-f-]{36})/.exec(JSON.stringify(res.body))?.[1];
    if (existing) ids.set(d.file, existing);
    console.log(`present    ${d.id}  ${d.file}  -> ${existing} (duplicate, not re-uploaded)`);
  } else {
    console.error(`FAILED     ${d.id}  ${d.file}: ${res.status} ${JSON.stringify(res.body)}`);
    process.exitCode = 1;
  }
}

// Wait for the pipeline to finish (indexed or failed) for every document.
const deadline = Date.now() + 10 * 60_000;
let docs: {
  id: string;
  title: string;
  status: string;
  chunkCount: number;
  storageProvider: string;
  lastError: string | null;
  embeddingModel: string | null;
  extractMs: number | null;
  embedMs: number | null;
}[] = [];
for (;;) {
  const list = await admin.get('/api/v1/knowledge-base/documents?pageSize=100');
  docs = list.body.data.filter((x: { id: string }) => [...ids.values()].includes(x.id));
  const pending = docs.filter((x) => x.status === 'uploaded' || x.status === 'processing');
  if (pending.length === 0 || Date.now() > deadline) break;
  process.stdout.write(`\rwaiting for indexing: ${docs.length - pending.length}/${docs.length} done`);
  await new Promise((r) => setTimeout(r, 2000));
}
console.log('\n');
console.table(
  docs.map((x) => ({
    title: x.title.slice(0, 48),
    status: x.status,
    chunks: x.chunkCount,
    storage: x.storageProvider,
    model: x.embeddingModel,
    'extract ms': x.extractMs,
    'embed ms': x.embedMs,
    error: x.lastError?.slice(0, 60) ?? '',
  })),
);
const status = await admin.get('/api/v1/knowledge-base/status');
console.log('pipeline status:', JSON.stringify(status.body, null, 2));
if (docs.some((x) => x.status !== 'indexed')) process.exitCode = 1;
