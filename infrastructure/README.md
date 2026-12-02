# Infrastructure

| Path | What it is |
|---|---|
| `docker/service.Dockerfile` | One multi-stage image for every Node workspace (6 services + gateway); non-root, read-only FS friendly. |
| `postgres/init.sh` | Creates six databases, each owned by its own login role (NFR-04). Runs on the first Postgres start. |
| `../docker-compose.yml` | Local stack: postgres, rabbitmq, the six services, gateway, frontend. |

## Local stack

```bash
node scripts/gen-dev-env.mjs              # .env with random dev secrets (git-ignored)
docker compose up -d --build --wait       # or: npm run up
npm run smoke                             # health, OIDC discovery, 401 check
```

App: <http://localhost:3000>. RabbitMQ UI: <http://localhost:15672> (user `insurance`, password from `.env`).
`npm run down` removes containers and volumes. Docker-free alternative: `npm run dev` (PGlite + in-memory bus).

Compose is a development aid, not a production topology. Never deploy the generated `.env` or the mock payment/email providers.
