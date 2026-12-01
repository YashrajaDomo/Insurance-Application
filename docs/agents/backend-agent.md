# Backend Agent brief

Role (spec §4): implement **one** service at a time against its OpenAPI and event contracts, with unit, contract and
integration tests for every endpoint and event. Stop and report at the first unresolved contract or security ambiguity
rather than inventing behaviour that contradicts the docs.

## Read first (in this order)
1. `docs/requirements.md` (AC IDs), `docs/architecture.md`, `docs/domain-model.md`, `docs/api-guidelines.md`, `docs/event-catalog.md`
2. `contracts/events/*.schema.json`
3. `libs/service-kit/src/*` — especially `http.ts`, `runtime.ts`, `auth.ts`, `events.ts`, `idempotency.ts`, `pagination.ts`,
   `audit.ts`, `crypto.ts`, `testing.ts`, and `kit.integration.test.ts` (usage examples).

## Boundaries
- Write **only** inside `services/<name>/` and `contracts/openapi/<name>.yaml`.
- Do **not** modify `libs/`, `docs/`, root files, other services, `package.json` dependencies or `package-lock.json`. Do not run `npm install`.
  All needed packages are already installed (fastify, zod v4, jose, pino, the kit; plus `@fastify/formbody` for identity,
  `@fastify/multipart` + `nodemailer` for notification-document). Node built-ins are fine.
- Never import another service's code or reach another service's database. Cross-service data comes only from events.
- If the kit needs a change, do not edit it — work around it locally and list the requested change in your final report.

## Order of work
1. **Contract first**: `contracts/openapi/<name>.yaml` (OpenAPI 3.1.0). Every operation: `operationId`, `security: [{ bearerAuth: [] }]`
   (except public ones), request schemas, every response status the handler can return (incl. 400/401/403/404/409 problem+json),
   reusable `components/schemas` (incl. `Problem`, `PageMeta`). List endpoints document `page`, `pageSize`, `sort` and filters.
   Include `GET /v1/audit-logs` (admin). Use `additionalProperties: false` on response objects so drift is detected.
2. `migrations/001_init.sql` (+ more if needed). Kit tables are added automatically. Use `CHECK` constraints for enums/state, unique
   indexes for invariants (e.g. one successful payment per invoice), `version int` columns for optimistic concurrency.
3. `src/domain/*` — pure functions/state machines with `*.unit.test.ts` next to them.
4. `src/routes/*` — thin handlers: `parse()` zod input (`.strict()`), `requireRole`, `AccessPolicy` ownership, then a `db.tx` that
   changes state + `recordAudit(tx, …)` + `enqueueEvent(tx, makeEvent(…))`. Return the resource. Lists use `runListQuery` + `policy.scope`.
5. `src/consumers.ts` — subscribe with queue `<name>.events`; every handler uses `consumeOnce(db, '<name>', event, tx => …)`.
   Every service except identity-access subscribes to `IdentityChanged` and calls `projectIdentityChanged(tx, event)`.
   Treat impossible/stale transitions as logged no-ops (never throw for them — throwing means "retry").
6. `src/app.ts` exporting exactly:
   ```ts
   export async function buildService(opts: { env?: Record<string, string | undefined>; broker?: InMemoryBroker; verifier?: TokenVerifier } = {}):
     Promise<{ app: FastifyInstance; runtime: Runtime<Config> }>
   ```
   It boots the runtime (`bootRuntime` with `migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url))`), creates the
   HTTP service (`createHttpService`), registers routes + `GET /v1/audit-logs`, subscribes consumers, runs `seed()` when
   `SEED_ON_START=true` (refuse when `NODE_ENV=production`), and does **not** call `listen` or `relay.start()`.
   `src/main.ts`: `runStandalone('<name>', () => buildService())`.
7. `src/seed.ts` — idempotent deterministic seed using IDs from `docs/domain-model.md#seed-data`; only enqueue events for rows actually inserted.
8. Tests in `services/<name>/test/`:
   - `*.integration.test.ts`: `buildService({ env: testEnv('<name>'), broker, verifier: auth.verifier })` with `createTestAuth()`,
     `new InMemoryBroker()`; drive through `app.inject()`; project identities by publishing `IdentityChanged` events into the broker and
     `await broker.drain()`; flush outbox with `runtime.relay.flush()`. Cover happy paths, validation, every state transition (valid + invalid),
     pagination/filter/sort, idempotency and duplicate-event delivery (`broker.duplicateDelivery = true`).
   - **Authorization matrix** tests named `[AC-AUTHZ-0x] …`: unauthenticated 401, wrong role 403, cross-account 404 for client and agent,
     admin allowed, suspended account rejected, assignment removal revokes access.
   - `*.contract.test.ts`: every produced event passes `eventContractErrors()`; representative responses of every operation pass
     `openApiResponseErrors('<name>', method, pathTemplate, status, body)`; consumers accept schema-valid fixtures.
   - Every test name starts with the AC ID(s) it validates, e.g. `it('[AC-CLM-02] rejects paid -> under_review', …)`.
9. `services/<name>/README.md`: responsibilities, env vars table, run/test commands, endpoint table, events produced/consumed, curl examples.

## Definition of done (verify before reporting)
- `npx tsc -p services/<name>/tsconfig.json` passes.
- `npx eslint services/<name>` passes.
- `npx vitest run services/<name>` passes (all layers).
- Final report: endpoints implemented, events produced/consumed, test counts, deviations from docs, requested kit changes, open risks.

## Platform conventions recap
- Errors: throw `AppError` / `notFound()` / `forbidden()` / `invalidTransition()`; never send raw errors.
- Cross-account ⇒ `assertClientAccess` (404). Role ⇒ `requireRole` (403). On a denied *mutation*, also `recordAudit(..., outcome: 'denied')` outside the failed tx.
- Correlation: `req.correlationId`; events via `makeEvent(e, requestContext(req, '<name>'))`; system-originated events use
  `{ producer, actor: { userId: 'system', role: 'system' }, correlationId: event.correlationId, causationId: event.eventId }`.
- `aggregateVersion` = the row's `version` after the change.
- Optional `If-Match: "<version>"` on PATCH ⇒ 409 CONFLICT on mismatch.
- Replayed idempotent responses set header `Idempotent-Replayed: true`.
- Money: integer minor units. Never log PII or secrets (logger already redacts common fields).
- PGlite is single-connection: inside `db.tx(tx => …)` use only `tx`, never `db` (it would deadlock).
