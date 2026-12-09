# Architecture

Status: **approved v1** · Owners: Architecture Agent · Related: [domain-model](domain-model.md), [api-guidelines](api-guidelines.md), [event-catalog](event-catalog.md), [security-threat-model](security-threat-model.md)

## System context

```mermaid
flowchart LR
  B[Browser SPA<br/>React + TS] -- HTTPS, session cookie + CSRF --> GW[Gateway / BFF :8080]
  GW -- OIDC code + PKCE --> ID
  GW -- Bearer JWT --> ID[identity-access :4001]
  GW --> CP[customer-product :4002]
  GW --> QP[quote-policy :4003]
  GW --> CL[claims :4004]
  GW --> PB[payments-billing :4005]
  GW --> ND[notification-document :4006]
  GW --> AG[ai-agents :4007]
  ID & CP & QP & CL & PB & ND <-- outbox / inbox --> MQ[(RabbitMQ<br/>insurance.events)]
  ID --- DB1[(identity db)]
  CP --- DB2[(customer db)]
  QP --- DB3[(quote_policy db)]
  CL --- DB4[(claims db)]
  PB --- DB5[(payments db)]
  ND --- DB6[(notification db)] & OBJ[(document store)]
  MQ -- events only --> AG
  AG --- DB7[(agents db)]
  PB -. mock in local/test .-> PSP[Payment provider]
  ND -. mock in local/test .-> SMTP[Email provider]
```

Six core microservices plus **ai-agents**, which only consumes events (it publishes none and owns no business records). The gateway, broker, databases, object store and identity *protocol*
endpoints (hosted by identity-access) are infrastructure, not additional services.

| # | Service | Port | Database | Owns |
|---|---------|------|----------|------|
| 1 | identity-access | 4001 | `identity` | users, credentials, roles, account status, agent→client assignments (system of record), OIDC provider (authorization code + PKCE, JWKS, refresh rotation) |
| 2 | customer-product | 4002 | `customer` | client profiles, agent-client relationship read model, products, coverage options, pricing rules |
| 3 | quote-policy | 4003 | `quote_policy` | quotes, premium engine, underwriting rules, policies and lifecycle |
| 4 | claims | 4004 | `claims` | claims, evidence metadata, notes, assessor assignment, decisions |
| 5 | payments-billing | 4005 | `payments` | invoices, payments, payouts, refunds, idempotency, payment provider adapter |
| 6 | notification-document | 4006 | `notification` | notifications, preferences, templates, operational notification settings, documents and file storage |
| 7 | ai-agents | 4007 | `agents` | read models projected from events; the LangGraph agents' results: policy reviews and fraud checks (advisory only); the account assistant (stateless) |
| – | gateway (BFF) | 8080 | session store (memory/Redis) | routing, OIDC client, session, CSRF, CORS, rate limiting |
| – | frontend | 3000 (5173 dev) | – | role-based SPA |

### Decision log (ADRs, short form)

| ID | Decision | Rationale |
|----|----------|-----------|
| ADR-001 | TypeScript/Node 22+ for all services, Fastify, Zod, npm workspaces | One toolchain, shared platform kit (`libs/service-kit`), fast startup per service. |
| ADR-002 | identity-access is the OIDC provider (code + PKCE, RS256 JWKS) | Spec allows "equivalent identity server"; keeps identity data and protocol in one bounded context. Can be swapped for Keycloak/Auth0 by changing gateway OIDC config. |
| ADR-003 | Gateway is a BFF: browser holds only an `HttpOnly` session cookie; tokens stay server-side | Removes token theft via XSS; enables refresh-token rotation without exposing refresh tokens. |
| ADR-004 | **Agent assignments are owned by identity-access**; every other service keeps a local projection fed by `IdentityChanged` | Spec lists assignments under both Identity and Customer. Resolved: Identity is the system of record (admins manage permissions there); Customer exposes the agent-client relationship as a read model. No sync calls needed for authorization. |
| ADR-005 | Client ID == the client's user ID | Removes a mapping table and a class of IDOR bugs. |
| ADR-006 | Policy underwriting rejection ends in `cancelled` with `cancellationReason = UNDERWRITING_REJECTED` | Spec's policy state list has no `rejected` state; we do not invent one. |
| ADR-007 | Services never call each other synchronously. Only the gateway calls services. Cross-service data is projected from events. | Satisfies "state-changing workflows use events", removes runtime coupling and circular dependencies. |
| ADR-008 | PostgreSQL per service; PGlite (Postgres-in-WASM) for tests and the Docker-free harness | Same SQL/constraints/triggers everywhere; deterministic tests without containers. |
| ADR-009 | Transactional outbox + idempotent inbox; RabbitMQ topic exchange with per-service quorum queues, TTL retry queues (exponential backoff) and a DLQ | At-least-once delivery without distributed transactions. |
| ADR-010 | Events added beyond the spec list: `PolicyCancelled`, `PolicyExpired`, `InvoiceIssued`, `DocumentUploaded` | Required for notifications, claims eligibility, payment compensation and evidence ownership checks without synchronous calls. Recorded in event catalog. |
| ADR-011 | Money is integer minor units + ISO-4217 currency; premium engine uses integer basis-point factors | Repeatable, auditable, no floating point. |

## Dependency rules (enforced)

- No service imports another service's code (`eslint no-restricted-imports`, CI check).
- No service has another service's database URL (each compose service gets only its own `DATABASE_URL`, each DB user only owns its own database).
- Event dependencies form a DAG per workflow; consumers never call back the producer synchronously.

### Event flow (who consumes whom)

```mermaid
flowchart LR
  ID[identity-access] -- IdentityChanged --> CP & QP & CL & PB & ND
  CP[customer-product] -- ProductUpdated --> QP
  CP -- CustomerUpdated --> QP & ND
  QP[quote-policy] -- PolicyApproved --> PB
  QP -- PolicyActivated / PolicyCancelled / PolicyExpired --> CL
  QP -- PolicyCancelled --> PB
  PB[payments-billing] -- "PaymentSucceeded(premium)" --> QP
  PB -- "PaymentSucceeded(claim_payout)" --> CL
  CL[claims] -- "ClaimStatusChanged(approved)" --> PB
  QP & CL & PB & CP --> ND[notification-document]
  ND -- DocumentUploaded / ClaimDocumentAnalyzed --> CL
  CP -- CustomerUpdated --> CL
  CL -- "ClaimSubmitted / ClaimAssessed" --> ND
```

The AI claim assessment is advisory data inside claims: `ClaimAssessed` only notifies admins, and the claim status changes only
through the admin's decision (AC-CLM-15).

The QP⇄PB and CL⇄PB loops are asynchronous saga steps on *different* events, never synchronous cycles.

## Gateway routing (`/api/v1/*` → service `/v1/*`)

| Gateway prefix | Service |
|---|---|
| `/api/v1/registrations`, `/api/v1/users`, `/api/v1/agents`, `/api/v1/me`, `/api/v1/roles`, `/api/v1/security-events` | identity-access |
| `/api/v1/customers`, `/api/v1/products` | customer-product |
| `/api/v1/quotes`, `/api/v1/policies`, `/api/v1/underwriting-rules` | quote-policy |
| `/api/v1/claims`, `/api/v1/claim-intakes` (AI timeout), `/api/v1/claim-assessments` | claims |
| `/api/v1/invoices`, `/api/v1/payments`, `/api/v1/refunds` | payments-billing |
| `/api/v1/notifications`, `/api/v1/notification-preferences`, `/api/v1/notification-templates`, `/api/v1/notification-settings`, `/api/v1/documents` | notification-document |
| `/api/v1/policy-reviews`, `/api/v1/fraud-checks`, `/api/v1/account-assistant` (AI timeout), `/api/v1/ai-agents` | ai-agents |
| `/api/v1/audit/{service}` | `{service}` `/v1/audit-logs` (admin only) |
| `/oauth/*`, `/.well-known/*` | identity-access (OIDC endpoints, login page) |
| `/auth/login`, `/auth/callback`, `/auth/logout`, `/auth/session` | gateway itself (BFF session) |

Public base URL (`PUBLIC_BASE_URL`, e.g. `http://localhost:3000`) is the OIDC issuer. Services fetch JWKS on the internal network (`OIDC_JWKS_URL`).

## Service layout convention

```text
services/<name>/
  package.json          # @insurance/<name>; scripts: start, dev, build, seed, typecheck
  Dockerfile            # multi-stage, non-root, read-only FS, healthcheck
  README.md             # API summary, env vars, curl examples
  migrations/NNN_*.sql  # forward-only; kit tables are added automatically
  src/
    app.ts              # buildService({ env?, broker?, verifier? }) -> { app, runtime }  (no listen)
    main.ts             # runStandalone(...)
    config.ts           # service-specific env (zod)
    domain/             # pure logic: state machines, calculators, validators (+ *.unit.test.ts)
    routes/             # HTTP handlers (thin), authz via AccessPolicy
    consumers.ts        # event subscriptions via consumeOnce()
    seed.ts             # deterministic local seed (refuses NODE_ENV=production)
    seed-cli.ts         # `npm run seed` entry point (separate so the bundled service never runs it)
  test/                 # *.integration.test.ts, *.contract.test.ts
contracts/openapi/<name>.yaml   # OpenAPI 3.1, source of truth for the HTTP API
```

## Deployment topology

See [infrastructure/README.md](../infrastructure/README.md). Each service is its own container image,
Kubernetes Deployment, HPA, PodDisruptionBudget and database; zone-spread topology constraints;
canary rollouts via Argo Rollouts; managed Postgres (multi-AZ) and managed RabbitMQ in production.
