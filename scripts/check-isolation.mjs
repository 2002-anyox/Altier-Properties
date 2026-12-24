/* ------------------------------------------------------------------ *
 * One workspace cannot see another's records
 *
 * Not a test of the API's WHERE clauses — a test of what the database
 * permits when the API is wrong. It connects as the application role,
 * claims to be various people, and counts what comes back. A query with
 * no filter at all must still return only one workspace's rows.
 *
 * The claim itself is deliberately hostile: one case asks the database
 * for a workspace the session has no membership in, which is what a
 * confused-deputy bug in the API would look like.
 *
 *   npm run check:isolation
 * ------------------------------------------------------------------ */

import pg from 'pg'

const URL_ = process.env.DATABASE_URL
if (!URL_) {
  console.error('check:isolation needs DATABASE_URL pointing at a Postgres it may wipe.')
  process.exit(1)
}

let failures = 0
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const client = new pg.Client({ connectionString: URL_ })
await client.connect()

/* Seeding is a separate step, and running this against a database that
   has not had one is an easy mistake to make. Say so plainly rather than
   failing four queries later on a table that is not there. */
const { rows: ready } = await client.query(
  `select to_regclass('public.organization_members') is not null as ok`)
if (!ready[0].ok) {
  console.error('check:isolation needs a migrated, seeded database — run npm run db:seed first.')
  process.exit(1)
}

/** Counts every business table as one person, in one claimed workspace. */
async function as(profileId, organizationId) {
  await client.query('BEGIN')
  try {
    await client.query('SET LOCAL ROLE altier_app')
    await client.query(`SET LOCAL altier.profile_id = '${profileId}'`)
    await client.query(`SET LOCAL altier.organization_id = '${organizationId}'`)
    const counts = {}
    /* Deliberately includes tables guarded only by the workspace check.
       The property-linked ones are additionally protected by the role
       functions, so probing those alone would pass even if the workspace
       check were replaced by one that believed whatever it was told. */
    for (const t of ['properties', 'clients', 'bookings', 'invoices', 'maintenance_requests',
                     'subscriptions', 'invitations', 'reminder_settings', 'organizations',
                     'payments', 'expenses', 'document_files']) {
      const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${t}`)
      counts[t] = rows[0].n
    }
    return counts
  } finally {
    await client.query('ROLLBACK')
  }
}

/** The same claim as `as`, over whichever tables the caller names. */
async function asTables(profileId, organizationId, tables) {
  await client.query('BEGIN')
  try {
    await client.query('SET LOCAL ROLE altier_app')
    await client.query(`SELECT set_config('altier.profile_id', $1, true)`, [profileId])
    await client.query(`SELECT set_config('altier.organization_id', $1, true)`, [organizationId])
    const counts = {}
    for (const t of tables) {
      const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${t}`)
      counts[t] = rows[0].n
    }
    return counts
  } finally {
    await client.query('ROLLBACK')
  }
}

const one = async (sql) => (await client.query(sql)).rows[0]

/* ------------------------------- fixture --------------------------- *
 * A second workspace, because isolation is not observable with one.
 * Built here rather than by hand so the check runs anywhere the seeder
 * has run, and re-running it is harmless.
 *
 * It also assigns three properties to a staff member, which is what makes
 * the narrower role rules visible: without an assignment, "sees only what
 * they were assigned" and "sees nothing" look the same.
 * ------------------------------------------------------------------- */
async function fixture() {
  await client.query(`
    INSERT INTO organizations (id, name, slug) VALUES
      ('org-rival', 'Rival Holdings', 'rival') ON CONFLICT DO NOTHING`)
  await client.query(`
    INSERT INTO subscriptions (organization_id, plan, status, seat_limit) VALUES
      ('org-rival', 'starter', 'active', 3) ON CONFLICT DO NOTHING`)
  await client.query(`
    INSERT INTO profiles (id, name, email) VALUES
      ('pr-rival-owner', 'Rival Owner', 'owner@rival.example') ON CONFLICT DO NOTHING`)
  await client.query(`
    INSERT INTO organization_members (id, organization_id, profile_id, role, title, status, since)
    VALUES ('om-rival-owner', 'org-rival', 'pr-rival-owner', 'owner', 'Owner', 'active', CURRENT_DATE)
    ON CONFLICT DO NOTHING`)
  await client.query(`
    INSERT INTO properties (
      id, organization_id, code, name, type, mode, status, address_line1, district,
      city, country, map_x, map_y, bedrooms, bathrooms, size_sqm, price, manager_id,
      rating, acquired_on, yield_pct, notes, photo_seed)
    VALUES (
      'p-rival-01', 'org-rival', 'RIV-01', 'Rival House', 'villa', 'long_term', 'occupied',
      '1 Rival Road', 'Nakasero', 'Kampala', 'Uganda', 40, 40, 3, 2, 180, 4000000,
      'om-rival-owner', 4.5, CURRENT_DATE, 7.5, '', 1)
    ON CONFLICT DO NOTHING`)

  /* A tenant portal login, for the client with the most on file — the
     one with the most to leak if the policies are wrong. */
  const renter = await one(`SELECT c.id, c.email, c.name, om.organization_id AS org
    FROM clients c
    JOIN bookings b ON b.client_id = c.id
    JOIN organization_members om ON om.organization_id = c.organization_id
    WHERE c.organization_id <> 'org-rival' AND c.email <> ''
    GROUP BY c.id, c.email, c.name, om.organization_id
    ORDER BY count(*) DESC LIMIT 1`)
  if (renter) {
    await client.query(
      `INSERT INTO profiles (id, name, email) VALUES ('pr-portal-check', $1, $2)
       ON CONFLICT DO NOTHING`, [renter.name, `portal-check+${renter.email}`])
    await client.query(
      `INSERT INTO organization_members
         (id, organization_id, profile_id, role, title, status, since, client_id)
       VALUES ('om-portal-check', $1, 'pr-portal-check', 'tenant', 'Tenant portal',
               'active', CURRENT_DATE, $2)
       ON CONFLICT DO NOTHING`, [renter.org, renter.id])
  }

  /* Three properties for a staff member of the seeded workspace. */
  const staff = await one(`SELECT om.id FROM organization_members om
    WHERE om.role = 'staff' AND om.organization_id <> 'org-rival' LIMIT 1`)
  if (staff) {
    await client.query(`
      INSERT INTO member_properties (member_id, property_id)
      SELECT $1, p.id FROM properties p
      WHERE p.organization_id <> 'org-rival' ORDER BY p.id LIMIT 3
      ON CONFLICT DO NOTHING`, [staff.id])
  }
}
await fixture()
await client.query(`
  INSERT INTO expenses (id, organization_id, property_id, category, description, amount, spent_on, recorded_by)
  SELECT 'x-iso-' || organization_id, organization_id, min(id), 'other', 'check', 1, CURRENT_DATE, 'x'
  FROM properties GROUP BY organization_id ON CONFLICT DO NOTHING`)
await client.query(`
  INSERT INTO document_files (id, organization_id, property_document_id, mime, content)
  SELECT 'f-iso', organization_id, id, 'application/pdf', '\\x25504446'
  FROM property_documents ORDER BY id LIMIT 1 ON CONFLICT DO NOTHING`)

const total = await one('SELECT count(*)::int AS n FROM properties')
const home = await one(`SELECT om.profile_id AS p, om.organization_id AS o
  FROM organization_members om WHERE om.role = 'owner'
  AND om.organization_id <> 'org-rival' LIMIT 1`)
const rival = await one(`SELECT om.profile_id AS p, om.organization_id AS o
  FROM organization_members om WHERE om.organization_id = 'org-rival' LIMIT 1`)

if (!home || !rival) {
  console.error('needs two workspaces; run the isolation fixture first')
  process.exit(1)
}

console.log(`\nthe database holds ${total.n} properties across every workspace\n`)

const mine = await as(home.p, home.o)
const theirs = await as(rival.p, rival.o)
const trespass = await as(home.p, rival.o)
const nobody = await as('', home.o)

check('an owner sees their own workspace', mine.properties > 0, `${mine.properties} properties`)
check('and not the whole table', mine.properties < total.n, `${mine.properties} of ${total.n}`)
check('the other workspace sees its own', theirs.properties > 0, `${theirs.properties} properties`)
check('the two do not overlap', mine.properties + theirs.properties === total.n,
  `${mine.properties} + ${theirs.properties} = ${total.n}`)

/* The one that matters: the session asks for a workspace it has no
   membership in. The membership table is the authority, so the answer is
   nothing — not the rows, not a partial view, nothing. */
const trespassed = Object.values(trespass).reduce((a, b) => a + b, 0)
check('including its billing and pending invitations',
  trespass.subscriptions === 0 && trespass.invitations === 0,
  `${trespass.subscriptions} subscriptions, ${trespass.invitations} invitations`)
check('claiming a workspace you are not in returns nothing', trespassed === 0,
  JSON.stringify(trespass))

const anonymous = Object.values(nobody).reduce((a, b) => a + b, 0)
check('and a request with no session returns nothing', anonymous === 0, JSON.stringify(nobody))

/* Role narrowing: a staff member is held to what they were assigned. */
const staff = await one(`SELECT om.profile_id AS p, om.organization_id AS o, om.id AS m
  FROM organization_members om WHERE om.role = 'staff' AND om.organization_id = '${home.o}' LIMIT 1`)
if (staff) {
  const assigned = await one(
    `SELECT count(*)::int AS n FROM member_properties WHERE member_id = '${staff.m}'`)
  const seen = await as(staff.p, staff.o)
  check(`staff see only assigned properties (${assigned.n} assigned)`,
    seen.properties === assigned.n, `${seen.properties} visible`)
  check('and only the charges against them',
    seen.invoices < mine.invoices, `${seen.invoices} of ${mine.invoices}`)
  check('and only the clients who hold them',
    seen.clients < mine.clients, `${seen.clients} of ${mine.clients}`)
}

/* A tenant portal login. The narrowest role there is, and the one whose
   failure mode is worst: a renter reading the other renters' charges, the
   names of whoever lived there before them, the landlord's documents and
   the landlord's bill. "Their own records" has to mean their own. */
const tenant = await one(`SELECT om.profile_id AS p, om.organization_id AS o, om.client_id AS c
  FROM organization_members om WHERE om.role = 'tenant' LIMIT 1`)
if (tenant) {
  const theirs = await as(tenant.p, tenant.o)
  const own = async (sql) => Number((await one(sql))?.n ?? 0)

  check('a tenant sees the properties they hold', theirs.properties > 0,
    `${theirs.properties} properties`)
  check('and only their own client record', theirs.clients === 1, `${theirs.clients} clients`)

  const ownBookings = await own(
    `SELECT count(*)::int AS n FROM bookings WHERE client_id = '${tenant.c}'`)
  check('and only their own agreements', theirs.bookings === ownBookings,
    `${theirs.bookings} visible, ${ownBookings} are theirs`)

  const ownInvoices = await own(
    `SELECT count(*)::int AS n FROM invoices WHERE client_id = '${tenant.c}'`)
  check('and only their own charges', theirs.invoices === ownInvoices,
    `${theirs.invoices} visible, ${ownInvoices} are theirs`)

  const ownPayments = await own(
    `SELECT count(*)::int AS n FROM payments p JOIN invoices i ON i.id = p.invoice_id
     WHERE i.client_id = '${tenant.c}'`)
  check('and only the receipts for them', theirs.payments === ownPayments && theirs.payments < mine.payments,
    `${theirs.payments} visible, ${ownPayments} are theirs`)
  check('and none of what the landlord spends', theirs.expenses === 0 && mine.expenses > 0,
    `${theirs.expenses} of ${mine.expenses}`)
  check('and none of the landlord\'s own papers', theirs.document_files === 0 && mine.document_files > 0,
    `${theirs.document_files} of ${mine.document_files}`)

  /* Nothing about how the business is run: the landlord's plan, the
     workspace's settings, whom else they employ. */
  check('and nothing of the landlord\'s billing',
    theirs.subscriptions === 0 && theirs.reminder_settings === 0,
    `${theirs.subscriptions} subscriptions, ${theirs.reminder_settings} settings`)

  const deeper = await asTables(tenant.p, tenant.o, [
    'maintenance_requests', 'property_documents', 'occupancy_spells',
    'property_maintenance_notes', 'organization_members', 'profiles',
    'role_permissions',
  ])
  check('nor the jobs, deeds and inspections on the building',
    deeper.maintenance_requests === 0 && deeper.property_documents === 0
    && deeper.property_maintenance_notes === 0,
    JSON.stringify(deeper))
  check('nor who lived there before them',
    deeper.occupancy_spells === 0, `${deeper.occupancy_spells} previous stays`)
  check('nor the staff directory',
    deeper.organization_members === 1 && deeper.profiles === 1,
    `${deeper.organization_members} memberships, ${deeper.profiles} accounts`)
  check('nor how the workspace has set its roles up',
    deeper.role_permissions === 0, `${deeper.role_permissions} rows`)
}

/* Writes, not just reads. An assignment is what decides which properties
   a manager or staff member's queries return, so a workspace that could
   write one naming somebody else's property could widen its own access by
   inserting a row. */
async function refusedWrite(label, sql, params, profileId, organizationId) {
  await client.query('BEGIN')
  try {
    await client.query('SET LOCAL ROLE altier_app')
    await client.query(`SELECT set_config('altier.profile_id', $1, true)`, [profileId])
    await client.query(`SELECT set_config('altier.organization_id', $1, true)`, [organizationId])
    await client.query(sql, params)
    check(label, false, 'it was accepted')
  } catch (error) {
    check(label, error.code === '42501', `${error.code}: ${error.message.split('\n')[0]}`)
  } finally {
    await client.query('ROLLBACK')
  }
}

if (staff) {
  await refusedWrite(
    'a workspace cannot assign its staff a property it does not own',
    'INSERT INTO member_properties (member_id, property_id) VALUES ($1, $2)',
    [staff.m, 'p-rival-01'], home.p, home.o,
  )
  await refusedWrite(
    'nor can it write a property into another workspace',
    `INSERT INTO properties (
       id, organization_id, code, name, type, mode, status, address_line1, district,
       city, country, map_x, map_y, bedrooms, bathrooms, size_sqm, price, manager_id,
       rating, acquired_on, yield_pct, notes, photo_seed)
     VALUES ('p-smuggled', 'org-rival', 'SMG-01', 'Smuggled', 'villa', 'long_term',
       'available', '1 Nowhere', 'X', 'Kampala', 'Uganda', 1, 1, 1, 1, 10, 1,
       'om-rival-owner', 1, CURRENT_DATE, 1, '', 1)`,
    [], home.p, home.o,
  )
  /* The ledger, written to directly by the person who owes the money. */
  if (tenant) {
    const bill = await one(`SELECT id FROM invoices WHERE client_id = '${tenant.c}' LIMIT 1`)
    await refusedWrite(
      'a tenant cannot record their own rent as paid',
      `INSERT INTO payments (id, organization_id, invoice_id, kind, number, amount, method, paid_on, recorded_by)
       VALUES ('pay-forged', $1, $2, 'payment', 'RCT-99999', 1, 'cash', CURRENT_DATE, 'x')`,
      [tenant.o, bill.id], tenant.p, tenant.o,
    )
    await refusedWrite(
      'nor raise an agreement for themselves',
      `INSERT INTO bookings SELECT (jsonb_populate_record(b, '{"id":"b-forged","reference":"FORGED"}')).*
       FROM bookings b WHERE client_id = $1 LIMIT 1`,
      [tenant.c], tenant.p, tenant.o,
    )
  }
  await refusedWrite(
    'nor make itself a member of one',
    `INSERT INTO organization_members (id, organization_id, profile_id, role, title, status, since)
     VALUES ('om-trespass', 'org-rival', $1, 'owner', 'Owner', 'active', CURRENT_DATE)`,
    [home.p], home.p, home.o,
  )
  /* The flag every policy defers to. A request could update its own
     profile row, and nothing below the routes stopped that update naming
     this column. */
  await refusedWrite(
    'and nobody can make themselves a super admin',
    `UPDATE profiles SET is_super_admin = true WHERE id = $1`,
    [home.p], home.p, home.o,
  )
  await refusedWrite(
    'nor create an account that already is one',
    `INSERT INTO profiles (id, name, email, is_super_admin)
     VALUES ('pr-crowned', 'Crowned', 'crowned@example.com', true)`,
    [], home.p, home.o,
  )

  /* Ownership stays with owners even for somebody the routes would let
     through. Asserted as a staff member writing directly, so this holds
     whatever a future route forgets to check. */
  if (staff) {
    await refusedWrite(
      'a non-owner cannot make themselves an owner',
      `UPDATE organization_members SET role = 'owner' WHERE id = $1`,
      [staff.m], staff.p, staff.o,
    )
    await refusedWrite(
      'nor rewrite what a role reaches',
      `INSERT INTO role_permissions (organization_id, role, permission, allowed)
       VALUES ($1, 'staff', 'edit:payments', true)`,
      [staff.o], staff.p, staff.o,
    )
  }
}

/* ------------------------------------------------------------------ *
 * The sign-in history belongs to a workspace's owner
 *
 * It says when people work and what they carry, so a colleague may not
 * read it, another workspace may not, and nobody at all may edit it.
 * ------------------------------------------------------------------ */
async function signInHistory() {
  const people = (await client.query(`
    SELECT DISTINCT ON (m.organization_id = 'org-rival', m.role)
           m.role, m.profile_id AS p, m.organization_id AS o, pr.name, pr.email
    FROM organization_members m JOIN profiles pr ON pr.id = m.profile_id`)).rows
  for (const [i, who] of people.entries()) {
    await client.query(
      `INSERT INTO sign_ins (id, organization_id, profile_id, name, email, role, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, now() + interval '1 day')`,
      [`si-check-${i}`, who.o, who.p, who.name, who.email, who.role])
  }
  try {
    for (const who of people) {
      const mine = await one(`SELECT count(*)::int AS n FROM sign_ins WHERE organization_id = '${who.o}'`)
      const { sign_ins: got } = await asTables(who.p, who.o, ['sign_ins'])
      const want = who.role === 'owner' ? mine.n : 0
      check(`${who.o === 'org-rival' ? "the rival's" : 'a workspace'} ${who.role} sees ${want ? 'only its own' : 'no'} sign-ins`,
        got === want, `${got} of ${mine.n}`)
    }
    const owner = people.find((x) => x.role === 'owner' && x.o !== 'org-rival')
    for (const [label, sql] of [
      ['not even an owner can add a sign-in', `INSERT INTO sign_ins (id, organization_id, name, email, role, expires_at)
        VALUES ('si-forged', '${owner.o}', 'x', 'x', 'owner', now())`],
      ['nor change one', `UPDATE sign_ins SET name = 'x'`],
      ['nor remove one', `DELETE FROM sign_ins`],
    ]) {
      let refused = false
      await client.query('BEGIN')
      try {
        await client.query(`SELECT set_config('altier.profile_id', $1, true), set_config('altier.organization_id', $2, true)`, [owner.p, owner.o])
        await client.query('SET LOCAL ROLE altier_app')
        await client.query(sql)
      } catch (error) { refused = error.code === '42501' }
      await client.query('ROLLBACK')
      check(label, refused)
    }
  } finally {
    await client.query(`DELETE FROM sign_ins WHERE id LIKE 'si-check-%'`)
  }
}
await signInHistory()

/* ------------------------------------------------------------------ *
 * Two workspaces may hold the same reference number
 *
 * Every generator in the app counts up from a fixed floor — ALT-P-001,
 * ALT-4001, ALT-INV-5001 — and continues from the highest number it can
 * already see. What it can see is its own workspace, because that is all
 * the policies above will show it. So every workspace starts at the same
 * number, and while those columns were globally unique the second
 * customer to create anything was refused by a duplicate key on a number
 * they had never seen.
 *
 * One customer never noticed. Two do, on their first agreement.
 * ------------------------------------------------------------------- */
async function sharedNumbering() {
  const taken = await one(`SELECT p.code, p.organization_id AS org, p.manager_id AS mgr
    FROM properties p WHERE p.organization_id <> 'org-rival' LIMIT 1`)

  const accepts = async (label, sql, params) => {
    try {
      await client.query('BEGIN')
      await client.query(sql, params)
      await client.query('ROLLBACK')
      check(label, true)
    } catch (e) {
      await client.query('ROLLBACK')
      check(label, false, e.message.split('\n')[0])
    }
  }

  await accepts(
    'a second workspace may use a property code the first already has',
    `INSERT INTO properties (
       id, organization_id, code, name, type, mode, status, address_line1, district,
       city, country, map_x, map_y, bedrooms, bathrooms, size_sqm, price, manager_id,
       rating, acquired_on, yield_pct, notes, photo_seed)
     VALUES ('p-rival-same-code', 'org-rival', $1, 'Same Code', 'villa', 'long_term',
       'available', '2 Rival Road', 'Nakasero', 'Kampala', 'Uganda', 41, 41, 2, 1, 90,
       1000000, 'om-rival-owner', 4, CURRENT_DATE, 7, '', 2)`,
    [taken.code],
  )

  const charge = await one(`SELECT i.number, i.property_id AS prop, i.client_id AS cli
    FROM invoices i WHERE i.organization_id <> 'org-rival' LIMIT 1`)
  await client.query(`
    INSERT INTO clients (
      id, organization_id, name, kind, email, phone, nationality, since, status,
      notes, emergency_contact, lifetime_value, rating)
    VALUES ('c-rival-num', 'org-rival', 'Rival Client', 'tenant', 'num@rival.example',
      '', 'Uganda', CURRENT_DATE, 'active', '', '', 0, 5)
    ON CONFLICT DO NOTHING`)

  await accepts(
    'and a charge number the first already has',
    `INSERT INTO invoices (
       id, organization_id, number, property_id, client_id, booking_id, type,
       issued_on, due_on, amount, earns_from, earns_to, paid_amount, status, memo)
     VALUES ('i-rival-same', 'org-rival', $1, 'p-rival-01', 'c-rival-num', NULL, 'rent',
       CURRENT_DATE, CURRENT_DATE, 1000, CURRENT_DATE, CURRENT_DATE + 30, 0, 'pending', 'same number')`,
    [charge.number],
  )

  /* And within one workspace it is still a duplicate, which is the half
     of the rule that was never the problem and must not be lost. A
     unique violation this time, not a policy refusal — different code,
     so the check has to name which one it wants. */
  try {
    await client.query('BEGIN')
    await client.query(
      `INSERT INTO properties (
         id, organization_id, code, name, type, mode, status, address_line1, district,
         city, country, map_x, map_y, bedrooms, bathrooms, size_sqm, price, manager_id,
         rating, acquired_on, yield_pct, notes, photo_seed)
       VALUES ('p-dup-code', $1, $2, 'Duplicate', 'villa', 'long_term',
         'available', '3 Road', 'X', 'Kampala', 'Uganda', 1, 1, 1, 1, 10, 1,
         $3, 1, CURRENT_DATE, 1, '', 1)`,
      [taken.org, taken.code, taken.mgr],
    )
    await client.query('ROLLBACK')
    check('but one workspace still refuses its own duplicate', false, 'it was accepted')
  } catch (error) {
    await client.query('ROLLBACK')
    check('but one workspace still refuses its own duplicate', error.code === '23505',
          `${error.code}: ${error.message.split('\n')[0]}`)
  }
}
await sharedNumbering()

/* Leave the database as it was found. The rival workspace exists only to
   be looked at from the other side, and left behind it is a second
   customer as far as anything else can tell — enough, for one, to make
   the seeder refuse the next run, which CI does straight after this. */
await client.query(`DELETE FROM properties WHERE organization_id = 'org-rival'`)
await client.query(`DELETE FROM organizations WHERE id = 'org-rival'`)
await client.query(`DELETE FROM profiles WHERE id = 'pr-rival-owner'`)

await client.end()
console.log(failures === 0 ? '\nISOLATION CHECK CLEAN\n' : `\n${failures} ISOLATION CHECK(S) FAILED\n`)
process.exit(failures === 0 ? 0 : 1)
