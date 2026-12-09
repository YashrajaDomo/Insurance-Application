---
name: insurance-app
description: Plain-language guide to the insurance app monorepo — what each part does, how a request and an event flow, how to run and test it, and the few rules every change must follow. Use before changing or explaining anything in this repo.
---

# Insurance App — the simple version

## What it is

A web app where **clients** buy insurance and file claims, **agents** help their assigned clients, and **admins** run everything.

```
Browser (React)  →  Gateway  →  6 small services  →  each has its own database
                                       ↕
                              Event bus (RabbitMQ)
```

## Tech stack (deliberately small)

| Need | We use | Nothing else |
|---|---|---|
| Language | TypeScript on Node 22 | one language everywhere |
| Web server | Fastify + Zod (input checks) | |
| Website | React + Vite | |
| Database | PostgreSQL (one DB per service); in-process Postgres (PGlite) for tests | |
| Events | RabbitMQ | |
| Tests | Vitest | |
| Run / ship | Docker Compose, GitHub Actions | |

No Redis, no tracing stack, no extra mail server: sessions live in the gateway's memory, email is mocked, and logs carry a correlation ID.

## The 7 services (one job each)

| Service | Port | Its one job |
|---|---|---|
| identity-access | 4001 | Who you are: login, roles, account status, which agent helps which client |
| customer-product | 4002 | Client profiles and the insurance products on sale |
| quote-policy | 4003 | Price a quote, turn it into a policy, move the policy through its states |
| claims | 4004 | File a claim and move it through its states |
| payments-billing | 4005 | Invoices, payments (never charged twice), payouts, refunds |
| notification-document | 4006 | Emails, in-app messages, and stored files (policy PDFs, claim evidence) |
| ai-agents | 4007 | Three LangGraph agents (Policy Approval, Fraud Check, Account Assistant). Only consumes events, only recommends |

Also: **gateway** (8080) is the single front door, and **frontend** (3000) is the website. They are not counted as services.

## How things talk

1. **Browser → gateway → service.** The browser only holds a session cookie. The gateway adds the login token and forwards the request.
2. **Service → service: only through events.** Services never call each other and never read each other's database.
   Example: a payment succeeds → payments publishes `PaymentSucceeded` → quote-policy hears it and activates the policy.
3. Each service keeps its own copy of what it needs from others (for example, "which agent may see which client").

## The two main stories

- **Buy a policy:** quote → convert to draft policy → submit → admin approves → invoice created → client pays → policy **active** → PDF generated.
- **Claim:** client submits → admin assigns assessor (**under_review**) → admin approves or rejects → if approved, payout is sent → **paid**.

State rules live in one small file per service (`src/domain/*-state.ts`). Any move not in the table is refused with `409`.

## Who can see what (the one rule)

- **Client:** only their own data.
- **Agent:** only data of clients assigned to them.
- **Admin:** everything. Every admin action is written to an audit log that can't be edited.
- Someone else's record → `404` (we don't even confirm it exists). Wrong role → `403`.

This rule lives in one place, `AccessPolicy` in `libs/service-kit/src/auth.ts`. Use it; don't re-invent it.

## Where things are

```
docs/            requirements (with AC IDs), architecture, domain model, API + event rules, security, runbook
contracts/       openapi/<service>.yaml (HTTP)   events/<Event>.v1.schema.json (events)
libs/service-kit shared plumbing: config, DB, events, auth, audit, errors, paging, idempotency
services/<name>/ src/app.ts (wiring) · src/routes (HTTP) · src/domain (pure rules) · src/consumers.ts (events) · migrations/ · test/
gateway/  frontend/  infrastructure/  scripts/
```

## Run it

```bash
npm install
npm test              # all tests; no Docker needed (uses in-process Postgres)
npm run up            # whole stack in Docker → http://localhost:3000   (copy .env.example to .env first)
npm run smoke         # quick health check of the running stack
npm run down          # stop and clean up
```

Seed logins (local only, password from `SEED_PASSWORD` in `.env`): `admin@`, `alice.agent@`, `bob.agent@`, `carol.client@`, `dave.client@`, `erin.client@insure.local`.

## Making a change: the checklist

1. **Contract first.** Update `contracts/openapi/<service>.yaml` or the event schema before the code.
2. **Rule in `src/domain`.** Keep business rules as plain functions with a unit test.
3. **Handler stays thin.** Validate the input, check the role and owner, then in one DB transaction: change the data, write the audit row, and queue the event.
4. **Test name starts with the requirement ID**, e.g. `it('[AC-CLM-02] rejects paid -> under_review')`.
5. **Done when** `npx tsc`, `npx eslint`, and `npx vitest run services/<name>` all pass.

## Never

- Import code from another service, or touch another service's database.
- Put secrets or real passwords in the repo (`.env` is git-ignored).
- Accept card numbers; only payment tokens.
- Weaken a security check to make a test pass.
