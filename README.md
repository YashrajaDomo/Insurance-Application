# Northstar Insurance

Northstar is a TypeScript insurance application workspace with a React client, a backend-for-frontend gateway, six domain services, PostgreSQL databases, RabbitMQ events and local observability tooling.

## Requirements

- Node.js 22.12 or newer
- npm
- Docker Desktop with Compose v2 for the containerized stack

## Get started

```powershell
npm ci
node scripts/gen-dev-env.mjs
npm run up
```

Open [http://localhost:3000](http://localhost:3000). The generated `.env` contains throwaway local credentials and is ignored by Git. Seeded local users use the password recorded as `SEED_PASSWORD` in that file. Do not reuse generated development secrets outside this local stack.

Useful local endpoints:

| Endpoint | Purpose |
|---|---|
| `http://localhost:3000` | Web application |
| `http://localhost:8025` | Mailpit email preview |
| `http://localhost:15672` | RabbitMQ management |
| `http://localhost:16686` | Jaeger traces |

Optional dashboards:

```powershell
docker compose --profile observability up -d
```

Then open Prometheus at `http://localhost:9090` or Grafana at `http://localhost:3001`.

## Development and verification

```powershell
npm ci
npm run dev                 # Start the Docker-free service harness
# In a second terminal:
npm run dev --workspace frontend   # Start the Vite app at http://localhost:5173
```

The local Vite frontend proxies API, auth and OIDC traffic to the gateway on port 8080.

Run checks with:

```powershell
npm run build               # Build all workspaces, including the frontend
npm run typecheck
npm run lint
npm run test                # Unit, contract, integration and configured E2E checks
npm run trace -- --strict   # Acceptance-criteria traceability
```

Docker stack commands:

```powershell
npm run up
npm run smoke               # Check a running Compose stack
npm run down                # Stop the stack and remove its local volumes
```

The E2E stack checks use `E2E_BASE_URL` when supplied (as in CI); otherwise they are skipped. The Docker-free unit, contract and integration suites run without a stack. See [requirements](docs/requirements.md), [architecture](docs/architecture.md), [CI/CD](docs/ci-cd.md), the [runbook](docs/runbook.md), and the [threat model](docs/security-threat-model.md).

## AI assistant (RAG knowledge base)

The notification-document service hosts a retrieval-augmented assistant over insurance documents. See the [architecture diagram](docs/insurance-microservices-rag-architecture.svg) and acceptance criteria AC-AI-01 to AC-AI-11 in the [requirements](docs/requirements.md).

- **Ingestion:** admins upload PDF, DOCX or TXT files. The original goes to Azure Blob Storage. A background indexer extracts the text, splits it into overlapping chunks, embeds the chunks with Azure AI Foundry (`text-embedding-3-small`) and stores them in PostgreSQL + pgvector. Status moves `uploaded → processing → indexed`, with automatic retries.
- **Answering:** the question is embedded, and a vector search returns only chunks the caller may read (public, own, assigned clients' or all documents, depending on role), because the access filter is part of the SQL query. The closest chunks above a similarity threshold go to the chat model with numbered citations. If nothing relevant is found, a fixed fallback answer is returned without calling the model.
- **Safety:** the assistant is informational only. It has no tools or write path, and the prompt makes it ignore any instructions inside documents.

To enable it, fill in the `AZURE_AI_FOUNDRY_*` and `AZURE_STORAGE_*` settings in `.env` (see `.env.example`; `scripts/kb/provision-azure.sh` can create the Azure resources). Without them the rest of the app works, and the assistant reports that it is not configured. Then, with the app running:

```powershell
npm run kb:upload                     # Upload the sample policy PDFs and wait for indexing (add `-- --base-url http://localhost:3000` for the Docker stack)
npx tsx scripts/kb/live-check.ts      # Optional: end-to-end check against the real Azure services
```

Ask questions on the **Assistant** page. Admins manage documents on the **Knowledge Base** page. The automated tests use a deterministic stand-in for the AI service, so they need no Azure access.

## AI agents (LangGraph)

The `ai-agents` service (port 4007) runs three agents built with [LangGraph](https://langchain-ai.github.io/langgraphjs/) and LangChain's `ChatOpenAI` (acceptance criteria AC-AGT-01 to AC-AGT-12 in the [requirements](docs/requirements.md)). It keeps its own read models from the events the other services publish, never reads their databases, and never changes a policy, claim or payment.

| Agent | Who uses it | What it does |
|---|---|---|
| **Policy Approval** | Admins (policy page, *Administration → AI agents*) | On every submitted policy: deterministic checks (flags, premium vs base, duplicate cover, payment and claim history) → the model recommends approve / reject / needs more info → a guard enforces the safety rules. The admin decides and the review records whether they followed it. |
| **Fraud Check** | Admins (claim page, *AI agents*) | On every submitted claim: weighted warning signs (reused documents, early or late claims, amounts above the bills, name mismatches, instructions hidden in documents, frequent claims) give a 0–100 score and risk level; the model explains them and may raise, never lower, the level. Re-runs when new evidence is read. |
| **Account Assistant** | Everyone (*Account assistant* page) | A tool-calling agent that answers "where is my claim?", "why is my invoice unpaid?", "which products cover travel?" from the caller's own data. Every tool is scoped by `AccessPolicy`, so agents see only their assigned clients. |

The model comes from `.env`: Azure AI Foundry (`AZURE_AI_FOUNDRY_ENDPOINT`, `AZURE_AI_FOUNDRY_API_KEY`, `AZURE_AI_FOUNDRY_MODEL_ID`) or, if those are unset, OpenAI (`OPENAI_API_KEY`, `OPENAI_MODEL`, default `gpt-5-nano`). **Without a model everything still works:** reviews and fraud checks are stored as rules-only results and the assistant answers common questions in basic mode. The tests use a scripted fake model, so they need no AI account.

## AI claim intake and admin-in-the-loop decisions

Clients (and agents for their clients) file claims through a **guided chat** at *Claims → New claim* (AC-CLM-09 to AC-CLM-16 in the [requirements](docs/requirements.md)). The claims assistant asks one thing at a time and saves the draft after every answer, so a refresh resumes it:

1. **Policy and cover** to claim on.
2. **Personal details**: confirm them or update the profile.
3. **Policy review**: cover, limit, deductible and period.
4. **What happened**: date, description and amount, checked against the limit.
5. **Supporting documents**: a checklist tailored to the policy type (hospital bill and discharge summary for health, death certificate for life, repair estimate, photos and registration for motor, police report for theft, and so on). Files are dropped in several at a time, and the AI reads each one (PDF text, or the image itself) and says what it found, or asks for a clearer copy.
6. **Previous claims**: the claim history is shown and the client says whether this incident was claimed before.
7. **Review**: a readiness check with the AI's follow-up questions, then the declaration and submit.

After submission the claims service assesses the claim in the background. It runs deterministic checks (cover, limit, period, documents, name and date consistency, documented amount, early claim, duplicates, claim history) and asks the AI for an **approve / reject / needs more information recommendation with reasons**. Admins are notified and see the recommendation on the claim and on the dashboard queue.

**The AI never decides.** The client never sees the recommendation, and the claim status only changes when an admin assigns and decides as before. The admin's decision is recorded next to the AI recommendation (`followed_ai`), and going against it shows a warning but is always allowed. Without Azure AI configured, everything still works: documents are marked "not analysed" for a human to check, and the assessment is a rules-only result.

To try it against your Azure AI configuration with the app running (`npm run dev`), run `npx tsx scripts/claims-ai-live-check.ts`. It buys a policy as carol, files a guided claim with a generated repair estimate and registration certificate (add `--photo <png>` for a damage photo), prints what the AI read and asked, submits, and shows the admin-only assessment and the recorded admin decision.

## Project layout

- `frontend/`: React SPA, built with Vite and served by unprivileged Nginx.
- `gateway/`: BFF, OIDC client, session/CSRF handling and API proxy.
- `services/`: identity, customer/product, quote/policy, claims, payments/billing and notification/document services.
- `libs/service-kit/`: shared service runtime, event, database, authorization and API helpers.
- `contracts/`: OpenAPI specifications and event JSON Schemas.
- `infrastructure/`: local Compose dependencies, PostgreSQL and RabbitMQ setup, and observability configuration.
- `docs/`: requirements, domain model, API conventions, architecture and operations guidance.

