# Runbook

## Start

| Where | How |
|---|---|
| Docker-free | `npm ci && npm run dev` (PGlite + in-memory bus, ports 4001–4006, gateway 8080) |
| Compose | `node scripts/gen-dev-env.mjs && npm run up`, then `npm run smoke`; app on <http://localhost:3000>; stop: `docker compose stop`; wipe: `npm run down` |
| Kubernetes | Render `infrastructure/k8s/service.yaml` per workload (see its header); secrets come from the secrets manager (`infrastructure/production.md`) |

Seed users (`admin@insure.local`, `alice.agent@insure.local`, …) log in with `SEED_PASSWORD` from `.env`.

## Configuration

| Variable | Used by | Meaning |
|---|---|---|
| `SERVICE_NAME`, `PORT`, `HOST`, `NODE_ENV`, `LOG_LEVEL` | all | identity, listen address, mode (`production` forbids PGlite, memory bus, http issuer) |
| `DATABASE_URL` | each service | its **own** Postgres DB (`pglite:<dir>` only for dev/tests) |
| `EVENT_BUS_URL` | services | `amqp(s)://…` or `memory` |
| `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URL` | services, gateway | token validation; issuer = public URL |
| `DATA_ENCRYPTION_KEYS`, `DATA_ENCRYPTION_ACTIVE_KEY` | services | `keyId:base64(32 bytes)` ring + active key id |
| `RATE_LIMIT_PER_MINUTE`, `OUTBOX_POLL_MS`, `SEED_ON_START` | services | tuning; seeding refused in production |
| `OIDC_SIGNING_KEYS`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_REDIRECT_URIS`, `SEED_PASSWORD` | identity-access | JSON `[{kid, privateKeyPem}]`, BFF client, seed password |
| `JOBS_ENABLED` | quote-policy | expiry/renewal jobs |
| `PAYMENT_PROVIDER` | payments-billing | `mock` locally |
| `EMAIL_PROVIDER`, `SMTP_URL`, `STORAGE_DIR`, `DISPATCHER_ENABLED` | notification-document | `mock`/`smtp`, document directory |
| `PUBLIC_BASE_URL`, `OIDC_INTERNAL_URL`, `*_URL` (6), `COOKIE_SECURE`, `CORS_ORIGINS`, `TRUST_PROXY` | gateway | public origin, internal URLs, cookie/CORS settings |

## Troubleshooting

| Symptom | Check / fix |
|---|---|
| Login redirect loop / 401 after login | `OIDC_ISSUER` = `PUBLIC_BASE_URL` = the URL in the browser; redirect URI registered; `COOKIE_SECURE=false` on plain http; clocks in sync |
| Events not arriving | RabbitMQ UI → queue `<consumer>.events` exists and is bound; producer `outbox_pending_events` metric; consumer logs for the `eventId` |
| DLQ growing (`DeadLetterQueueNotEmpty`) | Read `x-error` with `node scripts/dlq-replay.mjs <service> --dry-run`, fix the cause, deploy, then replay without `--dry-run` |
| Outbox backlog | Broker reachable? `/health/ready` of the producer; restart the pod if the relay is stuck — events are kept in the outbox, nothing is lost |
| Payment failures | `PaymentFailureRate` alert; provider status; failed claim payouts stay `approved` and are retried from the payments DLQ |
| Migration checksum error on start | Someone edited an applied migration. Revert that edit and add a new forward-only migration |
| Service unhealthy in compose | `docker compose logs --tail=200 <service>`; missing env ⇒ rerun `gen-dev-env.mjs` |

Always quote the `x-correlation-id` from the error response when searching logs.

## Backup and restore

- Prod: automated backups + PITR (window ≥ 7 days). **RTO 1 h, RPO 5 min.** Quarterly drill: restore one service DB to a new
  instance at a timestamp, point a staging copy at it, run `npm run smoke`, record the timings.
- Per-service restore: restore only that DB to time T. Events it published after T may have been consumed by others: replay
  from the outbox (rows after T are re-published; consumers deduplicate by `eventId`) and replay its DLQ. Other services keep their data.
- Local: `docker compose exec postgres pg_dump -U postgres <db> > <db>.sql`.

## Key rotation

| Key | Steps |
|---|---|
| OIDC signing key | Add a new `{kid, privateKeyPem}` as **second** entry (published in JWKS) → after 1 h move it first (signs) → after max token lifetime remove the old one |
| `DATA_ENCRYPTION_KEYS` | Append a new key → set `DATA_ENCRYPTION_ACTIVE_KEY` to it → re-encrypt in the background → remove the old key when nothing references it |
| OIDC client secret | Set new secret on identity-access and gateway together (rolling restart); active sessions re-authenticate |
| DB / broker passwords | Rotated by the secrets manager; pods pick up new values on restart |

## Incident response

1. Triage: alert, correlation ID, affected users. Security events: `GET /api/v1/audit/identity-access?outcome=denied` and the
   security-events endpoint (failed logins, lockouts, denials), plus `security_auth_failures_total`.
2. Contain: an admin suspends the account (`IdentityChanged` makes every service reject it); rotate exposed secrets/keys.
3. Recover, then write a post-incident review with actions. Personal-data breaches go to the DPO within 24 h.

## Retention

Audit logs 7 years (admins/security only, immutable), closed claims/policies 7 years after closure, notifications 1 year,
deleted accounts anonymised after 30 days — run by scheduled jobs in production.
