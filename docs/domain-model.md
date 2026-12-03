# Domain Model & Shared Vocabulary

Vocabulary version: **1.0.0**. Changing a term, state or invariant below requires a PR that updates this file,
[event-catalog.md](event-catalog.md) and the affected contracts together (see `contracts/README.md`).

## Shared vocabulary

| Term | Definition | System of record |
|------|-----------|------------------|
| **User** | An authenticated identity with exactly one role and a status. | identity-access |
| **Client** | User with role `client`; a policyholder. `clientId` == the client's `userId`. | identity-access (identity), customer-product (profile) |
| **Agent** | User with role `agent`; acts on behalf of *assigned* clients only. | identity-access |
| **Admin** | User with role `admin`; manages configuration, decisions, accounts. Every admin mutation is audited. | identity-access |
| **Assignment** | (agentId, clientId) pair granting the agent access to that client's data. | identity-access; projected everywhere |
| **Product** | An insurable offering (line: `auto`, `home`, `travel`, `life`, `health`) with coverage options, rating inputs and pricing rules. | customer-product |
| **Coverage option** | A selectable component of a product with limit, deductible and premium. | customer-product |
| **Quote** | A priced, time-limited offer for a client for one product + selected coverages + rating inputs. | quote-policy |
| **Policy** | A contract created from a converted quote; moves through the policy lifecycle. | quote-policy |
| **Claim** | A client's request for indemnity under an active policy. | claims |
| **Invoice** | An amount due for a policy premium. | payments-billing |
| **Payment** | A money movement: `premium` collection or `claim_payout`. Always idempotent. | payments-billing |
| **Refund** | Reversal (full/partial) of a succeeded premium payment. | payments-billing |
| **Notification** | A message to a user on a channel (`email`, `in_app`) produced from a domain event. | notification-document |
| **Document** | A stored file with metadata, owned by a client (policy document, claim evidence, claim document). | notification-document |

Money: `{ amountMinor: integer, currency: "USD" }` (ISO-4217, minor units). Dates: `YYYY-MM-DD`; timestamps: RFC 3339 UTC.
IDs: UUID v4. Human-readable numbers: `POL-YYYY-NNNNNN`, `CLM-YYYY-NNNNNN`, `INV-YYYY-NNNNNN`.

## Roles & permissions (RBAC + ownership)

Ownership rule (`AccessPolicy` in `libs/service-kit`):

- `client` → only resources whose `clientId` equals own `userId`.
- `agent` → only resources whose `clientId` has an **active assignment** to the agent.
- `admin` → all resources.
- Cross-account reads return **404 NOT_FOUND** (no existence disclosure); role-forbidden operations return **403 FORBIDDEN**.
- Users with status `suspended`/`deactivated` are rejected (403) by every service via the projected `account_status`, even with an unexpired token; identity-access also refuses new tokens/refresh.

| Capability | client | agent | admin |
|---|---|---|---|
| Register (self, as client) | ✔ (public) | – | – |
| Read/update own profile | ✔ | assigned clients | ✔ |
| Browse active products | ✔ | ✔ | ✔ (incl. draft/retired) |
| Create/update/publish/retire products, coverages, pricing rules | – | – | ✔ |
| Create/update quotes | self | assigned clients | ✔ |
| Convert quote → policy (draft) | self | assigned clients | ✔ |
| Submit policy for underwriting | self | assigned clients | ✔ |
| Approve/reject policy | – | – | ✔ |
| Cancel policy | self | assigned clients | ✔ |
| View/edit underwriting rules | – | – | ✔ |
| Submit/update claim, add evidence | self | assigned clients | ✔ |
| Add claim note (status update) | – | assigned clients | ✔ |
| Assign assessor / decide claim | – | – | ✔ |
| Pay invoice | self | – (agents never move client money) | – |
| View invoices/payments | self | assigned clients | ✔ |
| Refund | – | – | ✔ |
| Notifications & preferences | own | own | own + templates/settings |
| Upload/read documents | own client | assigned clients | ✔ |
| Manage users, roles, status, assignments | – | – | ✔ (cannot change own role/status) |
| Read audit logs / security events | – | – | ✔ |

## 1. identity-access

**User** `{ id, email (unique, lower-cased), passwordHash (scrypt), role, status, displayName, failedLoginCount, lockedUntil, version, createdAt, updatedAt }`

User status machine:

```text
active ⇄ suspended → deactivated      (deactivated is terminal)
active → deactivated
```

Invariants: an admin cannot change their own role or status; the last active admin cannot be suspended/deactivated/demoted;
agents' assignments may only reference users with role `client`; changing a user's role away from `agent` clears their assignments;
5 consecutive failed logins lock the account for 15 minutes (`SECURITY_LOCKOUT` audit).
Passwords: ≥ 12 chars, at least 3 of 4 classes (lower/upper/digit/symbol), not equal to email.

**OIDC**: authorization code + PKCE (S256 only), one registered confidential client (the gateway BFF). Access token: JWT RS256,
5 min TTL, claims `sub, role, email, token_use="access", aud="insurance-api"`. Refresh token: opaque, 8 h absolute lifetime,
rotated on every use; reuse of a rotated token revokes the whole token family (theft detection). Authorization codes: single use, 60 s.

Every change to a user (create, profile, role, status, assignments) increments `version` and emits `IdentityChanged` with
the user's current state and, for agents, the **full** current `assignedClientIds` list (state transfer, not delta).

## 2. customer-product

**CustomerProfile** `{ clientId, email, fullName, phone?, dateOfBirth? (encrypted), nationalId? (encrypted, write-only, shown masked), address? {line1, line2?, city, region, postalCode, country}, profileComplete, version }`
Created automatically (empty, `profileComplete=false`) when `IdentityChanged{change=created, role=client}` arrives.
`profileComplete = fullName && dateOfBirth && address` present. Emits `CustomerUpdated` (no sensitive fields).

**Product** `{ id, code (unique, ^[A-Z0-9-]{3,32}$), name, description, line, status, currency, basePremiumMinor, minPremiumMinor, termMonths (12), ratingInputs[], pricingRules[], coverages[], pricingVersion, version }`

Product status: `draft → active → retired` (retired terminal; only `active` products can be quoted).
Every change to pricing, rating inputs or coverages increments `pricingVersion`. Every change emits `ProductUpdated` with the **full snapshot**.

**RatingInput** `{ name (camelCase), label, type: "integer"|"enum", required, min?, max?, values?[] }`

**PricingRule** (all factors are integers in basis points, 10000 = ×1.0):
- `{ type: "band", input, bands: [{ min, max, factorBp }] }` — integer input in [min, max] inclusive; no match ⇒ validation error.
- `{ type: "lookup", input, values: { "<enum>": factorBp }, defaultFactorBp? }`

**CoverageOption** `{ code, name, description, limitMinor, deductibleMinor, premiumMinor, required }`

### Premium engine (quote-policy, `engineVersion = "1"`)

```text
base      = product.basePremiumMinor
for each pricing rule in product order:
    base = roundHalfUp(base * factorBp / 10000)          # integer after every step
base      = max(base, product.minPremiumMinor)
coverages = Σ premiumMinor of selected coverages (required ones always included)
total     = base + coverages
```

The quote stores `{ engineVersion, productId, pricingVersion, productSnapshotHash (sha256 of canonical JSON), inputs, coverageCodes, breakdown[], totalPremiumMinor }`.
`GET /v1/quotes/{id}/calculation` re-runs the engine on the stored snapshot and returns `{ reproducible: true|false }`. A quote is
therefore repeatable (same inputs + snapshot ⇒ same premium) and auditable (stored breakdown).

## 3. quote-policy

**Quote** `{ id, clientId, productId, productCode, productName, pricingVersion, inputs, coverageCodes, breakdown, totalPremiumMinor, currency, status, validUntil (created + 30 days), createdBy, policyId?, version }`

```text
quoted → converted      (POST /v1/quotes/{id}/convert; creates a policy in draft)
quoted → expired        (validUntil passed; also enforced on read/convert)
quoted → quoted         (PATCH: inputs/coverages change → recalculated, version+1)
```

Invariants: product must be `active` in the local projection; inputs must satisfy the product's rating inputs; only `quoted` and non-expired
quotes can be updated or converted; a quote converts at most once.

**Policy** `{ id, policyNumber, clientId, quoteId, productId, productName, coverages[] (snapshot), premiumMinor, currency, status, effectiveDate?, expiryDate?, renewalDate?, underwritingFlags[], decisionReason?, cancellationReason?, submittedAt?, approvedAt?, activatedAt?, cancelledAt?, version }`

```text
draft ──submit──▶ under_review ──approve(admin)──▶ approved ──PaymentSucceeded(premium)──▶ active ──(expiryDate passed)──▶ expired
  │                    │ reject(admin)                │                                       │
  └──cancel──▶ cancelled ◀─────────────────────────────┴──────────── cancel ─────────────────────┘
```

| From | To | Who / trigger | Event |
|------|----|---------------|-------|
| (none) | draft | quote converted | `QuoteConverted` |
| draft | under_review | client(self)/agent(assigned)/admin | `PolicySubmitted` |
| under_review | approved | admin | `PolicyApproved` |
| under_review | cancelled | admin rejects (`cancellationReason=UNDERWRITING_REJECTED`) | `PolicyCancelled` |
| approved | active | `PaymentSucceeded{kind=premium}` for the policy | `PolicyActivated` |
| draft, under_review, approved, active | cancelled | client/agent/admin | `PolicyCancelled` |
| active | expired | scheduler when `expiryDate < today` | `PolicyExpired` |

Activation sets `effectiveDate = activation date`, `expiryDate = effectiveDate + termMonths - 1 day`, `renewalDate = expiryDate - 30 days`.
Any other transition → `409 INVALID_STATE_TRANSITION`. `PaymentSucceeded` for a policy that is not `approved` is ignored and logged
(payments-billing compensates via refund when it sees `PolicyCancelled{wasActive=false}` for a paid invoice).

**UnderwritingRule** `{ id, code, description, type: "max_total_premium"|"max_coverage_limit"|"input_range", params, action: "flag" }`
Evaluated on submit; results stored as `underwritingFlags[]` that admins see when deciding. Rules never auto-approve.

## 4. claims

**Claim** `{ id, claimNumber, clientId, policyId, policyNumber, coverageCode, incidentDate, description, claimedAmountMinor, currency, status, assessorId?, approvedAmountMinor?, decisionReason?, evidence[], notes[], version }`

```text
submitted ──assign assessor(admin)──▶ under_review ──approve(admin)──▶ approved ──PaymentSucceeded(claim_payout)──▶ paid
                                          └──────reject(admin)──────▶ rejected
```

| From | To | Who / trigger | Event |
|---|---|---|---|
| (none) | submitted | client(self)/agent(assigned)/admin | `ClaimSubmitted` |
| submitted | under_review | admin assigns assessor (an admin user) | `ClaimStatusChanged` |
| under_review | approved | admin, `approvedAmountMinor` ≤ claimed and ≤ coverage limit | `ClaimStatusChanged` |
| under_review | rejected | admin with reason | `ClaimStatusChanged` |
| approved | paid | `PaymentSucceeded{kind=claim_payout}` | `ClaimStatusChanged` + `ClaimPaid` |

Invariants: policy must be `active` (local projection) and belong to the claim's client; `incidentDate` within
[effectiveDate, min(expiryDate, today)]; `coverageCode` must be one of the policy coverages; `claimedAmountMinor` > 0 and ≤ that coverage's limit;
`rejected` and `paid` are terminal; description/evidence editable only while `submitted`; evidence references a document ID (metadata only;
files live in notification-document).

### Guided intake and AI assessment (AC-CLM-09..16)

**ClaimIntake** `{ id, clientId, createdBy, status: open|submitted|abandoned, policyId?, coverageCode?, incidentDate?, description?, claimedAmountMinor?, personalInfoConfirmedAt?, policyReviewedAt?, priorClaimsAnswer?: none|related|unrelated, priorClaimsNote?, followUps[{question, answer?}], documents[], claimId?, version }`
A draft that becomes an ordinary `submitted` claim on submit, in one transaction (claim, evidence, history, audit, `ClaimSubmitted`, queued assessment). The claim state machine above is unchanged. Steps: policy → personal_info → policy_review → incident → documents → history; the required documents depend on the policy's product line (`PolicyActivated.productLine`, else guessed from the product name) and coverage (theft variants).

**ClaimAssessment** (one per claim, advisory, admins only) `{ claimId, status: queued|running|completed|unavailable|failed, recommendation: approve|reject|needs_more_info, confidence, suggestedAmountMinor?, summary, reasons[], concerns[], checks[{key, label, result: pass|warn|fail, detail, clientVisible}], documents[], history, model, adminDecision?, followedAi?, decidedBy?, decidedAt? }`
`unavailable` = rules-only result (AI not configured, failing, or unusable output). The admin decision fills `adminDecision`/`followedAi`; nothing in the assessment ever changes the claim.

Document facts come from notification-document (`ClaimDocumentAnalyzed`): `status: analyzed|unreadable|not_analyzed|failed`, `documentType`, `facts {personName, documentDate, serviceFrom, serviceTo, issuer, totalAmountMinor, currency, summary}`, `issues[]`.

## 5. payments-billing

**Invoice** `{ id, invoiceNumber, clientId, policyId, amountMinor, currency, dueDate, status: open|paid|void, version }`
Created on `PolicyApproved` (one invoice per policy approval; idempotent on policyId). `open → paid` (payment succeeded) · `open → void` (policy cancelled).

**Payment** `{ id, kind: premium|claim_payout, clientId, invoiceId?, policyId?, claimId?, amountMinor, currency, status: pending|succeeded|failed|refunded|partially_refunded, providerRef, failureCode?, idempotencyKey, createdBy }`
Premium payment: `POST /v1/payments` with **required** `Idempotency-Key`; body `{ invoiceId, paymentMethodToken }` (tokens only, never PAN/CVC).
The amount always comes from the invoice, never from the client. Same key + same body ⇒ same response, no second charge; same key + different body ⇒ 422.
The provider is also called with the idempotency key. Only an invoice in `open` can be paid; a second successful payment for one invoice is impossible (unique partial index).
Claim payout: created on `ClaimStatusChanged{to=approved}` with idempotency key `claim-payout-<claimId>`.

**Refund** `{ id, paymentId, amountMinor, reason, status: succeeded|failed, createdBy }` — admin only; Σ refunds ≤ payment amount; compensation refund (system actor) on `PolicyCancelled{wasActive=false}` for a paid invoice.

Mock provider (local/test): `tok_visa_success` ⇒ succeeded, `tok_card_declined` ⇒ failed `card_declined`, `tok_insufficient_funds` ⇒ failed `insufficient_funds`, any other ⇒ 400.

## 6. notification-document

**Notification** `{ id, userId, channel: email|in_app, category, templateKey, subject, body, status: pending|sent|failed, readAt?, sourceEventId, createdAt }` — unique (sourceEventId, userId, channel).
**Preference** `{ userId, category, email: bool, inApp: bool }`; categories: `account`, `quote`, `policy`, `claim`, `payment`. Defaults: all on. `account` security mails cannot be disabled.
**Template** `{ key, channel, subject, body }` with `{{placeholder}}` substitution (HTML-escaped). Admin-editable.
**NotificationSettings** (admin, operational): `{ emailEnabled, inAppEnabled, senderAddress, quietHoursUtc?: {start, end} }`.
**Document** `{ id, ownerClientId, kind: policy_document|claim_evidence|claim_document|other, relatedId?, fileName, contentType, sizeBytes, sha256, storageKey, createdBy, createdAt }`
Upload rules: ≤ 10 MiB; content types `application/pdf`, `image/png`, `image/jpeg`; magic bytes must match declared type; filename sanitised;
stored under a random key (never the user filename). Policy documents are generated as PDF on `PolicyActivated`.
Every stored document emits `DocumentUploaded` (metadata only); claims projects it to verify evidence ownership (evidence must be a
`claim_evidence` document whose `ownerClientId` equals the claim's client). Every `claim_evidence` document is also read by the AI in the
background (`doc_analysis_jobs`), which emits `ClaimDocumentAnalyzed` exactly once per document.

## Seed data (local/test only — deterministic IDs)

| Key | ID | Email | Role | Notes |
|-----|----|-------|------|-------|
| admin | `00000000-0000-4000-8000-000000000001` | admin@insure.local | admin | |
| alice | `00000000-0000-4000-8000-000000000011` | alice.agent@insure.local | agent | assigned: carol, dave |
| bob | `00000000-0000-4000-8000-000000000012` | bob.agent@insure.local | agent | assigned: erin |
| carol | `00000000-0000-4000-8000-000000000101` | carol.client@insure.local | client | profile complete |
| dave | `00000000-0000-4000-8000-000000000102` | dave.client@insure.local | client | |
| erin | `00000000-0000-4000-8000-000000000103` | erin.client@insure.local | client | **cross-account target**: alice and carol must never see erin's data |
| sam | `00000000-0000-4000-8000-000000000104` | sam.suspended@insure.local | client | status `suspended` |

Seed password comes from env `SEED_PASSWORD` (see `.env.example`); never hard-coded.

| Product | ID | Code | Line |
|---|---|---|---|
| Standard Auto | `10000000-0000-4000-8000-000000000001` | `AUTO-STD` | auto (inputs: `driverAge` band, `vehicleValueBand` enum, `region` enum) |
| Home Plus | `10000000-0000-4000-8000-000000000002` | `HOME-PLUS` | home (inputs: `buildingAge` band, `region` enum) |
| Travel Basic | `10000000-0000-4000-8000-000000000003` | `TRAVEL-BASIC` | travel (inputs: `travellerAge` band, `tripDays` band) |
