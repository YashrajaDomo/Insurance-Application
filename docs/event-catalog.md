# Event Catalog

Schemas: `contracts/events/envelope.schema.json` + `contracts/events/<EventType>.v<schemaVersion>.schema.json` (JSON Schema 2020-12).
Producers validate in contract tests (`eventContractErrors()` from `@insurance/service-kit/testing`); consumers' tests feed schema-valid
fixtures, so drift on either side fails CI.

## Envelope

| Field | Meaning |
|---|---|
| `eventId` | UUID; consumers deduplicate on it (`processed_events`). |
| `eventType` | PascalCase name below; the RabbitMQ routing key. |
| `schemaVersion` | Payload schema version (integer). |
| `aggregateType` / `aggregateId` | Entity the event is about. |
| `aggregateVersion` | Per-aggregate monotonically increasing version; consumers ignore events with a version ≤ the stored one (out-of-order safety). |
| `occurredAt` | RFC 3339 UTC. |
| `producer` | Service name. |
| `actor` | `{ id, role }` of the user (or `system`) that caused the change. |
| `correlationId` | From the originating HTTP request; carried through the whole saga. |
| `causationId` | `eventId` of the event that caused this one (saga steps). |
| `payload` | Event-specific body (state transfer: enough data that consumers need no callback). |

## Events

| Event | Producer | Aggregate | Consumers | Purpose |
|---|---|---|---|---|
| `IdentityChanged` | identity-access | user | customer-product, quote-policy, claims, payments-billing, notification-document, ai-agents | Access projection (status, assignments), profile stub creation, user directory |
| `CustomerUpdated` | customer-product | customer | quote-policy, claims, notification-document, ai-agents | Display names, profile completeness (claims: name match in the AI assessment; KYC compares the ID document's date of birth with `dateOfBirthFingerprint`, a keyed HMAC, never the date itself) |
| `ProductUpdated` | customer-product | product | quote-policy, ai-agents | Product/pricing snapshot for quoting |
| `QuoteCreated` | quote-policy | quote | notification-document | Notify client |
| `QuoteConverted` | quote-policy | quote | notification-document | Notify that a draft policy exists |
| `PolicySubmitted` | quote-policy | policy | notification-document, ai-agents | Notify; admin review queue; ai-agents: Policy Approval review (AC-AGT-01) |
| `PolicyApproved` | quote-policy | policy | payments-billing, notification-document, ai-agents | Issue first-premium invoice |
| `PolicyActivated` | quote-policy | policy | claims, notification-document, ai-agents | Claim eligibility; generate policy document |
| `PolicyCancelled` | quote-policy | policy | claims, payments-billing, notification-document, ai-agents | Void invoices / compensation refund; block claims |
| `PolicyExpired` | quote-policy | policy | claims, notification-document, ai-agents | Block new claims |
| `ClaimSubmitted` | claims | claim | notification-document, ai-agents | Notify client, agents and admins (AC-CLM-14); ai-agents: Fraud Check (AC-AGT-05). Optional `intakeId` links the guided-intake evidence |
| `ClaimStatusChanged` | claims | claim | payments-billing, notification-document, ai-agents | Payout on `to=approved` |
| `ClaimPaid` | claims | claim | notification-document, ai-agents | Notify |
| `InvoiceIssued` | payments-billing | invoice | notification-document, ai-agents | Ask client to pay |
| `PaymentSucceeded` | payments-billing | payment | quote-policy, claims, notification-document, ai-agents | Activate policy / mark claim paid |
| `PaymentFailed` | payments-billing | payment | notification-document, ai-agents | Notify |
| `RefundCompleted` | payments-billing | refund | notification-document | Notify |
| `DocumentUploaded` | notification-document | document | claims, ai-agents | Evidence ownership projection (AC-CLM-05) |
| `ClaimDocumentAnalyzed` | notification-document | document | claims, ai-agents | AI-read facts of a claim document for the claim assessment (AC-CLM-11) |
| `ClaimAssessed` | claims | claim | notification-document | Notify admins that an AI recommendation is ready; advisory only (AC-CLM-12, AC-CLM-14) |
| `NotificationSent` | notification-document | notification | – (ops metrics) | Delivery tracking |
| `NotificationFailed` | notification-document | notification | – (alerting) | Delivery failure tracking |

`PolicyCancelled`, `PolicyExpired`, `InvoiceIssued`, `DocumentUploaded` are additions to the original specification (ADR-010).

`ai-agents` consumes the events above only to keep its own read models for the three LangGraph agents (docs/requirements.md AC-AGT-*); it publishes no events.

## Sagas

**Purchase:** `QuoteConverted` → (submit) `PolicySubmitted` → (admin) `PolicyApproved` → payments issues invoice `InvoiceIssued` →
client pays → `PaymentSucceeded{kind=premium, policyId}` → quote-policy `PolicyActivated` → notification-document generates the policy document.
*Compensation:* if the policy is cancelled before activation but the invoice was paid, payments-billing refunds automatically
(`RefundCompleted{compensation=true}`). If `PaymentSucceeded` reaches quote-policy for a non-`approved` policy, it is ignored (logged);
the policy cancellation event drives the refund.

**Claim payout:** `ClaimStatusChanged{to=approved}` → payments-billing pays out (idempotency key `claim-payout-<claimId>`) →
`PaymentSucceeded{kind=claim_payout, claimId}` → claims moves to `paid` → `ClaimStatusChanged{to=paid}` + `ClaimPaid`.
A failed payout emits `PaymentFailed{kind=claim_payout}`; the claim stays `approved` and admins retry from the payments DLQ/runbook.

## Delivery guarantees & retry behaviour

- Producers: transactional outbox (`outbox` table, same transaction as state change), relay publishes with publisher confirms; at-least-once.
- Consumers: `consumeOnce(db, consumer, event, fn)` records `(consumer, eventId)` in the same transaction as side effects ⇒ exactly-once effects.
- Ordering: not guaranteed. Projections compare `aggregateVersion`; state-machine consumers check the current state and treat impossible transitions as no-ops (logged).
- Retries: per-queue TTL retry queues with exponential backoff 1 s, 4 s, 16 s, 64 s, 256 s (max 5 min), 6 attempts total.
- Dead letter: `<service>.dlq` (quorum queue). Alert when depth > 0 for 5 min. Replay with `node scripts/dlq-replay.mjs <service>` after fixing the cause (runbook).
- Unparseable messages go to the DLQ immediately.

## Versioning rules

- Additive optional payload fields: same `schemaVersion`; consumers ignore unknown fields.
- Removing/renaming/retyping a field or changing semantics: new `schemaVersion`; producer publishes both versions until all consumers migrate.
