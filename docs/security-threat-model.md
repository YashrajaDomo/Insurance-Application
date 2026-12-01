# Security threat model

STRIDE per trust boundary. Status: v1, review on every new endpoint type, provider or boundary.

**Assets:** credentials and tokens · session cookies · customer PII (DOB, national ID) · policies/claims · payment
tokens and money movements · uploaded documents · audit log · secrets and encryption keys.

## Threats and mitigations

| Boundary | Main threats (STRIDE) | Mitigations (where) |
|---|---|---|
| Browser ↔ gateway | **S** session theft, **T** CSRF, **I** token leak via XSS, **D** brute force | BFF: browser only has an `HttpOnly`, `SameSite=Lax` cookie (`Secure` in prod), tokens stay server-side (`gateway/src/sessions.ts`); `X-CSRF-Token` on non-GET; strict CSP + security headers (`frontend/nginx.conf`, helmet); rate limits incl. a tighter auth limit (gateway config) |
| Login / OIDC | **S** credential stuffing, code interception, **R** denying actions | Code + **PKCE S256**, state, exact redirect URIs (identity-access); 5 failed logins ⇒ 15 min lockout + `SECURITY_LOCKOUT` audit; access tokens ≤ 5 min; **refresh rotation with reuse detection** revokes the family (`oidc/refresh-tokens.ts`) |
| Gateway ↔ services | **S** forged tokens, **E** privilege escalation, **I** IDOR | Every service verifies the JWT (iss, aud, exp, RS256 JWKS); role check (403) then ownership via `AccessPolicy` (cross-account ⇒ **404**, no existence leak); suspended users rejected via the projected `account_status` even with a valid token |
| Services ↔ broker | **T** forged/duplicate events, **D** poison messages | Transactional **outbox** (event only if the change commits); idempotent inbox (`processed_events`); schema-validated events; retries then `<service>.dlq`; separate broker credentials per service in prod |
| Services ↔ DB | **I** data exposure, **T** audit tampering | One DB and login role per service (`infrastructure/postgres/init.sh`, `check-boundaries.mjs`); **FieldCipher** AES-256-GCM for sensitive fields; national ID masked in responses; **audit trigger** blocks UPDATE/DELETE on `audit_log`; TLS + encryption at rest in prod |
| Uploads / documents | **T** malware/polyglots, **I** path traversal, XSS via download | 10 MiB limit, PDF/PNG/JPEG **magic-byte** check, sanitised names (`notification-document/src/domain/files.ts`); downloads `Content-Disposition: attachment` + `nosniff`; ownership check on read |
| Payment provider | **T** amount tampering, **R** double charge | Amount taken from the invoice, never the client; card data never accepted (tokens only); **`Idempotency-Key`** required (same key + other body ⇒ 422); provider mocked locally |
| Email provider | **I** PII leak, **S** spoofed mail, template injection | Templates HTML-escape placeholders; minimal content in mail; provider mocked locally; SPF/DKIM in prod |
| CI/CD supply chain | **T** malicious dependency/action/image | Lockfile check, `npm audit`, Snyk, Trivy gate, CodeQL, gitleaks; actions pinned (Renovate → SHAs); least-privilege tokens; CODEOWNERS; images signed with **cosign** keyless and verified at admission |
| Containers / runtime | **E** container escape, lateral movement | Non-root, read-only root FS, `cap_drop: ALL`, `no-new-privileges`, resource limits (compose + `k8s/service.yaml`); no service-account token; only the gateway is reachable from outside |

Cross-cutting: correlation IDs and audit records for every admin action, state transition and denial (**R**);
secrets only from env/secrets manager, never logged (config errors print key names only).

## Residual risks

| Risk | Impact | Owner | Plan |
|---|---|---|---|
| Gateway sessions are in memory: lost on restart, need sticky sessions with >1 replica | Users re-login; uneven load | Platform | Add a shared session store if this becomes a problem |
| No L7 network policy between pods (only the gateway should call services) | A compromised pod could call services directly (still needs a valid JWT) | Platform | Add Kubernetes NetworkPolicies when deploying |
| One `DATA_ENCRYPTION_KEYS` ring shared by services locally | Key compromise exposes all encrypted fields | Security | Per-service keys from the secrets manager in prod |
| Uploaded files are not virus-scanned | Malware stored and re-downloaded | Notifications team | Add an AV scan step before a document becomes downloadable |
| `<service>.dlq` is a classic queue (declared by the kit) | DLQ not replicated across broker nodes | Platform | Kit change: declare the DLQ as a quorum queue |
| Mock payment/email providers | Real provider integration untested | Payments / Notifications | Contract tests against provider sandboxes before go-live |
