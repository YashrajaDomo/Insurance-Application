# Contracts

The source of truth for every API and event. Change the contract first, then the code.

| Folder | Content |
|---|---|
| `openapi/<service>.yaml` | OpenAPI 3.1 per service (`/v1/...`). The gateway exposes them under `/api/v1/...`. |
| `events/envelope.schema.json` | Common event envelope. |
| `events/<EventType>.v<N>.schema.json` | Payload schema (JSON Schema 2020-12), listed in `docs/event-catalog.md`. |

## Versioning

- **API:** additive changes (new optional field, new endpoint) bump `info.version` minor. Breaking changes (remove/rename/
  retype a field, new required input, changed meaning) need a new `/v2` path, served next to `/v1` for at least one release.
- **Events:** additive optional fields keep the `schemaVersion`; consumers ignore unknown fields. Breaking changes need a
  new `<EventType>.v<N+1>.schema.json`; the producer publishes both versions until every consumer has moved.

## How it is checked

- `node scripts/validate-contracts.mjs` (also `npm run validate:contracts`, CI): OpenAPI 3.1 structure, operationIds,
  responses, `$ref`s, schema compilation, event schemas compile, event catalog ↔ schema files.
- Contract tests (`*.contract.test.ts`): every produced event passes `eventContractErrors()`, sample responses pass
  `openApiResponseErrors()` from `@insurance/service-kit/testing`; consumers are tested with schema-valid fixtures.

## Change process

1. Open a PR that changes the contract (CODEOWNERS: architecture review).
2. Update producer and consumer code and contract tests in the same PR (or a follow-up before release for new versions).
3. CI must be green; breaking changes also need a note in the PR's rollout section.
