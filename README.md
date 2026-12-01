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

## Project layout

- `frontend/`: React SPA, built with Vite and served by unprivileged Nginx.
- `gateway/`: BFF, OIDC client, session/CSRF handling and API proxy.
- `services/`: identity, customer/product, quote/policy, claims, payments/billing and notification/document services.
- `libs/service-kit/`: shared service runtime, event, database, authorization and API helpers.
- `contracts/`: OpenAPI specifications and event JSON Schemas.
- `infrastructure/`: local Compose dependencies, PostgreSQL and RabbitMQ setup, and observability configuration.
- `docs/`: requirements, domain model, API conventions, architecture and operations guidance.

