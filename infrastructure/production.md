# Production

The application is the same in every environment: the images CI builds, configured only through environment
variables. Production replaces the local containers with managed services and adds the operational controls below.

| Spec §8 item | How production covers it |
|---|---|
| Databases | Managed PostgreSQL 17 (e.g. Amazon RDS) **Multi-AZ**, one instance or at least one database + login role per service (same split as `postgres/init.sh`). Encrypted at rest (KMS), TLS required (`?sslmode=verify-full` in `DATABASE_URL`). |
| Backups / PITR | Automated daily snapshots + continuous WAL archiving, **point-in-time restore** window 14 days (min 7, max 35). Snapshots copied to a second region daily. Restore drill every quarter (see `docs/runbook.md`). |
| Messaging | Managed RabbitMQ (e.g. Amazon MQ, 3-node cluster across zones), AMQPS (`amqps://` in `EVENT_BUS_URL`), one user per service. Quorum queues; retry queues and `<service>.dlq` are declared by the services. |
| Secrets | A secrets manager (e.g. AWS Secrets Manager) holds `DATABASE_URL`, `EVENT_BUS_URL`, `OIDC_CLIENT_SECRET`, `OIDC_SIGNING_KEYS`, `DATA_ENCRYPTION_KEYS`. Synced into a Kubernetes Secret `<name>-secrets` per workload; each service can read only its own. Nothing secret in git. |
| Key rotation | DB passwords rotated automatically every 30 days. OIDC signing keys: add new key, publish in JWKS, switch after 1 day, remove old after token lifetime. Encryption keys: add key, switch `DATA_ENCRYPTION_ACTIVE_KEY`, old key stays for decryption. Steps in `docs/runbook.md`. |
| Compute | Kubernetes, three availability zones. `k8s/service.yaml`: 3–10 replicas (HPA), zone spread, PDB, probes, non-root, read-only FS, no service-account token. |
| Deploys | Rolling update with `maxUnavailable: 0`; readiness gates traffic. **Canary**: deploy a second Deployment `<name>-canary` (1 replica, same `app` label, new image), watch the alerts for 15 min, then roll the main Deployment and delete the canary. Rollback: `kubectl rollout undo deployment/<name>`. Migrations are forward-only and backward compatible (expand → migrate → contract), so the previous image always still works. |
| Edge | TLS terminated at the load balancer/ingress; `PUBLIC_BASE_URL`/`OIDC_ISSUER` are `https://`; `COOKIE_SECURE=true`; `NODE_ENV=production` (the kit refuses PGlite, the memory bus and http issuers). The gateway uses in-memory sessions, so the ingress needs sticky sessions (or users re-login after a gateway restart). |
| Alerts | `alerts.yml`: SLO burn rate, p95 latency, DLQ not empty for 5 min, outbox backlog, payment failure rate, auth-failure spikes. Logs are JSON with correlation IDs, shipped to central logging. |
| SLOs | API availability 99.9 % per month (NFR-01, 43 min error budget); API p95 < 300 ms, p99 < 1 s (NFR-02). |
| DR targets | **RTO 1 h, RPO 5 min** (NFR-08): PITR gives ≤ 5 min data loss; restore + redeploy rehearsed within 1 h. |
| Retention | Audit logs 7 years, restricted to admins and the security team. Closed claims/policies 7 years after closure. Notifications 1 year. Deleted accounts anonymised after 30 days. Enforced by scheduled jobs; documents bucket versioned with lifecycle rules. |
| Supply chain | Images built in CI, scanned by Trivy, signed with cosign (keyless) on release and deployed by digest (`docs/ci-cd.md`). |
