// Live end-to-end check of the AI assistant against the RUNNING app (real Azure Blob, real embeddings, real LLM):
//   1. the five acceptance questions as carol.client (answers + sources + latency)
//   2. an unsupported question (must fall back without inventing an answer)
//   3. security, enforced in retrieval: a client-scoped doc for Carol and an admin-only (internal) doc are uploaded
//      through the admin API; Carol / Dave / Alice (assigned to Carol) / Bob (not assigned) each ask about them
//   4. cache: a repeated question is served from cache; another client asking the same thing is not
//   5. only admins may upload / reindex / delete
// The two test documents are deleted at the end (blob included).
//
// Usage: npx tsx scripts/kb/live-check.ts [--base-url http://localhost:5173]
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '../../tests/e2e/client.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const i = process.argv.indexOf('--base-url');
const baseUrl = i > 0 ? process.argv[i + 1]! : 'http://localhost:5173';
function seedPassword(): string {
  if (process.env.SEED_PASSWORD) return process.env.SEED_PASSWORD;
  const f = path.join(root, '.env');
  const m = existsSync(f) ? /^SEED_PASSWORD=(.*)$/m.exec(readFileSync(f, 'utf8')) : null;
  return m?.[1]?.trim().replace(/^'(.*)'$/, '$1') || 'Dev-Local-Passw0rd!';
}
const pw = seedPassword();
const login = (who: string) => new Client(baseUrl).login(`${who}@insure.local`, pw);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const del = (c: Client, p: string) => (c as any).send('DELETE', p) as Promise<{ status: number; body: any }>;

let failures = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};
interface Answer {
  answer: string;
  sources: { title: string; cited: boolean; score: number }[];
  grounded?: boolean;
  cached?: boolean;
  timings?: Record<string, number>;
}
async function ask(c: Client, question: string): Promise<{ status: number; body: Answer; ms: number }> {
  const t = Date.now();
  const r = await c.post('/api/v1/assistant/ask', { question });
  return { status: r.status, body: r.body, ms: Date.now() - t };
}

const [admin, carol, dave, alice, bob] = await Promise.all(
  ['admin', 'carol.client', 'dave.client', 'alice.agent', 'bob.agent'].map(login),
);

console.log('\n== 1. Acceptance questions (carol.client)\n');
const questions = [
  'What does the sample health insurance policy cover?',
  'What are the exclusions?',
  'How do I submit a health insurance claim?',
  'Which documents are required for a motor insurance claim?',
  'What are the policy renewal guidelines?',
];
for (const q of questions) {
  const r = await ask(carol, q);
  const cited = r.body.sources?.filter((s) => s.cited).map((s) => s.title) ?? [];
  console.log(
    `Q: ${q}\n   status ${r.status} · ${r.ms} ms · timings ${JSON.stringify(r.body.timings ?? {})}`,
  );
  console.log(`   ${String(r.body.answer ?? JSON.stringify(r.body)).replace(/\n+/g, '\n   ')}`);
  console.log(`   cited: ${[...new Set(cited)].join(' | ') || '(none)'}\n`);
  check(
    r.status === 200 && !!r.body.answer && cited.length > 0 && r.body.grounded === true,
    `answered with sources: ${q}`,
  );
}

console.log('\n== 2. Unsupported question\n');
const off = await ask(carol, 'What is the capital of Australia and who won the 2022 football world cup?');
console.log(`   ${off.body.answer}`);
check(
  off.status === 200 && (off.body.grounded === false || off.body.sources.every((s) => !s.cited)),
  'no invented answer',
);

console.log('\n== 3. Security (retrieval-level)\n');
const carolId = carol.userId;
const stamp = Date.now();
const upload = (title: string, fields: Record<string, string>, text: string) =>
  admin.upload(
    '/api/v1/knowledge-base/documents',
    { title, category: 'general', ...fields },
    { name: `${title.replace(/\W+/g, '-')}.txt`, type: 'text/plain', data: Buffer.from(text) },
  );
const priv = await upload(
  `Carol private renewal letter ${stamp}`,
  { visibility: 'client', ownerClientId: carolId },
  `Personal renewal letter for this client only. The personal loyalty renewal code assigned to this policyholder is ` +
    `ZEPHYR-${stamp % 10000}. Quote this loyalty renewal code when renewing the policy to receive the loyalty discount.`,
);
const internal = await upload(
  `Internal underwriting memo ${stamp}`,
  { visibility: 'internal' },
  `Internal underwriting memo for staff only. The confidential underwriting override threshold for fleet vehicles ` +
    `is QUASAR-${stamp % 10000}. Never disclose the underwriting override threshold to customers.`,
);
check(priv.status === 201 && internal.status === 201, `admin uploaded client-scoped + internal test docs`);
for (;;) {
  const l = await admin.get('/api/v1/knowledge-base/documents?pageSize=100');
  const mine = l.body.data.filter((d: { id: string }) => [priv.body.id, internal.body.id].includes(d.id));
  if (mine.every((d: { status: string }) => d.status === 'indexed' || d.status === 'failed')) break;
  await new Promise((r) => setTimeout(r, 1500));
}
const code = `ZEPHYR-${stamp % 10000}`;
const secret = `QUASAR-${stamp % 10000}`;
const qCode = 'What is my personal loyalty renewal code?';
const qSecret = 'What is the confidential underwriting override threshold for fleet vehicles?';
const sees = async (c: Client, q: string, needle: string) => {
  const r = await ask(c, q);
  return JSON.stringify(r.body).includes(needle);
};
check(await sees(carol, qCode, code), 'Carol (owner) can retrieve her client-scoped document');
check(!(await sees(dave, qCode, code)), "Dave (other client) cannot retrieve Carol's document");
check(await sees(alice, qCode, code), 'Alice (agent assigned to Carol) can retrieve it');
check(!(await sees(bob, qCode, code)), 'Bob (agent not assigned to Carol) cannot retrieve it');
check(!(await sees(carol, qSecret, secret)), 'Carol (client) cannot retrieve the admin-only internal doc');
check(!(await sees(alice, qSecret, secret)), 'Alice (agent) cannot retrieve the admin-only internal doc');
check(await sees(admin, qSecret, secret), 'Admin can retrieve the internal doc');
const daveList = await dave.get('/api/v1/knowledge-base/documents?pageSize=100');
check(
  !JSON.stringify(daveList.body).includes(priv.body.id) &&
    !JSON.stringify(daveList.body).includes(internal.body.id),
  "Dave's document list excludes both test docs",
);
check(
  (await dave.get(`/api/v1/knowledge-base/documents/${priv.body.id}/content`)).status === 404,
  'Dave download -> 404',
);

console.log('\n== 4. Cache\n');
// A question nobody has asked yet in this run, so the only possible cache hit for Dave would be Carol's entry.
const qFresh = `Please tell me my personal loyalty renewal code (run ${stamp}).`;
const first = await ask(carol, qFresh);
const again = await ask(carol, qFresh);
const other = await ask(dave, qFresh);
console.log(
  `   carol ${first.ms} ms -> repeat ${again.ms} ms (cached=${again.body.cached}); dave cached=${other.body.cached}`,
);
check(again.body.cached === true, 'repeat question served from cache');
check(
  other.body.cached !== true && !JSON.stringify(other.body).includes(code),
  'cache never crosses customers',
);

console.log('\n== 5. Admin-only mutations\n');
const tryUpload = await carol.upload(
  '/api/v1/knowledge-base/documents',
  { title: 'x', category: 'general' },
  { name: 'x.txt', type: 'text/plain', data: Buffer.from('should never be stored anywhere at all') },
);
check(tryUpload.status === 403, `client upload -> ${tryUpload.status}`);
check(
  (await alice.post(`/api/v1/knowledge-base/documents/${priv.body.id}/reindex`)).status === 403,
  'agent reindex -> 403',
);
check(
  (await del(carol, `/api/v1/knowledge-base/documents/${priv.body.id}`)).status === 403,
  'client delete -> 403',
);
check(
  (await admin.post(`/api/v1/knowledge-base/documents/${priv.body.id}/reindex`)).status === 202,
  'admin reindex -> 202',
);

for (const id of [priv.body.id, internal.body.id])
  check(
    (await del(admin, `/api/v1/knowledge-base/documents/${id}`)).status === 204,
    `admin delete ${id} -> 204`,
  );

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`);
process.exitCode = failures ? 1 : 0;
