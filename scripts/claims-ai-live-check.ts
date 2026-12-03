// Live check of the AI claim intake against the running app (npm run dev) and the real Azure AI configuration:
// carol buys an auto policy, files a guided claim with a generated repair-estimate PDF, the AI reads it and asks
// follow-ups, carol submits, the admin sees the AI recommendation (carol cannot) and makes the final decision.
// Usage: npx tsx scripts/claims-ai-live-check.ts [--base-url http://localhost:8080]
import { readFileSync, existsSync } from 'node:fs';
import { Client, type Json } from '../tests/e2e/client.js';

const arg = process.argv.indexOf('--base-url');
const base = arg > 0 ? process.argv[arg + 1]! : 'http://localhost:8080';
const envPw = existsSync('.env')
  ? /^SEED_PASSWORD=(.*)$/m.exec(readFileSync('.env', 'utf8'))?.[1]?.trim()
  : undefined;
const password =
  process.env.SEED_PASSWORD || (envPw && envPw !== 'CHANGE_ME' ? envPw : 'Dev-Local-Passw0rd!');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function ok(res: { status: number; body: Json }, status = 200): Json {
  if (res.status !== status)
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}
function step(text: string) {
  console.log(`\n== ${text}`);
}

/** A one-page PDF with the given lines of text (Helvetica), enough for text extraction. */
function textPdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const content = `BT /F1 12 Tf 50 780 Td 16 TL ${lines.map((l) => `(${esc(l)}) '`).join(' ')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

async function main() {
  const login = (email: string) => new Client(base).login(email, password);
  const carol = await login('carol.client@insure.local');
  const admin = await login('admin@insure.local');
  const me = ok(await carol.get('/api/v1/customers/me'));
  const today = new Date().toISOString().slice(0, 10);

  step('carol buys an auto policy');
  const quote = ok(
    await carol.post('/api/v1/quotes', {
      productId: '10000000-0000-4000-8000-000000000001',
      inputs: { driverAge: 35, vehicleValueBand: 'medium', region: 'north' },
      coverageCodes: ['COLLISION'],
    }),
    201,
  );
  const draft = ok(await carol.post(`/api/v1/quotes/${quote.id}/convert`), 201);
  ok(await carol.post(`/api/v1/policies/${draft.id}/submit`));
  ok(await admin.post(`/api/v1/policies/${draft.id}/decision`, { decision: 'approve' }));
  let invoice: Json | undefined;
  for (let i = 0; i < 40 && !invoice; i++, await sleep(500))
    invoice = ok(await carol.get(`/api/v1/invoices?policyId=${draft.id}`)).data[0];
  ok(
    await carol.post(
      '/api/v1/payments',
      { invoiceId: invoice!.id, paymentMethodToken: 'tok_visa_success' },
      { 'idempotency-key': crypto.randomUUID() },
    ),
    201,
  );
  let policy: Json = {};
  for (let i = 0; i < 40 && policy.status !== 'active'; i++, await sleep(500))
    policy = ok(await carol.get(`/api/v1/policies/${draft.id}`));
  console.log(`policy ${policy.policyNumber} is ${policy.status}`);

  step('guided intake');
  const intake0 = ok(await carol.post('/api/v1/claim-intakes', { policyId: policy.id }), 201);
  const id = intake0.id as string;
  let intake = ok(
    await carol.patch(`/api/v1/claim-intakes/${id}`, { coverageCode: policy.coverages[0].code }),
  );
  console.log(
    `line=${intake.productLine} checklist=${(intake.checklist as Json[]).map((c) => c.key).join(',')}`,
  );
  ok(
    await carol.patch(`/api/v1/claim-intakes/${id}`, {
      personalInfoConfirmed: true,
      policyReviewed: true,
      incidentDate: today,
      description: 'A delivery van reversed into my parked car and dented the rear bumper and tailgate.',
      claimedAmountMinor: 84_000,
    }),
  );

  step('upload a repair estimate PDF; the AI reads it');
  const pdf = textPdf([
    'Northside Auto Body Repairs Ltd',
    'REPAIR ESTIMATE  No. RE-20931',
    `Date: ${today}`,
    `Customer: ${me.fullName || 'Carol Client'}`,
    'Vehicle: 2019 Toyota Corolla, reg. KX19 ABC',
    'Rear bumper replacement ........ 520.00',
    'Tailgate panel repair .......... 230.00',
    'Paint and labour ............... 90.00',
    'TOTAL (USD) .................... 840.00',
  ]);
  const registration = textPdf([
    'VEHICLE REGISTRATION CERTIFICATE',
    'Registration mark: KX19 ABC',
    'Make / model: Toyota Corolla 1.8 Hybrid',
    'Date of first registration: 2019-03-14',
    `Registered keeper: ${me.fullName || 'Carol Client'}`,
    'Issued by: Vehicle Licensing Authority',
  ]);
  const photoArg = process.argv.indexOf('--photo');
  const files = [
    { name: 'repair-estimate.pdf', type: 'application/pdf', data: pdf },
    { name: 'registration.pdf', type: 'application/pdf', data: registration },
    ...(photoArg > 0
      ? [{ name: 'damage.png', type: 'image/png', data: readFileSync(process.argv[photoArg + 1]!) }]
      : []),
  ];
  for (const file of files) {
    const doc = ok(
      await carol.upload('/api/v1/documents', { kind: 'claim_evidence', relatedId: id }, file),
      201,
    );
    for (let i = 0; i < 20; i++) {
      const r = await carol.post(`/api/v1/claim-intakes/${id}/documents`, { documentId: doc.id });
      if (r.status === 201) break;
      await sleep(500);
    }
  }
  for (let i = 0; i < 120; i++, await sleep(1000)) {
    intake = ok(await carol.get(`/api/v1/claim-intakes/${id}`));
    if ((intake.documents as Json[]).every((d) => d.readStatus !== 'reading')) break;
  }
  for (const d of intake.documents as Json[]) console.log('client sees:', JSON.stringify(d));

  ok(await carol.patch(`/api/v1/claim-intakes/${id}`, { priorClaimsAnswer: 'none' }));
  step('readiness check (client view)');
  const check = ok(await carol.post(`/api/v1/claim-intakes/${id}/check`));
  console.log(`ready=${check.ready} assistant=${check.assistant}`);
  for (const c of check.checks as Json[]) console.log(` - [${c.result}] ${c.detail}`);
  for (const q of check.followUps as string[]) console.log(` ? ${q}`);
  if (/recommend|approve|reject/i.test(JSON.stringify(check.checks) + JSON.stringify(check.followUps)))
    throw new Error('verdict leaked to the client');
  if ((check.followUps as string[]).length)
    ok(
      await carol.patch(`/api/v1/claim-intakes/${id}`, {
        followUpAnswers: (check.followUps as string[]).map((question) => ({
          question,
          answer: 'Nobody was injured; the van driver gave me his insurance details. Photos follow.',
        })),
      }),
    );

  step('submit');
  const submitted = await carol.post(`/api/v1/claim-intakes/${id}/submit`, { declaration: true });
  if (submitted.status !== 201) {
    console.log(
      'submit blocked (expected when required documents are missing):',
      JSON.stringify(submitted.body.errors),
    );
    return;
  }
  const claimId = submitted.body.claimId as string;
  console.log(`claim ${submitted.body.claimNumber} submitted`);

  step('AI assessment (admin view)');
  let a: Json = {};
  for (
    let i = 0;
    i < 180 && !['completed', 'unavailable', 'failed'].includes(a.status);
    i++, await sleep(1000)
  )
    a = ok(await admin.get(`/api/v1/claims/${claimId}/assessment`));
  console.log(
    `status=${a.status} recommendation=${a.recommendation} confidence=${a.confidence} model=${a.model}`,
  );
  console.log(`summary: ${a.summary}`);
  for (const r of a.reasons as string[]) console.log(` + ${r}`);
  for (const r of a.concerns as string[]) console.log(` - ${r}`);
  console.log(`carol GET assessment -> ${(await carol.get(`/api/v1/claims/${claimId}/assessment`)).status}`);

  step('admin decides');
  ok(
    await admin.post(`/api/v1/claims/${claimId}/assign`, {
      assessorId: '00000000-0000-4000-8000-000000000001',
    }),
  );
  const decision = a.recommendation === 'reject' ? 'reject' : 'approve';
  ok(
    await admin.post(`/api/v1/claims/${claimId}/decision`, {
      decision,
      reason: 'Live check decision.',
      ...(decision === 'approve' ? { approvedAmountMinor: 84_000 } : {}),
    }),
  );
  const after = ok(await admin.get(`/api/v1/claims/${claimId}/assessment`));
  console.log(`adminDecision=${after.adminDecision} followedAi=${after.followedAi}`);
  console.log('\nLIVE CHECK OK');
}

main().catch((err) => {
  console.error('LIVE CHECK FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
