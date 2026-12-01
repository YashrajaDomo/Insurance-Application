# identity-access (port 4001)

System of record for users, roles, account status and agent→client assignments, and the platform's OIDC provider
(authorization code + PKCE S256, RS256 JWKS, refresh-token rotation with reuse detection). Contract:
[`contracts/openapi/identity-access.yaml`](../../contracts/openapi/identity-access.yaml).

## Environment

| Variable | Default | Notes |
|---|---|---|
| `OIDC_ISSUER` | – | Public base URL (issuer, `iss`). Base kit vars (`DATABASE_URL`, `EVENT_BUS_URL`, …) also apply. |
| `OIDC_SIGNING_KEYS` | ephemeral key (non-prod) | JSON `[{kid, privateKeyPem}]`; first signs, all are in the JWKS. Required in production. |
| `OIDC_CLIENT_ID` | `insurance-bff` | The one confidential client (gateway). |
| `OIDC_CLIENT_SECRET` | random (non-prod, logged warning) | Required in production (≥ 32 chars). |
| `OIDC_REDIRECT_URIS` | `http://localhost:3000/auth/callback,http://localhost:8080/auth/callback` (non-prod) | Comma-separated exact-match allow-list; https required in production. |
| `REGISTRATION_RATE_LIMIT_PER_MINUTE` / `LOGIN_RATE_LIMIT_PER_MINUTE` | `10` / `30` | Per-IP limits. |
| `SEED_ON_START`, `SEED_PASSWORD` | `false`, – | Seeds the 7 users of `docs/domain-model.md#seed-data` (refused in production or without a password). |

## Run / test

```bash
npm run dev -w @insurance/identity-access        # tsx watch src/main.ts
npm run seed -w @insurance/identity-access       # needs SEED_PASSWORD
npx vitest run services/identity-access          # unit + integration + contract
```

## Endpoints

| Method & path | Who |
|---|---|
| `GET /.well-known/openid-configuration`, `GET /.well-known/jwks.json` | public |
| `GET/POST /oauth/authorize` (login form, lockout after 5 failures for 15 min) | public |
| `POST /oauth/token`, `POST /oauth/revoke` | client auth (basic or post) |
| `GET /oauth/userinfo` | bearer |
| `POST /v1/registrations` | public (rate limited) |
| `GET/PATCH /v1/me`, `POST /v1/me/password`, `GET /v1/roles` | any signed-in user |
| `GET /v1/me/assignments` | agent |
| `GET/POST /v1/users`, `GET/PATCH /v1/users/{id}`, `POST /v1/users/{id}/status` | admin |
| `GET /v1/agents/{agentId}/assignments` | admin, or that agent |
| `PUT /v1/agents/{agentId}/assignments` | admin |
| `GET /v1/security-events`, `GET /v1/audit-logs` | admin |

## Events

Produces `IdentityChanged` (full user state; agents include the full `assignedClientIds`) on every user change.
It consumes nothing; instead it writes the kit's `account_status` / `agent_assignments` projection in the same
transaction so suspended accounts and assignments are enforced here too.

## Examples

```bash
curl -X POST localhost:4001/v1/registrations -H 'content-type: application/json' \
  -d '{"email":"me@example.com","password":"Str0ng-Password","displayName":"Me"}'

# browser: /oauth/authorize?client_id=insurance-bff&redirect_uri=...&response_type=code&scope=openid
#          &state=...&nonce=...&code_challenge=<S256>&code_challenge_method=S256
curl -u "insurance-bff:$OIDC_CLIENT_SECRET" localhost:4001/oauth/token \
  -d grant_type=authorization_code -d code=$CODE -d redirect_uri=$REDIRECT -d code_verifier=$VERIFIER

curl localhost:4001/v1/me -H "authorization: Bearer $ACCESS_TOKEN"
```
