# Gateway (BFF)

Browser-facing backend-for-frontend on port 8080. It runs the OIDC code + PKCE login against identity-access and keeps
tokens in a server-side session, so the browser only holds an `HttpOnly` cookie. It proxies `/api/v1/*` to the six services
and `/oauth/*`, `/.well-known/*` to identity. Contract: [`contracts/openapi/gateway.yaml`](../contracts/openapi/gateway.yaml).

**Run:** `npm run dev --workspace gateway`. **Test:** `npx vitest run gateway`. **Code:** `src/app.ts` (wiring), `auth-routes.ts`,
`proxy-routes.ts`, `sessions.ts`, `session-store.ts`, `oidc.ts`, `routing.ts`, `config.ts`, `metrics.ts`.

## Environment

| Variable | Default | Notes |
|---|---|---|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | |
| `PUBLIC_BASE_URL` | `http://localhost:3000` | Public origin; also the OIDC issuer. Must be https in production |
| `OIDC_ISSUER` | `PUBLIC_BASE_URL` | Expected `iss` of id_tokens |
| `OIDC_INTERNAL_URL` | `IDENTITY_URL` | Token, revoke and JWKS calls, plus the `/oauth` passthrough |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | `insurance-bff` / **required** | `client_secret_basic`; secret is never logged |
| `OIDC_SCOPES` | `openid profile email offline_access` | |
| `OIDC_END_SESSION_URL` | – | If set, logout returns `logoutUrl` |
| `IDENTITY_URL` … `NOTIFICATION_URL` | `http://localhost:4001` … `4006` | Upstream services |
| `COOKIE_SECURE` | `true` in production | Must be true in production; picks the `__Host-insure_sid` cookie |
| `CORS_ORIGINS` | `PUBLIC_BASE_URL` | Comma list; credentials allowed |
| `RATE_LIMIT_PER_MINUTE` / `RATE_LIMIT_AUTH_PER_MINUTE` | `600` / `30` | Per session or IP / per IP for auth, `/oauth` POSTs, registrations |
| `SESSION_IDLE_MINUTES` / `SESSION_ABSOLUTE_HOURS` | `30` / `8` | |
| `UPSTREAM_TIMEOUT_MS` | `10000` | Timeout ⇒ 504, unreachable ⇒ 503 |
| `TRUST_PROXY` | `false` | Set to `1` behind one ingress so rate limits use the client IP |

Sessions live **in memory**, so a restart logs everyone out. Running more than one replica needs sticky sessions or a
shared session store (the `SessionStore` interface in `src/session-store.ts` is the place to plug one in).

## Flows

```mermaid
sequenceDiagram
  participant B as Browser
  participant G as Gateway
  participant I as identity-access
  participant S as Service
  B->>G: GET /auth/login?returnTo=/claims
  G-->>B: 302 to /oauth/authorize (state, nonce, S256 challenge) + login cookie
  B->>I: login form (via /oauth/* passthrough)
  I-->>B: 302 /auth/callback?code&state
  B->>G: GET /auth/callback
  G->>I: POST /oauth/token (code + verifier, Basic auth)
  G->>G: verify id_token (JWKS, iss, aud, nonce), create session
  G-->>B: 302 /claims + Set-Cookie insure_sid (HttpOnly, SameSite=Lax)
  B->>G: POST /api/v1/claims (cookie + X-CSRF-Token)
  G->>I: refresh token if access token expires within 30 s
  G->>S: POST /v1/claims (Bearer access token)
  S-->>B: response (streamed through)
  B->>G: POST /auth/logout (X-CSRF-Token)
  G->>I: POST /oauth/revoke
  G-->>B: 200 + cookie cleared
```

- Login failures redirect to `/?auth_error=invalid_state|access_denied|login_failed`.
- A rejected refresh destroys the session and returns 401. If identity is down, the gateway returns 503 and keeps the session.
- Non-browser clients send `Authorization: Bearer …`. Cookies are then ignored and no CSRF token is needed.

## curl

```sh
curl -i http://localhost:8080/auth/session                      # {"authenticated":false}
curl -i -X POST http://localhost:8080/api/v1/registrations \
  -H 'content-type: application/json' -d '{"email":"a@b.c","password":"…"}'
curl -i http://localhost:8080/api/v1/policies -H "authorization: Bearer $TOKEN"
curl -i -X POST http://localhost:8080/api/v1/quotes -b "insure_sid=$SID" \
  -H "x-csrf-token: $CSRF" -H 'content-type: application/json' -d '{…}'
curl -s http://localhost:8080/health/dependencies
```
