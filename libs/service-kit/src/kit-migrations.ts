/**
 * Tables every service gets. They live in the service's own database; there is no
 * shared schema across services.
 */
export const KIT_MIGRATIONS: { name: string; sql: string }[] = [
  {
    name: '000_kit_outbox_inbox.sql',
    sql: `
CREATE TABLE IF NOT EXISTS outbox (
  id uuid PRIMARY KEY,
  event_type text NOT NULL,
  envelope jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts int NOT NULL DEFAULT 0,
  last_error text
);
CREATE INDEX IF NOT EXISTS outbox_unpublished_idx ON outbox (created_at) WHERE published_at IS NULL;

CREATE TABLE IF NOT EXISTS processed_events (
  consumer text NOT NULL,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);
`,
  },
  {
    name: '000_kit_audit.sql',
    sql: `
CREATE TABLE IF NOT EXISTS audit_log (
  id uuid PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_id text NOT NULL,
  actor_role text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  outcome text NOT NULL CHECK (outcome IN ('success', 'denied', 'failure')),
  correlation_id text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS audit_log_occurred_idx ON audit_log (occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_actor_idx ON audit_log (actor_id);

CREATE OR REPLACE FUNCTION audit_log_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_no_update ON audit_log;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
`,
  },
  {
    name: '000_kit_idempotency.sql',
    sql: `
CREATE TABLE IF NOT EXISTS idempotency_keys (
  actor_id text NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL,
  response_status int,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, key)
);
`,
  },
  {
    name: '000_kit_access_projection.sql',
    sql: `
-- Local read model of agent->client assignments, projected from IdentityChanged
-- events published by identity-access (the system of record). Used for ownership checks.
CREATE TABLE IF NOT EXISTS agent_assignments (
  agent_id text NOT NULL,
  client_id text NOT NULL,
  active boolean NOT NULL,
  source_version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, client_id)
);
CREATE INDEX IF NOT EXISTS agent_assignments_client_idx ON agent_assignments (client_id);

-- Account status projection so suspended accounts are rejected even before token expiry.
CREATE TABLE IF NOT EXISTS account_status (
  user_id text PRIMARY KEY,
  status text NOT NULL,
  source_version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
];
