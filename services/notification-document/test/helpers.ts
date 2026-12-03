// Shared test setup: boots the service on PGlite + in-memory broker, seed users, event fixtures, multipart builder.
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { InMemoryBroker, makeEvent, type EventEnvelope, type Role } from '@insurance/service-kit';
import { createTestAuth, testEnv } from '@insurance/service-kit/testing';
import { buildService } from '../src/app.js';
import type { MockEmailProvider } from '../src/email.js';
import type { AiClient } from '../src/knowledge/foundry.js';
import type { DocumentStorage } from '../src/storage.js';

export const ID = {
  admin: '00000000-0000-4000-8000-000000000001',
  alice: '00000000-0000-4000-8000-000000000011',
  bob: '00000000-0000-4000-8000-000000000012',
  carol: '00000000-0000-4000-8000-000000000101',
  dave: '00000000-0000-4000-8000-000000000102',
  erin: '00000000-0000-4000-8000-000000000103',
  sam: '00000000-0000-4000-8000-000000000104',
};

const USERS: {
  id: string;
  email: string;
  name: string;
  role: Role;
  status?: 'suspended';
  assigned?: string[];
}[] = [
  { id: ID.admin, email: 'admin@insure.local', name: 'Admin', role: 'admin' },
  {
    id: ID.alice,
    email: 'alice.agent@insure.local',
    name: 'Alice Agent',
    role: 'agent',
    assigned: [ID.carol, ID.dave],
  },
  { id: ID.bob, email: 'bob.agent@insure.local', name: 'Bob Agent', role: 'agent', assigned: [ID.erin] },
  { id: ID.carol, email: 'carol.client@insure.local', name: 'Carol Client', role: 'client' },
  { id: ID.dave, email: 'dave.client@insure.local', name: 'Dave Client', role: 'client' },
  { id: ID.erin, email: 'erin.client@insure.local', name: 'Erin Client', role: 'client' },
  {
    id: ID.sam,
    email: 'sam.suspended@insure.local',
    name: 'Sam Suspended',
    role: 'client',
    status: 'suspended',
  },
];

/** Builds a schema-valid envelope as another service would publish it. */
export function envelope(
  eventType: string,
  payload: object,
  aggregateId: string = randomUUID(),
  version = 1,
): EventEnvelope {
  const producer = eventType.startsWith('Identity')
    ? 'identity-access'
    : eventType.startsWith('Customer')
      ? 'customer-product'
      : eventType.startsWith('Claim')
        ? 'claims'
        : ['InvoiceIssued', 'PaymentSucceeded', 'PaymentFailed', 'RefundCompleted'].includes(eventType)
          ? 'payments-billing'
          : 'quote-policy';
  return makeEvent(
    {
      eventType,
      aggregateType: 'test',
      aggregateId,
      aggregateVersion: version,
      payload: payload as Record<string, unknown>,
    },
    { producer, actor: { userId: 'system', role: 'system' }, correlationId: `corr-${randomUUID()}` },
  ) as EventEnvelope;
}

export function identityChanged(
  u: { id: string; email: string; name: string; role: Role; status?: string; assigned?: string[] },
  change: string,
  version: number,
): EventEnvelope {
  return envelope(
    'IdentityChanged',
    {
      userId: u.id,
      role: u.role,
      status: u.status ?? 'active',
      email: u.email,
      displayName: u.name,
      change,
      ...(u.role === 'agent' ? { assignedClientIds: u.assigned ?? [] } : {}),
    },
    u.id,
    version,
  );
}

export const POLICY_ID = '20000000-0000-4000-8000-000000000001';
export const ERIN_POLICY_ID = '20000000-0000-4000-8000-000000000003';
const PRODUCT_ID = '10000000-0000-4000-8000-000000000001';
const CLAIM_ID = '30000000-0000-4000-8000-000000000001';
const PAYMENT_ID = '40000000-0000-4000-8000-000000000001';
const INVOICE_ID = '50000000-0000-4000-8000-000000000001';

/** One schema-valid payload per consumed event type, for client `clientId`. */
export function fixtures(clientId: string = ID.carol, policyId: string = POLICY_ID): Record<string, object> {
  const policy = { policyId, policyNumber: 'POL-2026-000001', clientId };
  return {
    CustomerUpdated: {
      clientId,
      email: 'carol.contact@example.com',
      fullName: 'Carol C. Contact',
      profileComplete: true,
      change: 'updated',
    },
    QuoteCreated: {
      quoteId: randomUUID(),
      clientId,
      productId: PRODUCT_ID,
      productName: 'Standard Auto',
      totalPremiumMinor: 98_765,
      currency: 'USD',
      validUntil: '2026-12-31',
      pricingVersion: 1,
      engineVersion: '1',
      createdBy: clientId,
    },
    QuoteConverted: { quoteId: randomUUID(), ...policy },
    PolicySubmitted: {
      ...policy,
      productId: PRODUCT_ID,
      productName: 'Standard Auto',
      premiumMinor: 98_765,
      currency: 'USD',
      underwritingFlags: [],
    },
    PolicyApproved: {
      ...policy,
      productId: PRODUCT_ID,
      productName: 'Standard Auto',
      premiumMinor: 98_765,
      currency: 'USD',
      approvedBy: ID.admin,
    },
    PolicyActivated: {
      ...policy,
      productId: PRODUCT_ID,
      productName: 'Standard Auto',
      premiumMinor: 98_765,
      currency: 'USD',
      effectiveDate: '2026-01-01',
      expiryDate: '2026-12-31',
      renewalDate: '2026-12-01',
      coverages: [
        {
          code: 'LIAB',
          name: 'Liability',
          limitMinor: 10_000_000,
          deductibleMinor: 50_000,
          premiumMinor: 20_000,
        },
      ],
      paymentId: PAYMENT_ID,
    },
    PolicyCancelled: {
      ...policy,
      previousStatus: 'active',
      cancellationReason: 'CLIENT_REQUEST',
      wasActive: true,
    },
    PolicyExpired: { ...policy, expiryDate: '2026-12-31' },
    ClaimSubmitted: {
      claimId: CLAIM_ID,
      claimNumber: 'CLM-2026-000001',
      clientId,
      policyId,
      policyNumber: 'POL-2026-000001',
      coverageCode: 'LIAB',
      incidentDate: '2026-03-01',
      claimedAmountMinor: 150_000,
      currency: 'USD',
    },
    ClaimAssessed: {
      claimId: CLAIM_ID,
      claimNumber: 'CLM-2026-000001',
      clientId,
      status: 'completed',
      recommendation: 'approve',
      confidence: 0.8,
    },
    ClaimStatusChanged: {
      claimId: CLAIM_ID,
      claimNumber: 'CLM-2026-000001',
      clientId,
      policyId,
      from: 'under_review',
      to: 'approved',
      approvedAmountMinor: 100_000,
      currency: 'USD',
    },
    ClaimPaid: {
      claimId: CLAIM_ID,
      claimNumber: 'CLM-2026-000001',
      clientId,
      policyId,
      amountMinor: 100_000,
      currency: 'USD',
      paymentId: PAYMENT_ID,
    },
    InvoiceIssued: {
      invoiceId: INVOICE_ID,
      invoiceNumber: 'INV-2026-000001',
      clientId,
      policyId,
      amountMinor: 98_765,
      currency: 'USD',
      dueDate: '2026-02-01',
    },
    PaymentSucceeded: {
      paymentId: PAYMENT_ID,
      kind: 'premium',
      clientId,
      amountMinor: 98_765,
      currency: 'USD',
      invoiceId: INVOICE_ID,
      policyId,
      providerRef: 'mock_1',
    },
    PaymentFailed: {
      paymentId: PAYMENT_ID,
      kind: 'premium',
      clientId,
      amountMinor: 98_765,
      currency: 'USD',
      invoiceId: INVOICE_ID,
      failureCode: 'card_declined',
    },
    RefundCompleted: {
      refundId: randomUUID(),
      paymentId: PAYMENT_ID,
      clientId,
      policyId,
      amountMinor: 98_765,
      currency: 'USD',
      reason: 'Cancelled',
      compensation: false,
    },
  };
}

/** Event type -> [templateKey, notifies assigned agents?, notifies admins?]. ClaimAssessed (admins only) is tested separately. */
export const EXPECTED: Record<string, [string, boolean, boolean?]> = {
  QuoteCreated: ['quote_created', false],
  QuoteConverted: ['quote_converted', false],
  PolicySubmitted: ['policy_submitted', true],
  PolicyApproved: ['policy_approved', true],
  PolicyActivated: ['policy_activated', true],
  PolicyCancelled: ['policy_cancelled', true],
  PolicyExpired: ['policy_expired', true],
  ClaimSubmitted: ['claim_submitted', true, true],
  ClaimStatusChanged: ['claim_status_changed', true],
  ClaimPaid: ['claim_paid', true],
  InvoiceIssued: ['invoice_issued', false],
  PaymentSucceeded: ['payment_succeeded', false],
  PaymentFailed: ['payment_failed', false],
  RefundCompleted: ['refund_completed', false],
};

export async function startService(
  extraEnv: Record<string, string> = {},
  seams: { ai?: AiClient; kbStorage?: (storageDir: string) => DocumentStorage } = {},
) {
  const broker = new InMemoryBroker();
  const auth = await createTestAuth();
  const storageDir = mkdtempSync(path.join(os.tmpdir(), 'nd-docs-'));
  const svc = await buildService({
    env: testEnv('notification-document', { STORAGE_DIR: storageDir, ...extraEnv }),
    broker,
    verifier: auth.verifier,
    ...(seams.ai ? { ai: seams.ai } : {}),
    ...(seams.kbStorage ? { kbStorage: seams.kbStorage(storageDir) } : {}),
  });
  const tokens: Record<keyof typeof ID, string> = {} as Record<keyof typeof ID, string>;
  for (const u of USERS) {
    const key = (Object.keys(ID) as (keyof typeof ID)[]).find((k) => ID[k] === u.id)!;
    tokens[key] = await auth.token({ userId: u.id, role: u.role, email: u.email });
  }

  async function publish(...events: EventEnvelope[]) {
    for (const e of events) await broker.bus().publish(e);
    await broker.drain();
  }

  /** Projects all seed users (created events at version 1). */
  async function seedUsers() {
    await publish(...USERS.map((u) => identityChanged(u, 'created', 1)));
  }

  const db = svc.runtime.db;
  const email = svc.emailProvider as MockEmailProvider;
  const close = async () => {
    await svc.app.close();
    await db.close();
  };
  return { ...svc, broker, auth, tokens, publish, seedUsers, db, email, close, storageDir, users: USERS };
}

export type TestService = Awaited<ReturnType<typeof startService>>;

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** Builds a multipart/form-data body. */
export function multipart(
  fields: Record<string, string>,
  files: { field?: string; filename: string; contentType: string; data: Buffer }[] = [],
): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----test${randomUUID()}`;
  const chunks: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`),
    );
  }
  for (const f of files) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${f.field ?? 'file'}"; filename="${f.filename}"\r\nContent-Type: ${f.contentType}\r\n\r\n`,
      ),
      f.data,
      Buffer.from('\r\n'),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

export const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
export const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 1),
]);
export const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)]);
