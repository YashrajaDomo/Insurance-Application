# customer-product (port 4002)

Owns client profiles (plus a read model of agent-client assignments) and the product catalogue
(coverages, rating inputs, pricing rules). Contract: `contracts/openapi/customer-product.yaml`.

## Env vars

| Var | Default | Notes |
|---|---|---|
| `PORT` | 4002 | |
| `DATABASE_URL` | – | `postgres://…` or `pglite:memory` |
| `EVENT_BUS_URL` | `memory` | `amqp://…` in containers |
| `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URL` | – | token verification |
| `DATA_ENCRYPTION_KEYS`, `DATA_ENCRYPTION_ACTIVE_KEY` | dev key outside prod | encrypts date of birth, national ID, address |
| `SEED_ON_START` | `false` | seeds the 3 products; refused in production |

## Run / test

```bash
npm run dev -w @insurance/customer-product      # tsx watch
npm run seed -w @insurance/customer-product     # seed products into DATABASE_URL
npx vitest run services/customer-product        # unit + contract + integration
```

## Endpoints

| Method | Path | Who |
|---|---|---|
| GET | `/v1/customers` (`q`, `profileComplete`, `assignedAgentId`*, sort `fullName/email/createdAt`) | admin all, agent assigned, client self (*admin only) |
| GET | `/v1/customers/me` | client |
| GET / PATCH | `/v1/customers/{clientId}` (optional `If-Match`) | self, assigned agent, admin (others 404) |
| GET | `/v1/products` (`status`, `line`, sort `name/code/createdAt`), `/v1/products/{id}` | all (non-admins see only active) |
| POST | `/v1/products` (optional `Idempotency-Key`) | admin, creates draft |
| PATCH | `/v1/products/{id}` | admin (name, description) |
| PUT | `/v1/products/{id}/coverages`, `/v1/products/{id}/pricing` | admin, bumps `pricingVersion` |
| POST | `/v1/products/{id}/publish`, `/v1/products/{id}/retire` | admin |
| GET | `/v1/audit-logs` | admin |

## Events

- Consumes `IdentityChanged` (queue `customer-product.events`): access projection + client profile stub.
- Produces `CustomerUpdated` (no sensitive fields) and `ProductUpdated` (full snapshot).

## Example

```bash
curl -H "Authorization: Bearer $TOKEN" http://localhost:4002/v1/products?line=auto
curl -X PATCH -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H 'If-Match: "1"' \
  -d '{"phone":"+1 555 0100","dateOfBirth":"1990-04-12"}' http://localhost:4002/v1/customers/$CLIENT_ID
```
