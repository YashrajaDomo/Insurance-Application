-- customer-product schema. Kit tables (outbox, processed_events, audit_log, idempotency_keys,
-- agent_assignments, account_status) are applied automatically before this file.

-- Client profiles. client_id == the client's user id (ADR-005); text to match the kit's
-- agent_assignments.client_id so AccessPolicy.scope() subqueries compare like types.
-- Sensitive fields are AES-256-GCM ciphertext produced by the kit FieldCipher (enc:<keyId>:...).
CREATE TABLE customers (
  client_id text PRIMARY KEY CHECK (client_id ~ '^[0-9a-fA-F-]{36}$'),
  email text NOT NULL,
  full_name text NOT NULL DEFAULT '',
  phone text,
  date_of_birth_enc text CHECK (date_of_birth_enc IS NULL OR date_of_birth_enc LIKE 'enc:%'),
  national_id_enc text CHECK (national_id_enc IS NULL OR national_id_enc LIKE 'enc:%'),
  address_enc text CHECK (address_enc IS NULL OR address_enc LIKE 'enc:%'),
  profile_complete boolean NOT NULL DEFAULT false,
  -- High-water mark of the IdentityChanged aggregateVersion applied to this profile.
  identity_version bigint NOT NULL,
  version int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customers_full_name_idx ON customers (full_name, client_id);
CREATE INDEX customers_email_idx ON customers (email, client_id);
CREATE INDEX customers_created_idx ON customers (created_at, client_id);

CREATE TABLE products (
  id uuid PRIMARY KEY,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9-]{3,32}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  line text NOT NULL CHECK (line IN ('auto', 'home', 'travel', 'life', 'health')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
  currency text NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  base_premium_minor integer NOT NULL DEFAULT 0 CHECK (base_premium_minor >= 0),
  min_premium_minor integer NOT NULL DEFAULT 0 CHECK (min_premium_minor >= 0),
  term_months integer NOT NULL DEFAULT 12 CHECK (term_months BETWEEN 1 AND 60),
  rating_inputs jsonb NOT NULL DEFAULT '[]'::jsonb,
  pricing_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  coverages jsonb NOT NULL DEFAULT '[]'::jsonb,
  pricing_version integer NOT NULL DEFAULT 1 CHECK (pricing_version >= 1),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  retired_at timestamptz,
  CHECK (status <> 'retired' OR retired_at IS NOT NULL),
  CHECK (status = 'draft' OR published_at IS NOT NULL)
);
CREATE UNIQUE INDEX products_code_uq ON products (code);
CREATE INDEX products_status_line_idx ON products (status, line);
