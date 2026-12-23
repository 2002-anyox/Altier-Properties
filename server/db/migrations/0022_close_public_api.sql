-- Closes the side door a hosted Postgres opens by itself.
--
-- Supabase publishes the public schema over the web and grants everything
-- in it to two roles, `anon` and `authenticated`. The app never uses that.
-- Every business table is behind row-level security and answers those roles
-- with nothing, but two things were not covered: `oauth_states`, which had
-- no row-level security, and the altier_* functions, which run with the
-- owner's rights. Revoking from PUBLIC, as earlier migrations did, does not
-- remove a grant made to a role by name.
--
-- Row-level security is on and not forced, as for signup_attempts: only the
-- owning role touches this table, before anybody has signed in.

ALTER TABLE "oauth_states" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
DECLARE
  outsider text;
  fn record;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature, p.prorettype = 'trigger'::regtype AS is_trigger
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'altier\_%'
  LOOP
    -- The app's own role had some of these only through PUBLIC, so it is
    -- given them by name first. A trigger needs no grant to fire.
    IF NOT fn.is_trigger THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO altier_app', fn.signature);
    END IF;
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn.signature);
  END LOOP;

  -- Neither role exists on a Postgres that is not Supabase's.
  FOR outsider IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON TABLE oauth_states FROM %I', outsider);
    FOR fn IN
      SELECT p.oid::regprocedure AS signature
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'altier\_%'
    LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', fn.signature, outsider);
    END LOOP;
  END LOOP;
END $$;
