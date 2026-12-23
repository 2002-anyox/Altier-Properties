-- ---------------------------------------------------------------
-- The money that moved, the papers themselves, and what a unit costs
--
-- An invoice kept one paid figure, one date and one method, so a second
-- part payment overwrote the first and there was nothing to print a
-- receipt from. Documents were a name and a size with no file behind
-- them. And nothing recorded what a landlord spends on a unit, who owns
-- it, or what the manager keeps for running it, so there was no way to
-- draw up the statement an agency owes its landlords every month.
-- ---------------------------------------------------------------

ALTER TYPE "payment_method" ADD VALUE IF NOT EXISTS 'cheque';--> statement-breakpoint
ALTER TYPE "payment_method" ADD VALUE IF NOT EXISTS 'deposit';--> statement-breakpoint
ALTER TYPE "payment_method" ADD VALUE IF NOT EXISTS 'credit';--> statement-breakpoint
ALTER TYPE "document_category" ADD VALUE IF NOT EXISTS 'other';--> statement-breakpoint

-- ------------------------------ payments -----------------------------
-- One row per movement of money. `refund` is money handed back against a
-- deposit; a refunded credit note is a `payment` on the credit note, whose
-- type already says it points outward. A mistake is voided with a reason,
-- never deleted: the receipt was handed to somebody.
CREATE TABLE "payments" (
  "id" text PRIMARY KEY,
  "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "invoice_id" text NOT NULL REFERENCES "invoices"("id") ON DELETE CASCADE,
  "kind" text NOT NULL DEFAULT 'payment',
  "number" text NOT NULL,
  "amount" bigint NOT NULL,
  "method" "payment_method" NOT NULL,
  "provider" text NOT NULL DEFAULT '',
  "reference" text NOT NULL DEFAULT '',
  "note" text NOT NULL DEFAULT '',
  "paid_on" date NOT NULL,
  "recorded_by" text NOT NULL DEFAULT '',
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "voided_at" timestamp with time zone,
  "voided_by" text NOT NULL DEFAULT '',
  "void_reason" text NOT NULL DEFAULT '',
  CONSTRAINT "payments_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "payments_kind_known" CHECK ("kind" IN ('payment', 'refund'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "payments_number_per_org" ON "payments" ("organization_id", "number");--> statement-breakpoint
CREATE INDEX "payments_invoice_idx" ON "payments" ("invoice_id");--> statement-breakpoint

-- What was already recorded becomes the first entry against each charge.
INSERT INTO "payments" ("id", "organization_id", "invoice_id", "kind", "number", "amount", "method", "paid_on", "recorded_by")
SELECT 'pay-' || i.id, i.organization_id, i.id, 'payment',
       CASE WHEN i.type = 'credit_note' THEN 'RFD-' ELSE 'RCT-' END
         || lpad((row_number() OVER (
              PARTITION BY i.organization_id, (i.type = 'credit_note') ORDER BY i.paid_on, i.number))::text, 5, '0'),
       i.paid_amount, coalesce(i.method, 'bank_transfer'), i.paid_on, 'Brought forward'
FROM "invoices" i
WHERE i.paid_amount > 0 AND i.paid_on IS NOT NULL;--> statement-breakpoint

ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Whoever may see the charge may see what was paid on it: the invoices
-- policy answers for both, by property for staff and by name for a tenant.
CREATE POLICY "payments_read" ON "payments" FOR SELECT TO altier_app
  USING (altier_is_super_admin() OR (organization_id = altier_org()
    AND invoice_id IN (SELECT id FROM invoices)));--> statement-breakpoint
CREATE POLICY "payments_create" ON "payments" FOR INSERT TO altier_app
  WITH CHECK (organization_id = altier_org() AND NOT altier_is_tenant()
    AND invoice_id IN (SELECT id FROM invoices));--> statement-breakpoint
CREATE POLICY "payments_change" ON "payments" FOR UPDATE TO altier_app
  USING (organization_id = altier_org() AND NOT altier_is_tenant()
    AND invoice_id IN (SELECT id FROM invoices))
  WITH CHECK (organization_id = altier_org() AND NOT altier_is_tenant()
    AND invoice_id IN (SELECT id FROM invoices));--> statement-breakpoint
-- No policy for DELETE, so nobody can: a receipt is voided, not erased.

-- ------------------------------ files --------------------------------
-- The bytes, apart from the row that describes them, so listing documents
-- never reads a megabyte of PDF. Each file belongs to exactly one record,
-- and who may read it is whatever that record's own policy says.
CREATE TABLE "document_files" (
  "id" text PRIMARY KEY,
  "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "property_document_id" text UNIQUE REFERENCES "property_documents"("id") ON DELETE CASCADE,
  "client_document_id" text UNIQUE REFERENCES "client_documents"("id") ON DELETE CASCADE,
  "mime" text NOT NULL,
  "content" bytea NOT NULL,
  CONSTRAINT "document_files_one_parent"
    CHECK (("property_document_id" IS NULL) <> ("client_document_id" IS NULL)),
  CONSTRAINT "document_files_size" CHECK (octet_length("content") BETWEEN 1 AND 4194304)
);--> statement-breakpoint
CREATE INDEX "document_files_org_idx" ON "document_files" ("organization_id");--> statement-breakpoint
ALTER TABLE "document_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "document_files_read" ON "document_files" FOR SELECT TO altier_app
  USING (organization_id = altier_org() AND (
    property_document_id IN (SELECT id FROM property_documents)
    OR client_document_id IN (SELECT id FROM client_documents)));--> statement-breakpoint
CREATE POLICY "document_files_create" ON "document_files" FOR INSERT TO altier_app
  WITH CHECK (organization_id = altier_org() AND NOT altier_is_tenant() AND (
    property_document_id IN (SELECT id FROM property_documents)
    OR client_document_id IN (SELECT id FROM client_documents)));--> statement-breakpoint
CREATE POLICY "document_files_remove" ON "document_files" FOR DELETE TO altier_app
  USING (organization_id = altier_org() AND NOT altier_is_tenant() AND (
    property_document_id IN (SELECT id FROM property_documents)
    OR client_document_id IN (SELECT id FROM client_documents)));--> statement-breakpoint

-- ----------------------------- expenses ------------------------------
CREATE TABLE "expenses" (
  "id" text PRIMARY KEY,
  "organization_id" text NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "property_id" text NOT NULL REFERENCES "properties"("id") ON DELETE CASCADE,
  "category" text NOT NULL,
  "description" text NOT NULL,
  "vendor" text NOT NULL DEFAULT '',
  "reference" text NOT NULL DEFAULT '',
  "amount" bigint NOT NULL,
  "spent_on" date NOT NULL,
  "recorded_by" text NOT NULL DEFAULT '',
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "expenses_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "expenses_category_known" CHECK ("category" IN (
    'utilities', 'security', 'cleaning', 'repairs', 'insurance', 'rates_taxes',
    'commission', 'legal', 'supplies', 'other'))
);--> statement-breakpoint
CREATE INDEX "expenses_org_idx" ON "expenses" ("organization_id", "spent_on");--> statement-breakpoint
CREATE INDEX "expenses_property_idx" ON "expenses" ("property_id");--> statement-breakpoint
ALTER TABLE "expenses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "expenses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "expenses_isolation" ON "expenses" FOR ALL TO altier_app
  USING (altier_is_super_admin() OR (organization_id = altier_org()
    AND NOT altier_is_tenant() AND altier_may_see_property(property_id)))
  WITH CHECK (organization_id = altier_org()
    AND NOT altier_is_tenant() AND altier_may_see_property(property_id));--> statement-breakpoint

-- ----------------- whose unit it is, and the manager's fee -----------
ALTER TABLE "properties" ADD COLUMN "landlord_id" text REFERENCES "clients"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "management_fee_pct" real NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_fee_range"
  CHECK ("management_fee_pct" >= 0 AND "management_fee_pct" <= 100);--> statement-breakpoint
CREATE INDEX "properties_landlord_idx" ON "properties" ("landlord_id");--> statement-breakpoint

-- ------------------------------ notice -------------------------------
ALTER TABLE "bookings" ADD COLUMN "notice_given_on" date;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "leaving_on" date;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_notice_complete"
  CHECK (("notice_given_on" IS NULL) = ("leaving_on" IS NULL)
    AND ("leaving_on" IS NULL OR "leaving_on" >= "notice_given_on"));--> statement-breakpoint

-- ----------------- what goes at the top of a receipt -----------------
ALTER TABLE "organizations" ADD COLUMN "phone" text NOT NULL DEFAULT '';--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "email" text NOT NULL DEFAULT '';--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "address" text NOT NULL DEFAULT '';--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "tin" text NOT NULL DEFAULT '';--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "payment_details" text NOT NULL DEFAULT '';--> statement-breakpoint

-- Any member could have written to the workspace's own row, a tenant
-- included. Everybody in it reads it; its owner changes it.
DROP POLICY IF EXISTS "organizations_isolation" ON "organizations";--> statement-breakpoint
CREATE POLICY "organizations_read" ON "organizations" FOR SELECT TO altier_app
  USING (altier_is_super_admin() OR id = altier_org());--> statement-breakpoint
CREATE POLICY "organizations_change" ON "organizations" FOR UPDATE TO altier_app
  USING (id = altier_org() AND altier_role() = 'owner')
  WITH CHECK (id = altier_org() AND altier_role() = 'owner');--> statement-breakpoint

-- ----------------------- repairs a tenant reports --------------------
-- 0005 closed maintenance to tenants because a job named nobody. Now one
-- can: a tenant sees and raises the jobs that carry their own record.
ALTER TABLE "maintenance_requests" ADD COLUMN "client_id" text REFERENCES "clients"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX "maintenance_client_idx" ON "maintenance_requests" ("client_id");--> statement-breakpoint
DROP POLICY IF EXISTS "maintenance_requests_isolation" ON "maintenance_requests";--> statement-breakpoint
CREATE POLICY "maintenance_requests_isolation" ON "maintenance_requests" FOR ALL TO altier_app
  USING (altier_is_super_admin() OR (organization_id = altier_org()
    AND altier_may_see_property(property_id) AND NOT altier_is_tenant()))
  WITH CHECK (altier_is_super_admin() OR (organization_id = altier_org()
    AND altier_may_see_property(property_id) AND NOT altier_is_tenant()));--> statement-breakpoint
CREATE POLICY "maintenance_requests_tenant_read" ON "maintenance_requests" FOR SELECT TO altier_app
  USING (organization_id = altier_org() AND altier_is_tenant()
    AND client_id = altier_tenant_client());--> statement-breakpoint
CREATE POLICY "maintenance_requests_tenant_report" ON "maintenance_requests" FOR INSERT TO altier_app
  WITH CHECK (organization_id = altier_org() AND altier_is_tenant()
    AND client_id = altier_tenant_client() AND altier_may_see_property(property_id)
    AND status = 'reported' AND actual_cost IS NULL AND estimated_cost = 0);--> statement-breakpoint
CREATE POLICY "maintenance_events_tenant_report" ON "maintenance_events" FOR INSERT TO altier_app
  WITH CHECK (organization_id = altier_org() AND altier_is_tenant() AND position = 0
    AND request_id IN (SELECT id FROM maintenance_requests));--> statement-breakpoint

-- --------------------- what each person has read ---------------------
-- Read by the workspace, so one person's row was another's to change.
ALTER TABLE "notification_reads" ADD COLUMN "dismissed" boolean NOT NULL DEFAULT false;--> statement-breakpoint
DROP POLICY IF EXISTS "notification_reads_isolation" ON "notification_reads";--> statement-breakpoint
CREATE POLICY "notification_reads_isolation" ON "notification_reads" FOR ALL TO altier_app
  USING (organization_id = altier_org() AND member_id = altier_member())
  WITH CHECK (organization_id = altier_org() AND member_id = altier_member());--> statement-breakpoint

-- ------------------- a tenant reads and never writes -----------------
-- The routes already refuse; this is the same rule where it cannot be
-- forgotten. Restrictive policies are ANDed with the ones above.
CREATE POLICY "bookings_not_by_tenant_c" ON "bookings" AS RESTRICTIVE FOR INSERT TO altier_app
  WITH CHECK (coalesce(NOT altier_is_tenant(), true));--> statement-breakpoint
CREATE POLICY "bookings_not_by_tenant_u" ON "bookings" AS RESTRICTIVE FOR UPDATE TO altier_app
  USING (coalesce(NOT altier_is_tenant(), true));--> statement-breakpoint
CREATE POLICY "bookings_not_by_tenant_d" ON "bookings" AS RESTRICTIVE FOR DELETE TO altier_app
  USING (coalesce(NOT altier_is_tenant(), true));--> statement-breakpoint
CREATE POLICY "invoices_not_by_tenant_c" ON "invoices" AS RESTRICTIVE FOR INSERT TO altier_app
  WITH CHECK (coalesce(NOT altier_is_tenant(), true));--> statement-breakpoint
CREATE POLICY "invoices_not_by_tenant_u" ON "invoices" AS RESTRICTIVE FOR UPDATE TO altier_app
  USING (coalesce(NOT altier_is_tenant(), true));--> statement-breakpoint
CREATE POLICY "invoices_not_by_tenant_d" ON "invoices" AS RESTRICTIVE FOR DELETE TO altier_app
  USING (coalesce(NOT altier_is_tenant(), true));--> statement-breakpoint
CREATE POLICY "client_documents_not_by_tenant_c" ON "client_documents" AS RESTRICTIVE FOR INSERT TO altier_app
  WITH CHECK (coalesce(NOT altier_is_tenant(), true));--> statement-breakpoint
CREATE POLICY "client_documents_not_by_tenant_u" ON "client_documents" AS RESTRICTIVE FOR UPDATE TO altier_app
  USING (coalesce(NOT altier_is_tenant(), true));--> statement-breakpoint
CREATE POLICY "client_documents_not_by_tenant_d" ON "client_documents" AS RESTRICTIVE FOR DELETE TO altier_app
  USING (coalesce(NOT altier_is_tenant(), true));--> statement-breakpoint

-- ----------------------- the next number to use ----------------------
-- Numbers are unique across a workspace, but a manager only sees the
-- units assigned to them — so counting up from what they could see handed
-- them a number somebody else had already used, and the save failed. This
-- looks across the whole workspace, and holds a lock to the end of the
-- transaction so two people saving at once get two numbers.
CREATE OR REPLACE FUNCTION altier_next_number(series text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  org text := altier_org();
  top bigint;
BEGIN
  IF org IS NULL OR altier_role() IS NULL THEN
    RAISE EXCEPTION 'no workspace' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext((CASE WHEN series = 'invoice' THEN 'rent:' ELSE series || ':' END) || org));
  IF series = 'invoice' THEN
    SELECT max(substring(number from '^ALT-INV-(\d{1,8})$')::bigint) INTO top FROM invoices WHERE organization_id = org;
    RETURN greatest(coalesce(top, 0), 5000) + 1;
  ELSIF series = 'booking' THEN
    SELECT max(substring(reference from '^ALT-(\d{1,8})$')::bigint) INTO top FROM bookings WHERE organization_id = org;
    RETURN greatest(coalesce(top, 0), 4000) + 1;
  ELSIF series = 'property' THEN
    SELECT max(substring(code from '^ALT-(\d{1,8})$')::bigint) INTO top FROM properties WHERE organization_id = org;
    RETURN coalesce(top, 0) + 1;
  ELSIF series = 'maintenance' THEN
    SELECT max(substring(reference from '(\d{1,8})$')::bigint) INTO top FROM maintenance_requests WHERE organization_id = org;
    RETURN greatest(coalesce(top, 0), 3399) + 1;
  ELSIF series IN ('RCT', 'RFD', 'ADJ') THEN
    SELECT max(substring(number from '(\d{1,8})$')::bigint) INTO top FROM payments
      WHERE organization_id = org AND number LIKE series || '-%';
    RETURN coalesce(top, 0) + 1;
  END IF;
  RAISE EXCEPTION 'unknown series' USING ERRCODE = '22023';
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION altier_next_number(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION altier_next_number(text) TO altier_app;--> statement-breakpoint

-- ------------------- settings that never did anything ----------------
-- Email, SMS, push, a digest and quiet hours were offered as switches
-- with nothing behind them. The columns keep a default so a workspace can
-- be created without naming them; nothing reads them any more.
ALTER TABLE "reminder_settings"
  ALTER COLUMN "channels" SET DEFAULT '{"inApp":true,"email":false,"sms":false,"push":false}'::jsonb,
  ALTER COLUMN "quiet_hours_enabled" SET DEFAULT false,
  ALTER COLUMN "quiet_hours_from" SET DEFAULT '21:00',
  ALTER COLUMN "quiet_hours_to" SET DEFAULT '07:30',
  ALTER COLUMN "digest" SET DEFAULT 'off';--> statement-breakpoint

-- Whether an id is in use anywhere, asked by the server and never told to
-- the caller: it picks a different one instead of refusing.
CREATE OR REPLACE FUNCTION altier_id_taken(kind text, wanted text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE kind
    WHEN 'p' THEN EXISTS (SELECT 1 FROM properties WHERE id = wanted)
    WHEN 'c' THEN EXISTS (SELECT 1 FROM clients WHERE id = wanted)
    WHEN 'b' THEN EXISTS (SELECT 1 FROM bookings WHERE id = wanted)
    ELSE false END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION altier_id_taken(text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION altier_id_taken(text, text) TO altier_app;--> statement-breakpoint
