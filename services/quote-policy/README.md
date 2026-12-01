# quote-policy (port 4003)

Owns quotes (premium engine v1), policies and their lifecycle, and underwriting rules.
HTTP contract: [`contracts/openapi/quote-policy.yaml`](../../contracts/openapi/quote-policy.yaml).

## Env vars

| Var | Default | Notes |
|---|---|---|
| `PORT` | `4003` | |
| `DATABASE_URL` | – | `postgres://…` or `pglite:memory` / `pglite:<dir>` |
| `EVENT_BUS_URL` | `memory` | `amqp://…` in containers |
| `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URL` | – | access-token verification |
| `SEED_ON_START` | `false` | seeds the 3 underwriting rules (refused in production) |
| `JOBS_ENABLED` | `false` | runs the hourly policy-expiry job |

## Run / test

```bash
npm run dev -w @insurance/quote-policy      # or: npm run seed -w @insurance/quote-policy
npx vitest run services/quote-policy        # unit + contract + integration
```

## Endpoints

| Method & path | Who |
|---|---|
| `POST /v1/quotes` | client (self), agent (assigned clientId), admin |
| `GET /v1/quotes`, `GET /v1/quotes/{id}`, `GET /v1/quotes/compare?ids=a,b` | scoped by ownership |
| `PATCH /v1/quotes/{id}` (recalculate) | owner/assigned/admin; only `quoted`, not expired |
| `GET /v1/quotes/{id}/calculation` | re-runs the engine on the stored snapshot |
| `POST /v1/quotes/{id}/convert` | creates a draft policy (once) |
| `GET /v1/policies`, `GET /v1/policies/{id}` | scoped; `underwritingFlags` for admins only |
| `POST /v1/policies/{id}/submit` / `cancel` | owner/assigned/admin |
| `POST /v1/policies/{id}/decision` | admin |
| `GET /v1/underwriting-rules`, `PUT /v1/underwriting-rules/{id}` | admin |
| `GET /v1/audit-logs` | admin |

Premium: `base = basePremium`; for each pricing rule `base = roundHalfUp(base × factorBp / 10000)`; `base = max(base, minPremium)`;
`total = base + Σ selected coverages` (required ones always included). See `src/domain/premium.ts`.

## Events

- Produced: `QuoteCreated`, `QuoteConverted`, `PolicySubmitted`, `PolicyApproved`, `PolicyActivated`, `PolicyCancelled`, `PolicyExpired`.
- Consumed (`quote-policy.events`): `IdentityChanged`, `ProductUpdated`, `CustomerUpdated`, `PaymentSucceeded` (premium ⇒ activates an `approved` policy).

## Example

```bash
curl -X POST localhost:4003/v1/quotes -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"productId":"10000000-0000-4000-8000-000000000001","inputs":{"driverAge":30,"vehicleValueBand":"high","region":"urban"},"coverageCodes":["COLL"]}'
curl -X POST localhost:4003/v1/quotes/$QUOTE_ID/convert -H "Authorization: Bearer $TOKEN"
curl -X POST localhost:4003/v1/policies/$POLICY_ID/submit -H "Authorization: Bearer $TOKEN"
```
