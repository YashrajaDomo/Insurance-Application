# Requirements

Status: **approved v1** (Requirements Agent output). Every test name includes the acceptance-criterion ID it validates, e.g.
`it('[AC-CLM-02] rejects paid -> under_review', …)`. `npm run trace` lists AC IDs without a test (CI fails on gaps for `MUST` items).

## Personas & user stories

| Story | As a… | I want to… | ACs |
|---|---|---|---|
| US-C1 | client | register and sign in securely | AC-IAM-01..06 |
| US-C2 | client | complete and manage my profile | AC-CUS-01..03 |
| US-C3 | client | browse products | AC-PRD-01, AC-PRD-02 |
| US-C4 | client | request and compare quotes | AC-QTE-01..06 |
| US-C5 | client | purchase a policy | AC-POL-01..07, AC-PAY-01..05 |
| US-C6 | client | view policy status, documents, coverage, renewal dates | AC-POL-08, AC-DOC-01..04 |
| US-C7 | client | submit, track, update and view claims | AC-CLM-01..08 |
| US-C10 | client | be guided by an AI agent through my claim: confirm my details, review my policy, provide the right documents and my claim history | AC-CLM-09..11, AC-CLM-16 |
| US-C8 | client | pay and see payment history | AC-PAY-01..06 |
| US-C9 | client | receive notifications and manage preferences | AC-NTF-01..05 |
| US-A1 | agent | sign in with agent permissions | AC-IAM-02, AC-AUTHZ-01 |
| US-A2 | agent | view and manage assigned clients | AC-CUS-04, AC-AUTHZ-02 |
| US-A3 | agent | create/update quotes for clients | AC-QTE-02, AC-QTE-04 |
| US-A4 | agent | submit policies for underwriting | AC-POL-02 |
| US-A5 | agent | assist with claims and post status updates | AC-CLM-01, AC-CLM-07 |
| US-A6 | agent | see policy and claim dashboards for assigned clients | AC-AUTHZ-02, AC-LST-01 |
| US-A7 | agent | never see data outside my assignments | AC-AUTHZ-01..05 |
| US-D1 | admin | manage users, agents, roles, status, assignments | AC-IAM-07..11 |
| US-D2 | admin | configure products and coverages | AC-PRD-03..06 |
| US-D3 | admin | review underwriting rules | AC-UW-01, AC-UW-02 |
| US-D4 | admin | approve or reject policy applications | AC-POL-03, AC-POL-04 |
| US-D5 | admin | view claims, payments, policies, audit logs | AC-AUD-01..03, AC-LST-01 |
| US-D6 | admin | see an AI recommendation with reasons for every claim, stay informed from intake to decision, and always make the final decision myself | AC-CLM-12..15 |
| US-D8 | admin | rely on AI suggestions that are grounded in evidence, unbiased and safe from manipulation, verify claimants' identity, and see who accessed sensitive records | AC-SAF-01..07 |
| US-D6 | admin | configure notifications and operational settings | AC-NTF-06, AC-NTF-07 |
| US-D7 | admin | suspend/deactivate accounts and investigate security events | AC-IAM-09, AC-IAM-12, AC-AUD-03 |

## Acceptance criteria

### Identity & access (identity-access, gateway)
- **AC-IAM-01** A visitor can register as a client with a policy-compliant password; duplicate email ⇒ 409; weak password ⇒ 400.
- **AC-IAM-02** Sign-in uses OIDC authorization code + PKCE (S256); the browser never receives access/refresh tokens (BFF session cookie `HttpOnly`, `Secure` in prod, `SameSite=Lax`).
- **AC-IAM-03** Access tokens expire in ≤ 5 minutes; refresh tokens rotate on every use; reusing a rotated refresh token revokes the token family.
- **AC-IAM-04** 5 consecutive failed logins lock the account for 15 minutes and create a `SECURITY_LOCKOUT` audit record.
- **AC-IAM-05** Suspended/deactivated users cannot obtain tokens and are rejected by every service (even with an unexpired token) once the `IdentityChanged` event is projected.
- **AC-IAM-06** Logout revokes the refresh token and destroys the gateway session.
- **AC-IAM-07** Admin can list/filter/sort/paginate users by role and status.
- **AC-IAM-08** Admin can create agent and admin accounts and change roles; changing role away from `agent` clears assignments.
- **AC-IAM-09** Admin can suspend, reactivate, deactivate accounts (deactivated is terminal); admin cannot change own role/status; the last active admin cannot be removed.
- **AC-IAM-10** Admin can set an agent's assigned clients; only `client` users can be assigned.
- **AC-IAM-11** Every identity change emits `IdentityChanged` (full state, incl. `assignedClientIds` for agents).
- **AC-IAM-12** Admin can list security events (failed logins, lockouts, denials) from the audit log.

### Authorization (all services)
- **AC-AUTHZ-01** Every endpoint except registration, OIDC and health requires a valid access token (401 otherwise).
- **AC-AUTHZ-02** Agents can list and read only assigned clients' customers, quotes, policies, claims, invoices, payments and documents.
- **AC-AUTHZ-03** Cross-account reads return 404; role-forbidden operations return 403; denials on mutations are audited.
- **AC-AUTHZ-04** Clients cannot access other clients' resources by ID (IDOR) on any service.
- **AC-AUTHZ-05** Assignment removal revokes the agent's access in every service after event projection.

### Customers & products (customer-product)
- **AC-CUS-01** A profile stub is created for every new client from `IdentityChanged`.
- **AC-CUS-02** Clients/agents/admins can update allowed profile fields; sensitive fields (date of birth, national ID) are encrypted at rest and national ID is returned masked.
- **AC-CUS-03** Profile changes emit `CustomerUpdated` without sensitive fields.
- **AC-CUS-04** Agents list their assigned clients with profile completeness.
- **AC-PRD-01** Clients and agents see only `active` products; admins see all.
- **AC-PRD-02** Product detail shows coverages, limits, deductibles and rating inputs.
- **AC-PRD-03** Admin creates products in `draft`, edits them, publishes to `active`, retires them (terminal).
- **AC-PRD-04** Pricing/coverage/rating-input changes increment `pricingVersion`.
- **AC-PRD-05** Every product change emits `ProductUpdated` with a full snapshot.
- **AC-PRD-06** Invalid pricing rules (overlapping bands, unknown inputs, negative factors) are rejected with 400.

### Quotes (quote-policy)
- **AC-QTE-01** Quotes can be created only for `active` products with valid rating inputs.
- **AC-QTE-02** Clients quote for themselves; agents only for assigned clients; admins for anyone.
- **AC-QTE-03** Premium calculation is deterministic and matches the documented engine; the stored breakdown can be re-verified (`reproducible: true`).
- **AC-QTE-04** Quotes in `quoted` status can be updated (recalculated) until `validUntil`; expired/converted quotes cannot.
- **AC-QTE-05** Up to 4 quotes can be compared side by side (only accessible quotes).
- **AC-QTE-06** Creating a quote emits `QuoteCreated`.

### Policies (quote-policy)
- **AC-POL-01** Converting a quote creates exactly one draft policy (second convert ⇒ 409) and emits `QuoteConverted`.
- **AC-POL-02** Client/agent/admin can submit a draft policy; underwriting rules produce flags; emits `PolicySubmitted`.
- **AC-POL-03** Only admins approve (`PolicyApproved`) or reject (→ `cancelled`, reason `UNDERWRITING_REJECTED`, `PolicyCancelled`).
- **AC-POL-04** Invalid transitions return 409 `INVALID_STATE_TRANSITION`.
- **AC-POL-05** `PaymentSucceeded{kind=premium}` activates an approved policy, sets effective/expiry/renewal dates, emits `PolicyActivated`; duplicates are no-ops.
- **AC-POL-06** Policies past `expiryDate` move to `expired` and emit `PolicyExpired`.
- **AC-POL-07** Cancellation is allowed from draft/under_review/approved/active and emits `PolicyCancelled` with `wasActive`.
- **AC-POL-08** Policy detail shows status, coverages, premium, effective/expiry/renewal dates.
- **AC-UW-01** Admin can list and update underwriting rules; changes are audited.
- **AC-UW-02** Underwriting flags are visible to admins on submitted policies.

### Claims (claims)
- **AC-CLM-01** Claims can be submitted only against `active` policies of the client, for a policy coverage, with incident date within the policy period and amount ≤ coverage limit.
- **AC-CLM-02** Claim transitions follow the documented state machine; others ⇒ 409.
- **AC-CLM-03** Only admins assign assessors and decide; approved amount ≤ claimed amount and coverage limit.
- **AC-CLM-04** Claim description/evidence are editable only while `submitted`.
- **AC-CLM-05** Evidence metadata references an accessible document of the same client.
- **AC-CLM-06** Approved claims are paid out via payments; `PaymentSucceeded{claim_payout}` moves the claim to `paid` and emits `ClaimPaid`.
- **AC-CLM-07** Agents/admins can post status notes visible to the client.
- **AC-CLM-08** Claim history (transitions with actor and timestamp) is viewable.

#### AI claim intake and assessment (claims, notification-document, frontend)
- **AC-CLM-09** A client (or an agent for an assigned client) can start a claim intake. The draft is saved server-side and resumable. It records: the policy and coverage, confirmation of the personal details, review of the policy, the incident (date, description, amount), the supporting documents, and an answer about previous claims. Submitting requires every step plus a truthfulness declaration. Submission applies the AC-CLM-01 rules, creates exactly one claim (idempotent), and attaches the intake documents as evidence.
- **AC-CLM-10** The required documents are tailored to the policy's product line (health, life, auto/motor, home, travel). The readiness check tells the client which documents are missing or unreadable and asks AI follow-up questions. It never reveals an approve or reject opinion.
- **AC-CLM-11** Every claim evidence document is read by the AI (PDF text, or images through vision) into structured facts: document type, name, dates, issuer, total, and a short summary. Scanned PDFs without text are reported as unreadable, and a missing AI configuration as not analysed. Document text is treated as data, never as instructions. The result is published as `ClaimDocumentAnalyzed`.
- **AC-CLM-12** After submission an AI assessment combines deterministic rule checks, the client's claim history and the document facts into a recommendation (approve, reject or needs_more_info) with confidence, reasons, concerns and a suggested amount. When the AI is unavailable or returns invalid output, a rules-only result marked for manual review is stored. Admins can re-run the assessment. Completion is published as `ClaimAssessed`.
- **AC-CLM-13** Assessments are visible to admins only (anyone else gets 404). No client-facing response contains the AI recommendation.
- **AC-CLM-14** Admins are notified when a claim is submitted and when its AI assessment is ready. Admins can list intakes in progress.
- **AC-CLM-15** The AI never changes a claim's status. Only an admin decision does, and the assessment records the admin's decision and whether it followed the AI recommendation.
- **AC-CLM-16** Intake access follows the access policy. Clients see their own intakes, agents those of assigned clients, and admins all of them, read-only. Intake documents must be `claim_evidence` of the same client, uploaded for that intake.

### Payments (payments-billing)
- **AC-PAY-01** `PolicyApproved` creates exactly one open invoice (duplicate events ⇒ still one) and emits `InvoiceIssued`.
- **AC-PAY-02** `POST /v1/payments` requires `Idempotency-Key`; retries with the same key never charge twice; same key + different body ⇒ 422.
- **AC-PAY-03** Payment amount is taken from the invoice; only `open` invoices are payable; one successful payment per invoice.
- **AC-PAY-04** Successful/failed payments emit `PaymentSucceeded` / `PaymentFailed`; card data is never accepted (tokens only).
- **AC-PAY-05** Payment history is listable with pagination/filter/sort and scoped by ownership.
- **AC-PAY-06** Admin refunds (Σ ≤ paid amount) emit `RefundCompleted`; cancelled-before-activation paid policies are refunded automatically.

### Notifications & documents (notification-document)
- **AC-NTF-01** Relevant domain events create notifications for the affected client (and the assigned agents where relevant).
- **AC-NTF-02** Users can list notifications and mark them read.
- **AC-NTF-03** Users manage per-category email/in-app preferences; `account` security emails cannot be disabled.
- **AC-NTF-04** Duplicate events never create duplicate notifications.
- **AC-NTF-05** Delivery outcome emits `NotificationSent`/`NotificationFailed`; email provider is mocked locally.
- **AC-NTF-06** Admin edits templates (HTML-escaped placeholders).
- **AC-NTF-07** Admin edits operational notification settings (channels enabled, sender, quiet hours).
- **AC-DOC-01** A PDF policy document is generated on `PolicyActivated`.
- **AC-DOC-02** Documents are retrievable only by the owning client, assigned agents and admins.
- **AC-DOC-03** Uploads are limited to 10 MiB, PDF/PNG/JPEG, magic bytes verified, filenames sanitised.
- **AC-DOC-04** Document downloads set `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.

### Knowledge base & AI assistant (notification-document, gateway, frontend)
- **AC-AI-01** The gateway routes `/api/v1/knowledge-base/*` and `/api/v1/assistant/*` to notification-document; assistant calls use the longer AI upstream timeout.
- **AC-AI-02** An admin upload (PDF, DOCX, UTF-8 TXT) stores the original in object storage (Azure Blob Storage when configured), records metadata, and background indexing extracts text, chunks it with overlap, embeds the chunks and stores them in PostgreSQL + pgvector; the document status moves `uploaded → processing → indexed`.
- **AC-AI-03** Unsupported, empty, spoofed (bytes ≠ type) and duplicate (same SHA-256) files are rejected.
- **AC-AI-04** Only admins upload, replace, re-index, delete, inspect chunks and view pipeline status (403 otherwise).
- **AC-AI-05** Retrieval only searches documents the caller may read — `public`, own `client` documents, assigned clients' documents for agents, everything for admins (`internal` = admin only) — and the filter is part of the vector query, so unauthorised text never reaches the LLM; listing/downloading others' documents returns 404.
- **AC-AI-06** The assistant answers from the top-k chunks above a similarity threshold within a context budget, cites numbered sources, supports follow-ups and category filters, and returns a fixed fallback without calling the LLM when nothing relevant is found.
- **AC-AI-07** Storage, extraction, embedding, vector-database and LLM failures are handled: uploads fail cleanly (503), indexing failures are recorded on the document and retried automatically when retryable, questions get 503/429 with a generic message for non-admins.
- **AC-AI-08** Re-index and file replacement create a new version, replace chunks atomically and reuse embeddings of unchanged chunk text; delete removes the row, its chunks/vectors and the stored file, and is audited.
- **AC-AI-09** Answers are cached per user (and per agent assignment set) and invalidated when any knowledge-base document changes.
- **AC-AI-10** The Azure AI Foundry client uses the OpenAI-compatible v1 API with the deployment name, `api-key` auth, request timeouts, retries with backoff and `Retry-After`, embedding-dimension checks and clear "not configured" errors; secrets are never logged.
- **AC-AI-11** The AI assistant page (all roles) sends questions with history, shows loading, answers with cited sources, errors with retry, suggested questions and a clear-conversation action; it is informational only.

### AI safety, KYC and sensitive-record access (all services)
- **AC-SAF-01** Every RAG assistant uses hybrid retrieval: the question is normalised, matched against common insurance question patterns and insurance terms, searched by keyword (PostgreSQL full-text) and by vector similarity (pgvector) with the access filter inside both queries, and the results are combined (reciprocal-rank fusion), de-duplicated and kept only when relevant enough (similarity threshold, or keyword coverage including an insurance term). Citations refer only to retrieved excerpts; when nothing is relevant the assistant says it does not have enough information without calling the LLM.
- **AC-SAF-02** AI answers are grounded: amounts, percentages and periods must appear in the cited excerpts, and an answer that cannot be verified is not shown (one stricter retry, then a safe answer). Every claim recommendation contains recommendation (approve / reject / needs_more_info), reasons, supporting evidence, missing information, confidence and requiresAdminReview = true; low confidence (< 0.6), missing evidence, a failed check or a failed identity check turns approve/reject into needs_more_info. AI output never changes a claim.
- **AC-SAF-03** Claim recommendations use only policy rules, claim information, uploaded documents and evidence: names, dates of birth, contact details and document text that tries to instruct the reviewer are not sent to the model, and any reasoning that refers to a protected characteristic is removed from the result.
- **AC-SAF-04** User input is validated before it reaches an LLM (length, instruction override, system-prompt requests, secrets, other customers' data) without blocking normal insurance questions. User input, uploaded documents and retrieved text are treated as data: they are fenced in the prompt, and instruction-like text in a document is flagged for the assessor and fails an admin-only check.
- **AC-SAF-05** KYC: identity verification is the first step of the guided claim. The claimant uploads a photo ID before anything else, and the claim cannot be submitted until an ID has been read (or, with no AI reader, received for a manual check); a mismatch does not block the claim, it goes to an admin. The claimant sees only whether each detail matched, never the values compared. The identity document is read (type, name, date of birth, expiry) and compared with the registered profile. The result is verified, failed (name or date-of-birth mismatch, expired) or needs_manual_review (missing, unreadable or incomplete); it never claims the document is authentic. Admins can override it with a reason, which is recorded in the audit log and kept across re-assessments.
- **AC-SAF-06** LLM responses are validated before use: structure and required fields, allowed recommendation values, evidence that refers to real documents or fixed sources, citations to retrieved excerpts, and no secrets or system-prompt text. A failed validation is retried once with a stricter prompt, then replaced by a safe fallback, and logged.
- **AC-SAF-07** Sensitive records (identity and claim documents, policy documents, customer profiles, payments, AI assessments and KYC results) are authorised in the backend: clients see their own, agents their assigned clients', admins all; changing an ID in a request returns 404. Document files are served only through the authenticated, access-checked API. Views, downloads, uploads, updates and denials are audited with actor, role, record, action, outcome and time, never with file contents or secrets.

### AI agents (ai-agents, gateway, frontend)
Three agents built with LangGraph in the `ai-agents` service. They only read their own projections of other services' events, they only recommend, and they never change a policy, claim or payment. Without an AI model they still work: the background agents store rules-only results and the assistant answers in basic mode.

- **AC-AGT-01** Policy Approval: every `PolicySubmitted` queues a review. A background graph (gather → checks → review → guard, with a rules-only fallback) stores a recommendation (approve / reject / needs_more_info) with confidence, summary, reasons, concerns, missing information and the deterministic checks, plus `requiresAdminReview = true`. A resubmitted policy gets a fresh review.
- **AC-AGT-02** The policy checks cover account status, profile completeness, underwriting flags, product availability, premium against the product's base premium, duplicate cover, payment history (non-payment cancellations, failed payments, overdue invoices) and claim history. Without a model, or when the AI fails or answers unusably twice, the rules-only recommendation is stored with status `unavailable` and the reason.
- **AC-AGT-03** Agent output is guarded: it must be JSON matching the schema (one stricter retry, then fallback); a model never recommends approve past a failed check; confidence below 0.6 turns approve/reject into needs_more_info; reasoning about a protected characteristic is removed; output with secrets or the system prompt is refused. Names, emails and dates of birth are not sent to the model. Transient AI errors (429, timeouts, 5xx) are retried later with backoff before falling back.
- **AC-AGT-04** Policy reviews are admin-only (404 otherwise): list with filters, detail and re-run; views and re-runs are audited. The admin's decision (`PolicyApproved`, or `PolicyCancelled` from `under_review`) is recorded with whether it followed the AI.
- **AC-AGT-05** Fraud Check: every `ClaimSubmitted` queues a check. Deterministic warning signs, each with a weight, give a 0–100 score and a risk level (≥ 60 high, ≥ 30 medium): a document file identical to another client's or reused from another claim, an incident before or soon after the policy start, a late report, an amount near the coverage limit or above the bills and estimates, a name on a document that differs from the policyholder, instruction-like text in a document, missing or unreadable documents, and frequent or rejected claims.
- **AC-AGT-06** The model explains the signals and suggests what to verify; without it the rules-only check lists the signals and fixed suggested actions (status `unavailable`).
- **AC-AGT-07** The model may raise but never lower the rules' risk level, and the same output guards as AC-AGT-03 apply. When new evidence for an open claim is uploaded or read, the check runs again.
- **AC-AGT-08** Fraud checks are admin-only (404 otherwise), filterable by risk, re-runnable and audited; the admin's claim decision is recorded on the check. Warning signs are never shown to clients and are not proof of fraud.
- **AC-AGT-09** Account Assistant: a LangGraph tool-calling agent for every role (`POST /v1/account-assistant/chat`) that answers from policies, claims, invoices (with overdue state and the last payment failure), payments, products on sale and, for staff, their clients. It returns the answer, the tools used and the records it relied on (linked in the UI), with conversation history.
- **AC-AGT-10** Every tool query is scoped by `AccessPolicy`: clients see only their own records, agents only their assigned clients', admins all. A record outside the caller's scope is reported as not found. Internal IDs are not sent to the model, and AI recommendations (policy reviews, fraud checks) are not reachable from the assistant.
- **AC-AGT-11** Without a model, or when it fails, the assistant answers common questions (claim or policy by number, claims, policies, invoices, payments, products, clients) in basic mode from the same scoped lookups, and says so.
- **AC-AGT-12** Questions are screened before they reach the model (instruction override, system-prompt requests, secrets, other customers' data for clients) and refused with a short explanation; replies are checked for secrets and prompt echo. Each use is audited with the mode and tools used, never the question text.

### Cross-cutting
- **AC-LST-01** All list APIs support pagination, filtering and allow-listed sorting with stable ordering and the standard page envelope.
- **AC-ERR-01** All errors use problem+json with stable codes and a correlation ID.
- **AC-AUD-01** Admin actions and state transitions create immutable audit records (actor, action, resource, timestamp, outcome, correlation ID).
- **AC-AUD-02** Audit logs are admin-only and filterable.
- **AC-AUD-03** Authorization denials and login failures are auditable security events.
- **AC-EVT-01** Events are published via the outbox only after the state change commits.
- **AC-EVT-02** Consumers are idempotent under duplicate delivery.
- **AC-EVT-03** Failed handling retries with exponential backoff then dead-letters.
- **AC-EVT-04** Every produced event validates against its contract schema.
- **AC-OBS-01** Every service exposes `/health/live`, `/health/ready`, `/metrics` and logs JSON with correlation IDs.
- **AC-UI-01** Every page has loading, empty, validation, permission-denied and error states.
- **AC-UI-02** Routes are guarded by role; unauthorized navigation shows permission-denied.

## Non-functional requirements

| ID | Requirement | Verification |
|---|---|---|
| NFR-01 | API availability 99.9 % monthly excluding announced maintenance | SLO dashboards, burn-rate alerts (infrastructure/observability) |
| NFR-02 | UI interactions < 2 s p95 for normal operations; API p95 < 300 ms, p99 < 1 s at target load | k6 load test `tests/load` |
| NFR-03 | Throughput targets: 200 RPS sustained across the gateway, 50 quote calculations/s, 20 payments/s (to be re-baselined after first load test) | k6 thresholds |
| NFR-04 | Zero direct cross-service DB access | separate DB users/URLs; `scripts/check-boundaries.mjs` in CI |
| NFR-05 | No plaintext secrets in source control | gitleaks in CI + pre-commit |
| NFR-06 | All business mutations return a traceable correlation ID | AC-ERR-01, integration tests assert `x-correlation-id` |
| NFR-07 | Automated tests verify cross-role and cross-account authorization | `[AC-AUTHZ-*]` tests in every service + e2e |
| NFR-08 | RTO 1 h, RPO 5 min | PITR backups, quarterly restore drill (runbook) |
| NFR-09 | Data retention: audit logs 7 years; closed claims/policies 7 years after closure; notifications 1 year; deleted accounts anonymised after 30 days | infrastructure retention jobs, runbook |

## Open questions / flagged conflicts (resolved)

1. Agent assignments appear under both Identity and Customer ⇒ **ADR-004** (Identity owns, Customer projects).
2. Policy rejection has no state ⇒ **ADR-006** (`cancelled` + reason).
3. Who pays claims? ⇒ payments-billing executes payouts; claims owns `paid` status (event saga).
4. "Assessor" role not in personas ⇒ assessors are admin users.
5. Agents paying on behalf of clients ⇒ **not allowed** (agents never move client money).
