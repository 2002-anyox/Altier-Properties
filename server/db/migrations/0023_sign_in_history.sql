/* ------------------------------------------------------------------ *
 * Who signed in, when, and on what.
 *
 * A session row is a key: it goes when somebody signs out, and expired
 * ones are swept away, so it cannot answer "who was in here last month".
 * This keeps one row per sign-in, written beside the session and never
 * removed with it.
 *
 * The name, address and role are copied rather than looked up. Somebody
 * removed from the workspace is out of reach of a join, and theirs are
 * the sign-ins an owner is most likely to be asking about.
 *
 * An owner reads their own workspace's rows. Nobody signed in can write
 * one: the server does that before it takes up anybody's role.
 * ------------------------------------------------------------------ */

CREATE TABLE "sign_ins" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
	"profile_id" text REFERENCES "profiles"("id") ON DELETE SET NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"role" "role" NOT NULL,
	"method" text,
	"user_agent" text,
	"signed_in_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX "sign_ins_recent_idx" ON "sign_ins" USING btree ("organization_id", "signed_in_at", "id");--> statement-breakpoint
CREATE INDEX "sign_ins_profile_idx" ON "sign_ins" USING btree ("profile_id");--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "sign_in_id" text REFERENCES "sign_ins"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX "sessions_sign_in_idx" ON "sessions" USING btree ("sign_in_id");--> statement-breakpoint

-- What is still on record becomes the start of the history. The session's
-- own hash is not carried over, only a hash of it.
INSERT INTO "sign_ins" (id, organization_id, profile_id, name, email, role, user_agent, signed_in_at, last_seen_at, expires_at)
SELECT 'si-' || md5(s.token_hash), s.organization_id, p.id, p.name, p.email, m.role,
       s.user_agent, s.created_at, s.last_seen_at, s.expires_at
FROM "sessions" s
JOIN "profiles" p ON p.id = s.profile_id
JOIN "organization_members" m ON m.profile_id = s.profile_id AND m.organization_id = s.organization_id;--> statement-breakpoint
UPDATE "sessions" s SET sign_in_id = i.id FROM "sign_ins" i WHERE i.id = 'si-' || md5(s.token_hash);--> statement-breakpoint

ALTER TABLE "sign_ins" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sign_ins" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "sign_ins_owner_reads" ON "sign_ins" FOR SELECT TO altier_app
  USING ((SELECT altier_is_super_admin())
    OR (organization_id = (SELECT altier_org()) AND (SELECT altier_role()) = 'owner'));--> statement-breakpoint
REVOKE ALL ON "sign_ins" FROM altier_app;--> statement-breakpoint
GRANT SELECT ON "sign_ins" TO altier_app;--> statement-breakpoint

-- Sessions end in half a dozen places. Following them here means none of
-- those has to remember to say so.
CREATE FUNCTION altier_follow_session() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    UPDATE sign_ins SET last_seen_at = NEW.last_seen_at WHERE id = NEW.sign_in_id;
  ELSIF OLD.expires_at > now() THEN
    UPDATE sign_ins SET ended_at = now() WHERE id = OLD.sign_in_id;
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER sessions_seen AFTER UPDATE OF last_seen_at ON "sessions"
  FOR EACH ROW EXECUTE FUNCTION altier_follow_session();--> statement-breakpoint
CREATE TRIGGER sessions_ended AFTER DELETE ON "sessions"
  FOR EACH ROW EXECUTE FUNCTION altier_follow_session();--> statement-breakpoint

-- Removing somebody was meant to end their sessions here and did not: the
-- delete ran as the person removing them, who can reach only their own.
CREATE FUNCTION altier_end_member_sessions() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM sessions WHERE profile_id = OLD.profile_id AND organization_id = OLD.organization_id;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER organization_members_removed AFTER DELETE ON "organization_members"
  FOR EACH ROW EXECUTE FUNCTION altier_end_member_sessions();--> statement-breakpoint

REVOKE ALL ON FUNCTION altier_follow_session(), altier_end_member_sessions() FROM PUBLIC;--> statement-breakpoint
DO $$
DECLARE outsider text;
BEGIN
  FOR outsider IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON TABLE sign_ins FROM %I', outsider);
    EXECUTE format('REVOKE ALL ON FUNCTION altier_follow_session(), altier_end_member_sessions() FROM %I', outsider);
  END LOOP;
END $$;
