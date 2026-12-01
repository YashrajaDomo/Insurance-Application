# notification-document (port 4006)

Turns domain events into email / in-app notifications, lets users manage notification preferences, lets admins edit
templates and operational settings, and stores documents (client uploads + generated policy PDFs).
Contract: [`contracts/openapi/notification-document.yaml`](../../contracts/openapi/notification-document.yaml).

## Run & test

```bash
npm run dev -w @insurance/notification-document      # tsx watch
npx vitest run services/notification-document         # unit + contract + integration
npx tsc -p services/notification-document/tsconfig.json && npx eslint services/notification-document
```

## Environment (in addition to the kit's base config)

| Var | Default | Meaning |
|---|---|---|
| `STORAGE_DIR` | `./.data/documents` | Where document bytes are stored (created if missing). Files are named by random UUID. |
| `EMAIL_PROVIDER` | `mock` | `mock` keeps sent mails in memory (the only provider run locally). `smtp` is a tiny nodemailer adapter using `SMTP_URL`. |
| `SMTP_URL` | – | Required only with `EMAIL_PROVIDER=smtp`. |
| `DISPATCHER_ENABLED` | `false` | Start the background delivery loop (tests call `dispatcher.flush()` instead). |
| `DISPATCHER_INTERVAL_MS` | `2000` | Loop interval. |
| `SEED_ON_START` | `false` | Run `seed()` at boot (refused in production). |

Defaults: the settings row is created by the migration and missing templates are inserted on every boot, so the
service works without seeding. `seed()` does the same thing (idempotent); users arrive via `IdentityChanged`.

## Endpoints (all need a bearer token)

| Method & path | Who |
|---|---|
| `GET /v1/notifications` (filters `unread`, `category`, `channel`; sort `createdAt`) | own |
| `POST /v1/notifications/{id}/read`, `POST /v1/notifications/read-all` | own |
| `GET/PUT /v1/notification-preferences` (account email cannot be disabled ⇒ 400) | own |
| `GET /v1/notification-templates`, `PUT /v1/notification-templates/{key}/{channel}` | admin |
| `GET/PUT /v1/notification-settings` (channels on/off, sender, quiet hours UTC) | admin |
| `POST /v1/documents` (multipart: `file`, `kind`, `ownerClientId?`, `relatedId?`; ≤ 10 MiB, PDF/PNG/JPEG) | client self / agent assigned / admin |
| `GET /v1/documents`, `GET /v1/documents/{id}`, `GET /v1/documents/{id}/content` | owner / assigned agent / admin |
| `GET /v1/audit-logs` | admin |

## Events

- **Consumed:** `IdentityChanged` (user directory + access projection; welcome / account-status notices), `CustomerUpdated`
  (client name/email), `QuoteCreated`, `QuoteConverted`, `PolicySubmitted`, `PolicyApproved`, `PolicyActivated` (also
  generates the policy PDF), `PolicyCancelled`, `PolicyExpired`, `ClaimSubmitted`, `ClaimStatusChanged`, `ClaimPaid`,
  `InvoiceIssued`, `PaymentSucceeded`, `PaymentFailed`, `RefundCompleted`. Policy and claim events also notify the
  client's currently assigned agents.
- **Produced:** `DocumentUploaded`, `NotificationSent`, `NotificationFailed`.

Delivery: notifications are created `pending`; the dispatcher marks in-app ones sent and sends emails (held while
email is disabled or during quiet hours). A failing email is retried 3 times (4 attempts, growing delay), then `failed`.

## curl

```bash
curl -H "Authorization: Bearer $TOKEN" "http://localhost:4006/v1/notifications?unread=true"
curl -H "Authorization: Bearer $TOKEN" -F kind=claim_evidence -F file=@photo.jpg;type=image/jpeg http://localhost:4006/v1/documents
curl -H "Authorization: Bearer $TOKEN" -OJ http://localhost:4006/v1/documents/$DOC_ID/content
```
