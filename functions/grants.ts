// @ts-nocheck - Deno edge function
import pg from "pg";

// Requests run as the caller's role, so each role needs USAGE on the schema.
// anon and authenticated only get it while row-level security covers every
// table they were granted, so an installation that turned it off stays closed.
export const GRANTS_SQL = `
DO $$
DECLARE
  r text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('storage.grants'));

  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT USAGE ON SCHEMA storage TO service_role;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA storage TO service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA storage
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO service_role;
  END IF;

  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'authenticator') LOOP
    IF EXISTS (
      SELECT FROM pg_class c
      WHERE c.relnamespace = 'storage'::regnamespace
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND NOT c.relrowsecurity
        AND has_table_privilege(r, c.oid, 'SELECT, INSERT, UPDATE, DELETE')
    ) THEN
      RAISE WARNING 'storage: % gets no access while row-level security is off', r;
    ELSE
      EXECUTE format('GRANT USAGE ON SCHEMA storage TO %I', r);
    END IF;
  END LOOP;
END
$$`;

/** Idempotent. A failure is only logged: existing grants may already be enough. */
export async function applyGrants(connectionString: string, ssl?: unknown) {
  const client = new pg.Client({ connectionString, ssl });
  client.on("notice", (n) => console.warn("[storage]", n.message));
  try {
    await client.connect();
    await client.query(GRANTS_SQL);
  } catch (e) {
    console.error("[storage] Could not apply schema grants:", e.message);
  } finally {
    await client.end().catch(() => {});
  }
}
