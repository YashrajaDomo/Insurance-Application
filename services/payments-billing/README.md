# payments-billing (port 4005)

Owns invoices, premium payments, claim payouts and refunds. Talks to a payment provider through
`src/provider/` (only the `mock` adapter exists; a Stripe adapter is planned). Contract: `contracts/openapi/payments-billing.yaml`.

## Env vars (besides the kit's shared ones: `DATABASE_URL`, `EVENT_BUS_URL`, `OIDC_*`, `LOG_LEVEL`, ...)

| Var | Default | Meaning |
|---|---|---|
| `PORT` | `4005` | HTTP port |
| `PAYMENT_PROVIDER` | `mock` | Provider adapter. Only `mock` is implemented. |
| `SEED_ON_START` | `false` | Runs the (no-op) seed; refused when `NODE_ENV=production` |

Mock tokens: `tok_visa_success` ⇒ succeeded, `tok_card_declined` ⇒ failed `card_declined`,
`tok_insufficient_funds` ⇒ failed `insufficient_funds`, anything else ⇒ 400. Mock payouts above 1,000,000.00 fail (`payout_limit_exceeded`).

## Run / test

```bash
npm run dev -w @insurance/payments-billing          # tsx watch
npx vitest run services/payments-billing            # unit + contract + integration
npx tsc -p services/payments-billing/tsconfig.json && npx eslint services/payments-billing
```

## Endpoints

| Method & path | Who | Notes |
|---|---|---|
| `GET /v1/invoices`, `GET /v1/invoices/{id}` | client (own), agent (assigned), admin | filters `status, policyId, clientId`; sort `createdAt, dueDate, amountMinor` |
| `POST /v1/payments` | **client only** | `Idempotency-Key` required; body `{invoiceId, paymentMethodToken}`; amount comes from the invoice; decline ⇒ 201 `status:"failed"` |
| `GET /v1/payments`, `GET /v1/payments/{id}` | client, agent, admin (scoped) | filters `status, kind, policyId, invoiceId, claimId, clientId, from, to`; sort `createdAt, amountMinor` |
| `POST /v1/refunds` | admin | `Idempotency-Key` required; `{paymentId, amountMinor, reason}`; Σ refunds ≤ amount |
| `GET /v1/refunds` | admin (all), client/agent (scoped) | filters `paymentId, clientId, policyId, status, compensation` |
| `GET /v1/audit-logs` | admin | kit audit filters |

## Events

- Consumes: `IdentityChanged` (access projection), `PolicyApproved` (one invoice per policy, due +14 days),
  `ClaimStatusChanged{to=approved}` (one payout per claim, provider key `claim-payout-<claimId>`),
  `PolicyCancelled` (void open invoices; if `wasActive=false` and premium paid ⇒ automatic compensation refund).
- Produces: `InvoiceIssued`, `PaymentSucceeded`, `PaymentFailed`, `RefundCompleted` (`compensation` true for saga refunds).

Guarantees in the DB: one invoice per policy, one successful premium payment per invoice, one payout per claim,
one compensation refund per payment, refunded amount ≤ paid amount. Metric `payments_total{kind,status}` supports failure alerting.

## Example

```bash
curl -X POST http://localhost:4005/v1/payments \
  -H "Authorization: Bearer $TOKEN" -H "Idempotency-Key: $(uuidgen)" -H "Content-Type: application/json" \
  -d '{"invoiceId":"<invoice-uuid>","paymentMethodToken":"tok_visa_success"}'
```
