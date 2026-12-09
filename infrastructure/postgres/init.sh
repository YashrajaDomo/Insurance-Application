#!/bin/sh
# Runs once, on the first start of the postgres container (docker-entrypoint-initdb.d).
# Creates one database per service, each owned by its own login role. No role can connect to another
# service's database (NFR-04). Passwords come from the container environment (.env), never from this file.
set -eu

create_db() {
  db="$1"
  password="$2"
  # psql variables (:'pw') are quoted by psql itself, so passwords cannot inject SQL.
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres -v db="$db" -v pw="$password" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'db', :'pw') \gexec
SELECT format('CREATE DATABASE %I OWNER %I', :'db', :'db') \gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'db') \gexec
SELECT format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO %I', :'db', :'db') \gexec
SQL
  # Inside the new database: only the owner role may use the public schema.
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$db" -v db="$db" <<'SQL'
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SELECT format('ALTER SCHEMA public OWNER TO %I', :'db') \gexec
SQL
  echo "created database $db"
}

create_db identity "$IDENTITY_DB_PASSWORD"
create_db customer "$CUSTOMER_DB_PASSWORD"
create_db quote_policy "$QUOTE_POLICY_DB_PASSWORD"
create_db claims "$CLAIMS_DB_PASSWORD"
create_db payments "$PAYMENTS_DB_PASSWORD"
create_db notification "$NOTIFICATION_DB_PASSWORD"
create_db agents "$AGENTS_DB_PASSWORD"

# The knowledge base (notification-document) stores embeddings with pgvector. Creating an extension needs a
# superuser, so it is done here once; the service migration's CREATE EXTENSION IF NOT EXISTS is then a no-op.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname notification -c 'CREATE EXTENSION IF NOT EXISTS vector'
