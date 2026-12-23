-- Asks who is reading once per query, not once per row.
--
-- Every policy called altier_org(), altier_role() and the rest for each row
-- it looked at, and altier_may_see_property() did several lookups more. On a
-- workspace with a few hundred charges that was most of a page load. The
-- rules are unchanged: a function call inside its own SELECT is worked out
-- once and reused, and "may this person see this property" becomes "is it in
-- the list of properties this person has".

CREATE OR REPLACE FUNCTION altier_sees_all_properties() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(altier_is_super_admin() OR altier_role() IN ('owner', 'accountant'), false)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION altier_my_properties() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT mp.property_id FROM member_properties mp
  WHERE (SELECT altier_role()) IN ('manager', 'staff') AND mp.member_id = (SELECT altier_member())
  UNION
  SELECT b.property_id FROM bookings b
  WHERE (SELECT altier_role()) = 'tenant' AND b.client_id = (SELECT altier_tenant_client())
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION altier_my_linked_clients() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT cp.client_id FROM client_properties cp
  WHERE (SELECT altier_sees_all_properties()) OR cp.property_id IN (SELECT altier_my_properties())
$$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION altier_sees_all_properties(), altier_my_properties(), altier_my_linked_clients() TO altier_app;
--> statement-breakpoint
ALTER POLICY bookings_isolation ON bookings USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND CASE WHEN (SELECT altier_is_tenant()) THEN (client_id = (SELECT altier_tenant_client())) ELSE ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties())) END)));
--> statement-breakpoint
ALTER POLICY bookings_not_by_tenant_d ON bookings USING (COALESCE((NOT (SELECT altier_is_tenant())), true));
--> statement-breakpoint
ALTER POLICY bookings_not_by_tenant_u ON bookings USING (COALESCE((NOT (SELECT altier_is_tenant())), true));
--> statement-breakpoint
ALTER POLICY client_documents_isolation ON client_documents USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND (client_id IN (SELECT c.id FROM clients c)))));
--> statement-breakpoint
ALTER POLICY client_documents_not_by_tenant_d ON client_documents USING (COALESCE((NOT (SELECT altier_is_tenant())), true));
--> statement-breakpoint
ALTER POLICY client_documents_not_by_tenant_u ON client_documents USING (COALESCE((NOT (SELECT altier_is_tenant())), true));
--> statement-breakpoint
ALTER POLICY client_properties_read ON client_properties USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND (client_id IN (SELECT c.id FROM clients c)) AND ((SELECT altier_is_tenant()) OR ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties()))))));
--> statement-breakpoint
ALTER POLICY client_properties_remove ON client_properties USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND (NOT (SELECT altier_is_tenant())) AND altier_client_in_org(client_id) AND ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties())))));
--> statement-breakpoint
ALTER POLICY clients_change ON clients USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND CASE WHEN ((SELECT altier_role()) = ANY (ARRAY['owner'::text, 'accountant'::text])) THEN true WHEN ((SELECT altier_role()) = 'tenant'::text) THEN false ELSE ((id IN (SELECT b.client_id FROM bookings b WHERE ((SELECT altier_sees_all_properties()) OR b.property_id IN (SELECT altier_my_properties())))) OR id IN (SELECT altier_my_linked_clients())) END)));
--> statement-breakpoint
ALTER POLICY clients_read ON clients USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND CASE WHEN ((SELECT altier_role()) = ANY (ARRAY['owner'::text, 'accountant'::text])) THEN true WHEN ((SELECT altier_role()) = 'tenant'::text) THEN (id = (SELECT altier_tenant_client())) ELSE ((id IN (SELECT b.client_id FROM bookings b WHERE ((SELECT altier_sees_all_properties()) OR b.property_id IN (SELECT altier_my_properties())))) OR id IN (SELECT altier_my_linked_clients())) END)));
--> statement-breakpoint
ALTER POLICY clients_remove ON clients USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND CASE WHEN ((SELECT altier_role()) = ANY (ARRAY['owner'::text, 'accountant'::text])) THEN true WHEN ((SELECT altier_role()) = 'tenant'::text) THEN false ELSE ((id IN (SELECT b.client_id FROM bookings b WHERE ((SELECT altier_sees_all_properties()) OR b.property_id IN (SELECT altier_my_properties())))) OR id IN (SELECT altier_my_linked_clients())) END)));
--> statement-breakpoint
ALTER POLICY communications_isolation ON communications USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND (client_id IN (SELECT c.id FROM clients c)))));
--> statement-breakpoint
ALTER POLICY document_files_read ON document_files USING (((organization_id = (SELECT altier_org())) AND ((property_document_id IN ( SELECT property_documents.id FROM property_documents)) OR (client_document_id IN ( SELECT client_documents.id FROM client_documents)))));
--> statement-breakpoint
ALTER POLICY document_files_remove ON document_files USING (((organization_id = (SELECT altier_org())) AND (NOT (SELECT altier_is_tenant())) AND ((property_document_id IN ( SELECT property_documents.id FROM property_documents)) OR (client_document_id IN ( SELECT client_documents.id FROM client_documents)))));
--> statement-breakpoint
ALTER POLICY expenses_isolation ON expenses USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND (NOT (SELECT altier_is_tenant())) AND ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties())))));
--> statement-breakpoint
ALTER POLICY identities_isolation ON identities USING (((SELECT altier_is_super_admin()) OR (profile_id = (SELECT altier_profile()))));
--> statement-breakpoint
ALTER POLICY invitation_properties_isolation ON invitation_properties USING (((SELECT altier_is_super_admin()) OR (EXISTS ( SELECT 1 FROM invitations p WHERE ((p.id = invitation_properties.invitation_id) AND (p.organization_id = (SELECT altier_org())))))));
--> statement-breakpoint
ALTER POLICY invitations_isolation ON invitations USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND (NOT (SELECT altier_is_tenant())))));
--> statement-breakpoint
ALTER POLICY invoices_isolation ON invoices USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND CASE WHEN (SELECT altier_is_tenant()) THEN (client_id = (SELECT altier_tenant_client())) ELSE ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties())) END)));
--> statement-breakpoint
ALTER POLICY invoices_not_by_tenant_d ON invoices USING (COALESCE((NOT (SELECT altier_is_tenant())), true));
--> statement-breakpoint
ALTER POLICY invoices_not_by_tenant_u ON invoices USING (COALESCE((NOT (SELECT altier_is_tenant())), true));
--> statement-breakpoint
ALTER POLICY maintenance_events_isolation ON maintenance_events USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND (NOT (SELECT altier_is_tenant())))));
--> statement-breakpoint
ALTER POLICY maintenance_requests_isolation ON maintenance_requests USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties())) AND (NOT (SELECT altier_is_tenant())))));
--> statement-breakpoint
ALTER POLICY maintenance_requests_tenant_read ON maintenance_requests USING (((organization_id = (SELECT altier_org())) AND (SELECT altier_is_tenant()) AND (client_id = (SELECT altier_tenant_client()))));
--> statement-breakpoint
ALTER POLICY member_properties_isolation ON member_properties USING (((SELECT altier_is_super_admin()) OR ((NOT (SELECT altier_is_tenant())) AND (EXISTS ( SELECT 1 FROM organization_members p WHERE ((p.id = member_properties.member_id) AND (p.organization_id = (SELECT altier_org()))))) AND (EXISTS ( SELECT 1 FROM properties q WHERE ((q.id = member_properties.property_id) AND (q.organization_id = (SELECT altier_org()))))))));
--> statement-breakpoint
ALTER POLICY notification_reads_isolation ON notification_reads USING (((organization_id = (SELECT altier_org())) AND (member_id = (SELECT altier_member()))));
--> statement-breakpoint
ALTER POLICY occupancy_spells_isolation ON occupancy_spells USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties())) AND (NOT (SELECT altier_is_tenant())))));
--> statement-breakpoint
ALTER POLICY organization_members_isolation ON organization_members USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND ((NOT (SELECT altier_is_tenant())) OR (profile_id = (SELECT altier_profile()))))));
--> statement-breakpoint
ALTER POLICY organizations_change ON organizations USING (((id = (SELECT altier_org())) AND ((SELECT altier_role()) = 'owner'::text)));
--> statement-breakpoint
ALTER POLICY organizations_read ON organizations USING (((SELECT altier_is_super_admin()) OR (id = (SELECT altier_org()))));
--> statement-breakpoint
ALTER POLICY payments_change ON payments USING (((organization_id = (SELECT altier_org())) AND (NOT (SELECT altier_is_tenant())) AND (invoice_id IN ( SELECT invoices.id FROM invoices))));
--> statement-breakpoint
ALTER POLICY payments_read ON payments USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND (invoice_id IN ( SELECT invoices.id FROM invoices)))));
--> statement-breakpoint
ALTER POLICY profiles_isolation ON profiles USING (((SELECT altier_is_super_admin()) OR (id = (SELECT altier_profile())) OR (EXISTS ( SELECT 1 FROM organization_members om WHERE ((om.profile_id = profiles.id) AND (om.organization_id = (SELECT altier_org())))))));
--> statement-breakpoint
ALTER POLICY profiles_not_used_elsewhere ON profiles USING (altier_only_here(id));
--> statement-breakpoint
ALTER POLICY properties_change ON properties USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND ((SELECT altier_sees_all_properties()) OR id IN (SELECT altier_my_properties())))));
--> statement-breakpoint
ALTER POLICY properties_read ON properties USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND ((SELECT altier_sees_all_properties()) OR id IN (SELECT altier_my_properties())))));
--> statement-breakpoint
ALTER POLICY properties_remove ON properties USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND ((SELECT altier_sees_all_properties()) OR id IN (SELECT altier_my_properties())))));
--> statement-breakpoint
ALTER POLICY property_amenities_isolation ON property_amenities USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties())))));
--> statement-breakpoint
ALTER POLICY property_documents_isolation ON property_documents USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties())) AND (NOT (SELECT altier_is_tenant())))));
--> statement-breakpoint
ALTER POLICY property_maintenance_notes_isolation ON property_maintenance_notes USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND ((SELECT altier_sees_all_properties()) OR property_id IN (SELECT altier_my_properties())) AND (NOT (SELECT altier_is_tenant())))));
--> statement-breakpoint
ALTER POLICY reminder_settings_isolation ON reminder_settings USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND (NOT (SELECT altier_is_tenant())))));
--> statement-breakpoint
ALTER POLICY role_permissions_isolation ON role_permissions USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND (NOT (SELECT altier_is_tenant())))));
--> statement-breakpoint
ALTER POLICY sessions_isolation ON sessions USING (((SELECT altier_is_super_admin()) OR (profile_id = (SELECT altier_profile()))));
--> statement-breakpoint
ALTER POLICY subscriptions_isolation ON subscriptions USING (((SELECT altier_is_super_admin()) OR ((organization_id = (SELECT altier_org())) AND (NOT (SELECT altier_is_tenant())))));
