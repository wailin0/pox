-- Development bootstrap: the application role must not own tables and must not bypass RLS.
-- Migrations are run with MIGRATION_DATABASE_URL (pos_owner). See DATABASE_SCHEMA.md §12.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pos_owner') THEN
    CREATE ROLE pos_owner LOGIN PASSWORD 'pos_owner' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pos_app') THEN
    CREATE ROLE pos_app LOGIN PASSWORD 'pos_app' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

GRANT CONNECT, CREATE ON DATABASE pos TO pos_owner;
GRANT CONNECT ON DATABASE pos TO pos_app;
ALTER DATABASE pos OWNER TO pos_owner;
ALTER SCHEMA public OWNER TO pos_owner;
GRANT USAGE ON SCHEMA public TO pos_app;

-- Tables and sequences created later by migrations (run as pos_owner) are usable by the
-- runtime role. The baseline migration revokes UPDATE/DELETE on audit_logs (ADR-54).
ALTER DEFAULT PRIVILEGES FOR ROLE pos_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pos_app;
ALTER DEFAULT PRIVILEGES FOR ROLE pos_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO pos_app;
