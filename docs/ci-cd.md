# CI/CD

One workflow: `.github/workflows/ci.yml`, run on every pull request and every push to `main`.
The default token is read-only (`contents: read`); only the CodeQL job adds `security-events: write`.
A new push to the same branch cancels the previous run.

## Stages

| # | Stage | Job / step | Fails when |
|---|---|---|---|
| 1 | Install | `checks` › `npm ci`, `git diff --exit-code package-lock.json`, `npm ls` | lockfile out of date or dependency tree invalid |
| 2 | Lint | `checks` › prettier, eslint, `scripts/check-boundaries.mjs` | formatting, lint error, cross-service import/DB/HTTP reference |
| 3 | Typecheck | `checks` › `npm run typecheck` | any TypeScript error |
| 4 | Unit + contract tests | `checks` › `test:unit`, `test:contract` | test failure, response/event drifts from contract |
| 5 | Integration tests | `checks` › `test:integration` (PGlite, no containers) | test failure |
| 6 | Container builds | `images` (matrix of 8) | image does not build |
| 7 | API/event contracts | `checks` › `scripts/validate-contracts.mjs` | invalid OpenAPI 3.1, broken `$ref`, duplicate operationId, schema/catalog mismatch |
| 8 | Secret scan | `secrets` › gitleaks over full history | any secret (only `CHANGE_ME` lines in `.env.example` are allow-listed) |
| 9 | Vulnerabilities | `dependencies` › `npm audit --audit-level=high --omit=dev`, Snyk if `SNYK_TOKEN` is set; `images` › Trivy | fixable HIGH/CRITICAL |
| 10 | SAST | `codeql` (security-extended) | CodeQL alert of error severity |
| 11 | Preview environment | `preview` › `docker compose up --wait` with throwaway secrets | a container is not healthy |
| 12 | Smoke + e2e | `preview` › `npm run smoke`, `npm run test:e2e` | any check fails |
| – | Traceability | `checks` › `scripts/trace-acs.mjs --strict` | an acceptance criterion has no test |

Run locally before pushing: `npm run format:check && npm run lint && npm run typecheck && npm test && node scripts/trace-acs.mjs`.

## Branch protection (`main`)

- Pull request required, **≥ 1 approval**, **CODEOWNERS review** (`.github/CODEOWNERS`), stale approvals dismissed.
- Required status checks: every job above. Branch must be up to date.
- **Signed commits**, **linear history**, no force-push, no deletion, rules apply to admins.

## Action pinning

Actions are pinned to exact release tags (for example `actions/checkout@v5.0.0`). Renovate
(`.github/renovate.json`, `helpers:pinGitHubActionDigests`) rewrites them to full commit SHAs and keeps them updated.

## Vulnerability gate and exceptions

- The build fails on HIGH/CRITICAL findings that have a fix.
- An exception is an entry in `.trivyignore` or `.snyk` with **ticket, owner, expiry ≤ 30 days and security approval**
  (CODEOWNERS makes `@insurance-org/security` a required reviewer of those files). Expired entries are removed weekly.

## Release, signing and deploy (manual until a cluster exists)

1. Tag `vX.Y.Z` on `main`. Build each image and push to GHCR **by digest**.
2. Sign each digest with **cosign keyless** (`cosign sign --yes ghcr.io/…@sha256:…`) using the GitHub OIDC token
   (`id-token: write` only in that job) and attach the SBOM (`cosign attest --type spdxjson`).
3. The cluster admission policy verifies the signature before pods start.
4. Deploy by updating the image digest in `infrastructure/k8s/service.yaml` renders: canary Deployment first, then
   the main rolling update (`infrastructure/production.md`).

## Rollback

- Application: `kubectl rollout undo deployment/<name>` (or delete the canary Deployment). Previous digest stays in the registry.
- Database: migrations are **forward-only**; every change is expand → migrate → contract, so the previous image runs on the new
  schema. Never roll a schema back; fix forward.
- Events: schemas are versioned; consumers ignore unknown fields, so a rollback never breaks event processing.

## Credentials

- CI uses only the per-run `GITHUB_TOKEN` (read-only) and the optional `SNYK_TOKEN` secret. No cloud credentials in CI.
- Release signing is keyless (no long-lived signing key). Deploy credentials live in the target platform, not in GitHub.
