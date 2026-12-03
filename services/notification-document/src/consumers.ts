// Event consumers: user directory projections, event -> notification mapping, and policy PDF generation.
import { z } from 'zod';
import {
  consumeOnce,
  projectIdentityChanged,
  type EventBus,
  type EventEnvelope,
  type EventContext,
  type Logger,
  type Db,
  type Tx,
} from '@insurance/service-kit';
import { createNotifications, clientName } from './notify.js';
import { formatMoney, humanizeStatus } from './domain/templates.js';
import { buildPolicyPdf } from './domain/pdf.js';
import { insertDocument } from './documents.js';
import type { DocumentStorage } from './storage.js';

const SERVICE = 'notification-document';
const uuid = z.uuid();
const money = { currency: z.string() };

// Only the fields this service uses; unknown fields are ignored.
const schemas = {
  IdentityChanged: z.object({
    userId: uuid,
    role: z.enum(['client', 'agent', 'admin']),
    status: z.enum(['active', 'suspended', 'deactivated']),
    email: z.string(),
    displayName: z.string(),
    change: z.string(),
  }),
  CustomerUpdated: z.object({ clientId: uuid, email: z.string(), fullName: z.string() }),
  QuoteCreated: z.object({
    quoteId: uuid,
    clientId: uuid,
    productName: z.string(),
    totalPremiumMinor: z.number().int(),
    validUntil: z.string(),
    ...money,
  }),
  QuoteConverted: z.object({ quoteId: uuid, clientId: uuid, policyNumber: z.string() }),
  PolicySubmitted: z.object({
    clientId: uuid,
    policyNumber: z.string(),
    productName: z.string(),
    premiumMinor: z.number().int(),
    ...money,
  }),
  PolicyApproved: z.object({
    clientId: uuid,
    policyNumber: z.string(),
    productName: z.string(),
    premiumMinor: z.number().int(),
    ...money,
  }),
  PolicyActivated: z.object({
    policyId: uuid,
    policyNumber: z.string(),
    clientId: uuid,
    productName: z.string(),
    premiumMinor: z.number().int(),
    effectiveDate: z.string(),
    expiryDate: z.string(),
    renewalDate: z.string(),
    coverages: z.array(
      z.object({
        code: z.string(),
        name: z.string(),
        limitMinor: z.number().int(),
        deductibleMinor: z.number().int(),
        premiumMinor: z.number().int(),
      }),
    ),
    ...money,
  }),
  PolicyCancelled: z.object({ clientId: uuid, policyNumber: z.string(), cancellationReason: z.string() }),
  PolicyExpired: z.object({ clientId: uuid, policyNumber: z.string(), expiryDate: z.string() }),
  ClaimSubmitted: z.object({
    clientId: uuid,
    claimNumber: z.string(),
    policyNumber: z.string(),
    claimedAmountMinor: z.number().int(),
    incidentDate: z.string(),
    ...money,
  }),
  ClaimStatusChanged: z.object({
    clientId: uuid,
    claimNumber: z.string(),
    from: z.string(),
    to: z.string(),
    reason: z.string().optional(),
    approvedAmountMinor: z.number().int().optional(),
    ...money,
  }),
  ClaimAssessed: z.object({
    clientId: uuid,
    claimNumber: z.string(),
    status: z.enum(['completed', 'unavailable']),
    recommendation: z.enum(['approve', 'reject', 'needs_more_info']),
  }),
  ClaimPaid: z.object({ clientId: uuid, claimNumber: z.string(), amountMinor: z.number().int(), ...money }),
  InvoiceIssued: z.object({
    clientId: uuid,
    invoiceNumber: z.string(),
    amountMinor: z.number().int(),
    dueDate: z.string(),
    ...money,
  }),
  PaymentSucceeded: z.object({ clientId: uuid, kind: z.string(), amountMinor: z.number().int(), ...money }),
  PaymentFailed: z.object({
    clientId: uuid,
    kind: z.string(),
    amountMinor: z.number().int(),
    failureCode: z.string(),
    ...money,
  }),
  RefundCompleted: z.object({ clientId: uuid, amountMinor: z.number().int(), reason: z.string(), ...money }),
};

export const CONSUMED_EVENTS = Object.keys(schemas);

async function onIdentityChanged(tx: Tx, event: EventEnvelope) {
  const p = schemas.IdentityChanged.parse(event.payload);
  await projectIdentityChanged(tx, event);
  await tx.query(
    `INSERT INTO user_directory (user_id, email, display_name, role, status, source_version) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name, role = EXCLUDED.role,
       status = EXCLUDED.status, source_version = EXCLUDED.source_version, updated_at = now()
     WHERE user_directory.source_version < EXCLUDED.source_version`,
    [p.userId, p.email.toLowerCase(), p.displayName, p.role, p.status, event.aggregateVersion],
  );
  if (p.change === 'created') {
    await createNotifications(tx, {
      event,
      templateKey: 'account_welcome',
      clientId: p.userId,
      includeAgents: false,
      vars: { email: p.email },
      email: p.email,
    });
  } else if (p.change === 'status_changed') {
    await createNotifications(tx, {
      event,
      templateKey: 'account_status_changed',
      clientId: p.userId,
      includeAgents: false,
      vars: { status: humanizeStatus(p.status) },
      email: p.email,
    });
  }
}

async function onCustomerUpdated(tx: Tx, event: EventEnvelope) {
  const p = schemas.CustomerUpdated.parse(event.payload);
  await tx.query(
    `INSERT INTO customer_contacts (client_id, email, full_name, source_version) VALUES ($1, $2, $3, $4)
     ON CONFLICT (client_id) DO UPDATE SET email = EXCLUDED.email, full_name = EXCLUDED.full_name,
       source_version = EXCLUDED.source_version, updated_at = now()
     WHERE customer_contacts.source_version < EXCLUDED.source_version`,
    [p.clientId, p.email.toLowerCase(), p.fullName, event.aggregateVersion],
  );
}

/** Generates and stores the policy PDF once per policy, then notifies client and agents. */
async function onPolicyActivated(tx: Tx, event: EventEnvelope, storage: DocumentStorage, logger: Logger) {
  const p = schemas.PolicyActivated.parse(event.payload);
  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM documents WHERE kind = 'policy_document' AND related_id = $1`,
    [p.policyId],
  );
  let documentId = existing[0]?.id;
  if (!documentId) {
    const pdf = buildPolicyPdf({ ...p, clientName: (await clientName(tx, p.clientId)) || p.clientId });
    const storageKey = await storage.put(pdf, { contentType: 'application/pdf' });
    const ctx: EventContext = {
      producer: SERVICE,
      actor: { userId: 'system', role: 'system' },
      correlationId: event.correlationId,
      causationId: event.eventId,
    };
    const doc = await insertDocument(
      tx,
      {
        ownerClientId: p.clientId,
        kind: 'policy_document',
        relatedId: p.policyId,
        fileName: `policy-${p.policyNumber}.pdf`,
        contentType: 'application/pdf',
        data: pdf,
        storageKey,
        createdBy: 'system',
      },
      ctx,
    );
    if (!doc) {
      await storage.remove(storageKey);
      logger.info({ policyId: p.policyId }, 'policy document already exists');
    }
    documentId = doc?.id;
  }
  await createNotifications(tx, {
    event,
    templateKey: 'policy_activated',
    clientId: p.clientId,
    includeAgents: true,
    vars: {
      policyNumber: p.policyNumber,
      productName: p.productName,
      effectiveDate: p.effectiveDate,
      expiryDate: p.expiryDate,
      renewalDate: p.renewalDate,
      documentId,
    },
  });
}

/** Simple events: event type -> template, recipients and placeholder values. */
async function onSimpleEvent(tx: Tx, event: EventEnvelope) {
  const notify = (
    templateKey: string,
    clientId: string,
    includeAgents: boolean,
    vars: Record<string, string | undefined>,
    extra: { includeAdmins?: boolean; excludeClient?: boolean } = {},
  ) => createNotifications(tx, { event, templateKey, clientId, includeAgents, vars, ...extra });

  switch (event.eventType) {
    case 'QuoteCreated': {
      const p = schemas.QuoteCreated.parse(event.payload);
      return notify('quote_created', p.clientId, false, {
        quoteId: p.quoteId,
        productName: p.productName,
        premium: formatMoney(p.totalPremiumMinor, p.currency),
        validUntil: p.validUntil,
      });
    }
    case 'QuoteConverted': {
      const p = schemas.QuoteConverted.parse(event.payload);
      return notify('quote_converted', p.clientId, false, {
        quoteId: p.quoteId,
        policyNumber: p.policyNumber,
      });
    }
    case 'PolicySubmitted':
    case 'PolicyApproved': {
      const p = schemas.PolicySubmitted.parse(event.payload);
      const key = event.eventType === 'PolicySubmitted' ? 'policy_submitted' : 'policy_approved';
      return notify(key, p.clientId, true, {
        policyNumber: p.policyNumber,
        productName: p.productName,
        premium: formatMoney(p.premiumMinor, p.currency),
      });
    }
    case 'PolicyCancelled': {
      const p = schemas.PolicyCancelled.parse(event.payload);
      return notify('policy_cancelled', p.clientId, true, {
        policyNumber: p.policyNumber,
        reason: p.cancellationReason,
      });
    }
    case 'PolicyExpired': {
      const p = schemas.PolicyExpired.parse(event.payload);
      return notify('policy_expired', p.clientId, true, {
        policyNumber: p.policyNumber,
        expiryDate: p.expiryDate,
      });
    }
    case 'ClaimSubmitted': {
      const p = schemas.ClaimSubmitted.parse(event.payload);
      // Admins are told about every new claim (AC-CLM-14).
      return notify(
        'claim_submitted',
        p.clientId,
        true,
        {
          claimNumber: p.claimNumber,
          policyNumber: p.policyNumber,
          amount: formatMoney(p.claimedAmountMinor, p.currency),
          incidentDate: p.incidentDate,
        },
        { includeAdmins: true },
      );
    }
    case 'ClaimAssessed': {
      // Admins only: the client never sees the AI recommendation (AC-CLM-13, AC-CLM-14).
      const p = schemas.ClaimAssessed.parse(event.payload);
      const label =
        p.status === 'unavailable'
          ? 'AI unavailable, manual review needed'
          : {
              approve: 'recommends approval',
              reject: 'recommends rejection',
              needs_more_info: 'needs more information',
            }[p.recommendation];
      return notify(
        'claim_assessed',
        p.clientId,
        false,
        { claimNumber: p.claimNumber, recommendation: label },
        { includeAdmins: true, excludeClient: true },
      );
    }
    case 'ClaimStatusChanged': {
      const p = schemas.ClaimStatusChanged.parse(event.payload);
      return notify('claim_status_changed', p.clientId, true, {
        claimNumber: p.claimNumber,
        from: humanizeStatus(p.from),
        to: humanizeStatus(p.to),
        reason: p.reason,
        amount:
          p.approvedAmountMinor === undefined ? undefined : formatMoney(p.approvedAmountMinor, p.currency),
      });
    }
    case 'ClaimPaid': {
      const p = schemas.ClaimPaid.parse(event.payload);
      return notify('claim_paid', p.clientId, true, {
        claimNumber: p.claimNumber,
        amount: formatMoney(p.amountMinor, p.currency),
      });
    }
    case 'InvoiceIssued': {
      const p = schemas.InvoiceIssued.parse(event.payload);
      return notify('invoice_issued', p.clientId, false, {
        invoiceNumber: p.invoiceNumber,
        amount: formatMoney(p.amountMinor, p.currency),
        dueDate: p.dueDate,
      });
    }
    case 'PaymentSucceeded': {
      const p = schemas.PaymentSucceeded.parse(event.payload);
      return notify('payment_succeeded', p.clientId, false, {
        amount: formatMoney(p.amountMinor, p.currency),
        kind: p.kind,
      });
    }
    case 'PaymentFailed': {
      const p = schemas.PaymentFailed.parse(event.payload);
      return notify('payment_failed', p.clientId, false, {
        amount: formatMoney(p.amountMinor, p.currency),
        kind: p.kind,
        failureCode: p.failureCode,
      });
    }
    case 'RefundCompleted': {
      const p = schemas.RefundCompleted.parse(event.payload);
      return notify('refund_completed', p.clientId, false, {
        amount: formatMoney(p.amountMinor, p.currency),
        reason: p.reason,
      });
    }
  }
}

export async function subscribeConsumers(db: Db, logger: Logger, bus: EventBus, storage: DocumentStorage) {
  await bus.subscribe({
    queue: `${SERVICE}.events`,
    eventTypes: CONSUMED_EVENTS,
    handler: async (event) => {
      await consumeOnce(db, SERVICE, event, async (tx) => {
        if (event.eventType === 'IdentityChanged') await onIdentityChanged(tx, event);
        else if (event.eventType === 'CustomerUpdated') await onCustomerUpdated(tx, event);
        else if (event.eventType === 'PolicyActivated') await onPolicyActivated(tx, event, storage, logger);
        else await onSimpleEvent(tx, event);
      });
    },
  });
}
