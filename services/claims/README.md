# claims service

Owns claims: submission against an active policy, evidence metadata, notes, assessor assignment, decisions,
and the `paid` status (from the payout saga). Port **4004**. Contract: [`contracts/openapi/claims.yaml`](../../contracts/openapi/claims.yaml).

```text
submitted --assign(admin)--> under_review --approve(admin)--> approved --PaymentSucceeded(claim_payout)--> paid
                                    \--reject(admin)--> rejected
```

## Run & test

```bash
npm run dev -w @insurance/claims          # tsx watch src/main.ts
npx vitest run services/claims            # unit + contract + integration
npx tsc -p services/claims/tsconfig.json && npx eslint services/claims
```

## Environment

| Var | Default | Notes |
|---|---|---|
| `PORT` | `4004` | |
| `DATABASE_URL` | – | `postgres://…` or `pglite:memory` (local/test) |
| `EVENT_BUS_URL` | `memory` | `amqp://…` in containers |
| `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URL` | – / `insurance-api` / issuer JWKS | access-token verification |
| `SEED_ON_START` | `false` | seed is a no-op (policies arrive via events); refused when `NODE_ENV=production` |
| `LOG_LEVEL`, `RATE_LIMIT_PER_MINUTE`, `OUTBOX_POLL_MS` | kit defaults | |

## Endpoints (all need a bearer token)

| Method & path | Who | Notes |
|---|---|---|
| `POST /v1/claims` | client (self), agent (assigned), admin | optional `Idempotency-Key`; emits `ClaimSubmitted` |
| `GET /v1/claims` | scoped | filters `status, policyId, clientId, assessorId`; sort `createdAt, incidentDate, claimedAmountMinor, status` |
| `GET /v1/claims/{id}` | scoped | includes evidence, notes, history |
| `PATCH /v1/claims/{id}` | scoped | description / amount / incident date, only while `submitted`; optional `If-Match` |
| `POST /v1/claims/{id}/evidence` | scoped | `claim_evidence` document of the claim's client, only while `submitted` |
| `POST /v1/claims/{id}/notes` | agent (assigned), admin | ≤ 2000 chars, visible to the client, no event |
| `POST /v1/claims/{id}/assign` | admin | assessor must be an active admin; → `under_review` |
| `POST /v1/claims/{id}/decision` | admin | `approve` (amount ≤ claimed and ≤ limit) or `reject`; reason required |
| `GET /v1/claims/{id}/history` | scoped | transitions with actor and timestamp |
| `GET /v1/audit-logs` | admin | |

Other accounts' claims return 404; role-forbidden actions return 403 and are audited as `denied`.

## Events

- **Produces:** `ClaimSubmitted`, `ClaimStatusChanged` (assign: `assessorId`; approve: `approvedAmountMinor`; reject: `reason`), `ClaimPaid`.
- **Consumes** (queue `claims.events`): `IdentityChanged` (access + user role/status), `PolicyActivated` / `PolicyCancelled` /
  `PolicyExpired` (policy projection), `DocumentUploaded` (document projection), `PaymentSucceeded{kind=claim_payout}` (approved → paid).

## Example

```bash
curl -X POST http://localhost:4004/v1/claims -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"policyId":"<uuid>","coverageCode":"COLL","incidentDate":"2026-11-20","description":"Rear-ended","claimedAmountMinor":300000}'
curl -X POST http://localhost:4004/v1/claims/<id>/assign -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' -d '{"assessorId":"00000000-0000-4000-8000-000000000001"}'
curl -X POST http://localhost:4004/v1/claims/<id>/decision -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' -d '{"decision":"approve","approvedAmountMinor":250000,"reason":"Covered loss"}'
```
