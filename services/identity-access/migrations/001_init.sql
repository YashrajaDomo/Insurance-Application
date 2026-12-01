-- identity-access schema: users, authoritative agent->client assignments, OIDC codes and refresh tokens.
-- Kit tables (outbox, processed_events, audit_log, idempotency_keys, agent_assignments, account_status) are added by the kit.

CREATE TABLE users (
  id uuid PRIMARY KEY,
  email text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('client', 'agent', 'admin')),
  status text NOT NULL CHECK (status IN ('active', 'suspended', 'deactivated')),
  status_reason text CHECK (length(status_reason) <= 500),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  failed_login_count int NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  locked_until timestamptz,
  version int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_uq ON users (email);
CREATE INDEX users_role_status_idx ON users (role, status);

-- System of record for agent -> client assignments (the kit's agent_assignments is only the projection).
CREATE TABLE client_assignments (
  agent_id uuid NOT NULL REFERENCES users (id),
  client_id uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL,
  PRIMARY KEY (agent_id, client_id),
  CHECK (agent_id <> client_id)
);
CREATE INDEX client_assignments_client_idx ON client_assignments (client_id);

-- Authorization codes: stored as sha256 hash, single use, 60 s.
CREATE TABLE authorization_codes (
  code_hash text PRIMARY KEY,
  client_id text NOT NULL,
  redirect_uri text NOT NULL,
  user_id uuid NOT NULL REFERENCES users (id),
  code_challenge text NOT NULL,
  nonce text NOT NULL,
  scope text NOT NULL,
  auth_time timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  family_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One family per sign-in; every refresh rotates the token inside the family. 8 h absolute lifetime.
CREATE TABLE refresh_token_families (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users (id),
  client_id text NOT NULL,
  scope text NOT NULL,
  auth_time timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text CHECK (revoked_reason IN ('reuse_detected', 'code_reuse', 'revoked', 'user_inactive', 'password_changed'))
);
CREATE INDEX refresh_token_families_user_idx ON refresh_token_families (user_id);

CREATE TABLE refresh_tokens (
  token_hash text PRIMARY KEY,
  family_id uuid NOT NULL REFERENCES refresh_token_families (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);
-- At most one not-yet-rotated token per family.
CREATE UNIQUE INDEX refresh_tokens_one_current_per_family ON refresh_tokens (family_id) WHERE used_at IS NULL;
