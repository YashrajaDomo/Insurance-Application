# API Guidelines

Applies to every service and the gateway. Contracts live in `contracts/openapi/<service>.yaml` (OpenAPI 3.1) and are the source of truth;
contract tests fail if a handler's responses drift from them.

## Resources & versioning

- Path-versioned: `/v1/...` in services, `/api/v1/...` at the gateway. Breaking changes ⇒ `/v2` alongside `/v1` for ≥ 1 release.
- Non-breaking (additive) changes bump the OpenAPI `info.version` minor; clients must ignore unknown fields.
- Plural nouns (`/v1/claims`), kebab-case paths, camelCase JSON fields, UUID IDs.
- State transitions are explicit sub-resources/commands: `POST /v1/policies/{id}/submit`, `POST /v1/claims/{id}/decision`.
  Generic `PATCH` never changes `status`.

## Authentication & authorization

- Services accept `Authorization: Bearer <JWT>` only (issued by identity-access; verified against JWKS: `iss`, `aud`, `exp`, `token_use=access`).
- Browser → gateway uses the session cookie; non-GET requests must carry `X-CSRF-Token` matching the session.
- Every handler performs (1) role check, (2) ownership check via `AccessPolicy`, before any read/write.
- Cross-account access ⇒ `404 NOT_FOUND`; role not permitted ⇒ `403 FORBIDDEN`; missing/invalid token ⇒ `401 UNAUTHENTICATED`.

## Lists (pagination, filtering, sorting)

```
GET /v1/claims?page=2&pageSize=20&sort=-createdAt&status=submitted&clientId=...
```

- `page` ≥ 1 (default 1), `pageSize` 1–100 (default 20), `sort` = field or `-field` from an allow-list (unknown ⇒ 400).
- Sorting is stable: the ID is always a tiebreaker.
- Filters are explicit, typed query params documented per endpoint; unknown filter values ⇒ 400.
- Response:

```json
{ "data": [ ... ], "page": { "page": 2, "pageSize": 20, "totalItems": 57, "totalPages": 3 } }
```

## Errors (RFC 9457 `application/problem+json`)

```json
{
  "type": "https://errors.insurance.local/invalid-state-transition",
  "title": "INVALID_STATE_TRANSITION",
  "status": 409,
  "code": "INVALID_STATE_TRANSITION",
  "detail": "Claim cannot move from paid to under_review",
  "correlationId": "4b1f…",
  "errors": [{ "path": "approvedAmountMinor", "message": "must be <= 50000" }]
}
```

Stable codes (clients branch on `code`): `VALIDATION_FAILED` 400, `IDEMPOTENCY_KEY_REQUIRED` 400, `UNAUTHENTICATED` 401, `FORBIDDEN` 403,
`NOT_FOUND` 404, `CONFLICT` 409, `INVALID_STATE_TRANSITION` 409, `IDEMPOTENCY_REQUEST_IN_PROGRESS` 409, `PAYLOAD_TOO_LARGE` 413,
`UNSUPPORTED_MEDIA_TYPE` 415, `IDEMPOTENCY_KEY_REUSED` 422, `RATE_LIMITED` 429, `INTERNAL` 500, `DEPENDENCY_UNAVAILABLE` 503.
Internal error details are never returned; they are logged with the correlation ID.

## Idempotency

- `Idempotency-Key` (16–128 chars `[A-Za-z0-9_-]`) is **required** on `POST /v1/payments` and `POST /v1/refunds`, optional on other creates.
- Scope: (actor, key). Same key + same body ⇒ original status/body replayed with header `Idempotent-Replayed: true`.
  Same key + different body ⇒ `422 IDEMPOTENCY_KEY_REUSED`. Keys retained ≥ 24 h.

## Concurrency

- Mutable resources expose `version`. Updates accept optional `If-Match: "<version>"`; mismatch ⇒ `409 CONFLICT`.

## Traceability

- Every response carries `x-correlation-id` (propagated from the request if valid, otherwise generated). Every business mutation response
  body includes the resource `id` and the correlation ID is in the header, logs, audit records and emitted events.
- W3C `traceparent` is propagated by the gateway.

## Validation & limits

- All input validated with Zod schemas (`parse()`); unknown body fields are rejected (`.strict()`).
- Default body limit 1 MiB (uploads: 10 MiB on the documents endpoint only).
- Strings have max lengths; money is integer minor units ≥ 0; dates are ISO.

## Health & ops endpoints (unauthenticated, not routed by the gateway)

`GET /health/live`, `GET /health/ready` (DB + bus), `GET /metrics` (Prometheus).

## Audit

`GET /v1/audit-logs` (admin only) on every service; filters `actorId, action, resourceType, outcome, from, to`; sort `occurredAt`.
Recorded for: every admin mutation, every state transition, every authorization denial on a mutation, login success/failure/lockout.
