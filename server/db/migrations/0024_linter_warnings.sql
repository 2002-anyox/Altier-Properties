/* ------------------------------------------------------------------ *
 * What Supabase's security and performance linters still flagged.
 *
 * Nothing here changes who can see or do what. The functions say the
 * same thing with every name spelled out, the extension moves house, and
 * two pairs of overlapping policies become one each.
 * ------------------------------------------------------------------ */

-- 1. A function that finds its tables by search_path can be pointed at
-- somebody else's table of the same name, and most of these run with the
-- owner's rights. The path is now empty and every name carries its schema.
-- Replacing a function keeps its owner and its grants.

CREATE OR REPLACE FUNCTION public.altier_profile() RETURNS text
  LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT nullif(current_setting('altier.profile_id', true), '')
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_is_super_admin() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT p.is_super_admin FROM public.profiles p WHERE p.id = public.altier_profile()), false)
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_org() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT om.organization_id
  FROM public.organization_members om
  WHERE om.profile_id = public.altier_profile()
    AND om.organization_id = nullif(current_setting('altier.organization_id', true), '')
    AND om.status = 'active'
  LIMIT 1
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_member() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT om.id FROM public.organization_members om
  WHERE om.profile_id = public.altier_profile()
    AND om.organization_id = public.altier_org()
    AND om.status = 'active'
  LIMIT 1
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_role() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT om.role::text FROM public.organization_members om WHERE om.id = public.altier_member()
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_is_tenant() RETURNS boolean
  LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT public.altier_role() = 'tenant'
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_tenant_client() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT om.client_id FROM public.organization_members om
  WHERE om.id = public.altier_member() AND om.role = 'tenant'
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_may_see_property(pid text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN public.altier_is_super_admin() THEN true
    WHEN public.altier_role() IN ('owner', 'accountant') THEN true
    WHEN public.altier_role() IN ('manager', 'staff') THEN EXISTS (
      SELECT 1 FROM public.member_properties mp
      WHERE mp.member_id = public.altier_member() AND mp.property_id = pid)
    WHEN public.altier_role() = 'tenant' THEN EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.property_id = pid AND b.client_id = public.altier_tenant_client())
    ELSE false
  END
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_property_in_org(pid text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.properties p WHERE p.id = pid AND p.organization_id = public.altier_org())
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_client_in_org(cid text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = cid AND c.organization_id = public.altier_org())
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_client_linked_to_visible(cid text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.client_properties cp
    WHERE cp.client_id = cid AND public.altier_may_see_property(cp.property_id)
  )
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_profile_exists(p_email text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE lower(p.email) = lower(p_email))
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_create_profile(
  p_id text, p_email text, p_name text, p_phone text, p_password_hash text
) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE lower(p.email) = lower(p_email)) THEN
    RAISE EXCEPTION 'account exists' USING ERRCODE = 'unique_violation';
  END IF;
  INSERT INTO public.profiles (id, name, email, phone, password_hash, password_set_at)
  VALUES (p_id, p_name, lower(p_email), coalesce(p_phone, ''), p_password_hash,
          CASE WHEN p_password_hash IS NULL THEN NULL ELSE now() END);
  RETURN p_id;
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_claim_property(pid text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.altier_role() NOT IN ('manager', 'staff') THEN
    RETURN;
  END IF;
  IF NOT public.altier_property_in_org(pid) THEN
    RAISE EXCEPTION 'no such property here' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM public.member_properties WHERE property_id = pid)
     OR EXISTS (SELECT 1 FROM public.bookings WHERE property_id = pid) THEN
    RAISE EXCEPTION 'that property is already in use' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.member_properties (member_id, property_id)
  VALUES (public.altier_member(), pid)
  ON CONFLICT DO NOTHING;
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_guard_owner_invitation() RETURNS trigger
  LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  caller text := public.altier_role();
BEGIN
  IF caller IS NOT NULL AND caller <> 'owner' AND NEW.role = 'owner' THEN
    RAISE EXCEPTION 'only an owner can invite an owner' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_guard_ownership() RETURNS trigger
  LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  caller text := public.altier_role();
BEGIN
  IF caller IS NULL OR caller = 'owner' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.role = 'owner' THEN
    RAISE EXCEPTION 'only an owner can change an owner' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.role = 'owner' THEN
    RAISE EXCEPTION 'only an owner can make an owner' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.id = public.altier_member() AND NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'only an owner can change their own role' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.altier_guard_permission_matrix() RETURNS trigger
  LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  caller text := public.altier_role();
BEGIN
  IF caller IS NOT NULL AND caller <> 'owner' THEN
    RAISE EXCEPTION 'only an owner can change what roles reach' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;--> statement-breakpoint

-- 2. btree_gist leaves the schema the web API publishes. The rule that a
-- unit has one tenancy at a time is tied to the extension itself and not
-- to where it lives, so it carries on, index and all.
--
-- Supabase lets the project's own user do this. A host that keeps the
-- extension's parts to itself refuses, and there it stays where it is:
-- untidy, and no reason to stop an upgrade.
CREATE SCHEMA IF NOT EXISTS extensions;--> statement-breakpoint
DO $$
BEGIN
  ALTER EXTENSION btree_gist SET SCHEMA extensions;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE WARNING 'btree_gist stays in the public schema: %', SQLERRM;
END $$;--> statement-breakpoint

-- 3. One policy per table and action.
--
-- A job's timeline: the check on a new row now holds both cases, staff and
-- the tenant's first entry. Changing an entry still needs the USING half,
-- which no tenant passes.
DROP POLICY "maintenance_events_tenant_report" ON "maintenance_events";--> statement-breakpoint
ALTER POLICY "maintenance_events_isolation" ON "maintenance_events"
  WITH CHECK (
    altier_is_super_admin()
    OR (organization_id = altier_org() AND NOT altier_is_tenant())
    OR (organization_id = altier_org() AND altier_is_tenant() AND "position" = 0
        AND request_id IN (SELECT id FROM maintenance_requests)));--> statement-breakpoint

-- A job: a tenant reads their own and reports new ones, and changes or
-- removes none. So reading and reporting are widened on their own, and
-- updating and deleting keep the staff rule.
DROP POLICY "maintenance_requests_isolation" ON "maintenance_requests";--> statement-breakpoint
DROP POLICY "maintenance_requests_tenant_read" ON "maintenance_requests";--> statement-breakpoint
DROP POLICY "maintenance_requests_tenant_report" ON "maintenance_requests";--> statement-breakpoint
CREATE POLICY "maintenance_requests_read" ON "maintenance_requests" FOR SELECT TO altier_app
  USING ((SELECT altier_is_super_admin())
    OR (organization_id = (SELECT altier_org()) AND NOT (SELECT altier_is_tenant())
        AND ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties())))
    OR (organization_id = (SELECT altier_org()) AND (SELECT altier_is_tenant())
        AND client_id = (SELECT altier_tenant_client())));--> statement-breakpoint
CREATE POLICY "maintenance_requests_report" ON "maintenance_requests" FOR INSERT TO altier_app
  WITH CHECK (altier_is_super_admin()
    OR (organization_id = altier_org() AND altier_may_see_property(property_id) AND NOT altier_is_tenant())
    OR (organization_id = altier_org() AND altier_may_see_property(property_id) AND altier_is_tenant()
        AND client_id = altier_tenant_client() AND status = 'reported'
        AND actual_cost IS NULL AND estimated_cost = 0));--> statement-breakpoint
CREATE POLICY "maintenance_requests_change" ON "maintenance_requests" FOR UPDATE TO altier_app
  USING ((SELECT altier_is_super_admin())
    OR (organization_id = (SELECT altier_org()) AND NOT (SELECT altier_is_tenant())
        AND ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties()))))
  WITH CHECK (altier_is_super_admin()
    OR (organization_id = altier_org() AND altier_may_see_property(property_id) AND NOT altier_is_tenant()));--> statement-breakpoint
CREATE POLICY "maintenance_requests_remove" ON "maintenance_requests" FOR DELETE TO altier_app
  USING ((SELECT altier_is_super_admin())
    OR (organization_id = (SELECT altier_org()) AND NOT (SELECT altier_is_tenant())
        AND ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties()))));
