## What and why

<!-- One or two sentences. Link the issue. -->

## Acceptance criteria

<!-- AC IDs this PR implements or changes, e.g. AC-CLM-02. Tests must be named with them. -->

## Checklist

- [ ] Tests added/updated and named with AC IDs (`[AC-XXX-NN] ...`)
- [ ] Contracts updated first if the API or an event changed (`contracts/`, see `contracts/README.md`)
- [ ] Breaking contract change? New `/v2` path or new event `schemaVersion`, old one kept
- [ ] DB migration is forward-only and backward compatible (expand/contract)
- [ ] No secrets, tokens or personal data in code, logs, fixtures or screenshots
- [ ] Authorization checked: role (403) and ownership (404) for every new endpoint
- [ ] Docs/runbook updated if behaviour, config or operations changed

## Security / rollout notes

<!-- New env vars, permissions, feature flags, data migrations, rollback concerns. -->
