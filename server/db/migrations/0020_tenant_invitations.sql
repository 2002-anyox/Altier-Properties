/* ------------------------------------------------------------------ *
 * A tenant can be sent a link, like anybody else.
 *
 * Opening the portal meant making a new account at the tenant's address
 * and telling them its password. An address that already had an account
 * could go no further. An invitation is accepted by whoever owns the
 * address, so it works either way, and nobody else learns the password.
 *
 * The invitation names the client it is for, and goes when they do.
 * ------------------------------------------------------------------ */

ALTER TABLE "invitations" ADD COLUMN "client_id" text REFERENCES "clients"("id") ON DELETE CASCADE;--> statement-breakpoint
UPDATE "invitations" SET status = 'revoked' WHERE role = 'tenant' AND status = 'pending';--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_tenant_link"
  CHECK ((role = 'tenant') = (client_id IS NOT NULL)) NOT VALID;--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_one_open_per_client" ON "invitations" ("client_id") WHERE status = 'pending';--> statement-breakpoint

/* ------------------------------------------------------------------ *
 * Closing a login must not close somebody's other work.
 *
 * Whether an account is used anywhere else was asked as the caller, who
 * sees only their own workspace, so the answer was always no and the
 * account was deleted. For a tenant who also runs a workspace of their
 * own, that took their sign-in with it. The question is asked unscoped
 * here, answers yes or no, and the table refuses the delete by itself.
 * ------------------------------------------------------------------ */

CREATE OR REPLACE FUNCTION altier_only_here(p_profile text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT NOT EXISTS (SELECT 1 FROM organization_members WHERE profile_id = p_profile AND organization_id IS DISTINCT FROM altier_org())
     AND NOT EXISTS (SELECT 1 FROM identities WHERE profile_id = p_profile)
     AND NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_profile AND is_super_admin)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION altier_only_here(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION altier_only_here(text) TO altier_app;--> statement-breakpoint
CREATE POLICY "profiles_not_used_elsewhere" ON "profiles" AS RESTRICTIVE FOR DELETE TO altier_app
  USING (altier_only_here(id));--> statement-breakpoint
