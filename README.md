<div align="center">

# Altier Properties

**A premium property management platform for real estate, rentals, serviced apartments,
short stays and commercial space — one portfolio, one calendar, one ledger.**

[![CI](https://github.com/2002-anyox/Altier-Properties/actions/workflows/ci.yml/badge.svg)](https://github.com/2002-anyox/Altier-Properties/actions/workflows/ci.yml)

</div>

---

Altier Properties is a web application for property owners, managers, operations staff and
accountants. It handles long tenancies and Airbnb-style short stays in the same system, on the
principle that a twelve-month lease and a three-night stay are the same object seen at different
densities — so a mixed portfolio never fragments into two tools.

## What is in here

| Path | What it holds |
|---|---|
| `docs/RESEARCH.md` | Competitive research across Buildium, AppFolio, Guesty, Hostaway, Rentec Direct, DoorLoop, Lodgify, Yardi Breeze, Innago, Hospitable, Propertyware and others — table stakes, differentiators, common complaints, and what Altier adopts or improves on |
| `docs/INFORMATION-ARCHITECTURE.md` | Navigation, object model, page architecture, user flows, the role matrix and accessibility commitments |
| `src/lib/` | Domain types, the seeded sample portfolio, derived metrics, the app store and role definitions |
| `src/components/` | UI primitives, the hand-built SVG chart toolkit, layout and navigation |
| `src/pages/` | The twelve application screens |

## Features

**Dashboard** — hero revenue figure, KPI tiles for total properties, occupied and vacant units,
active clients, overdue and upcoming payments and open maintenance; revenue collected against
billed; portfolio status; and three attention panels (needs chasing, arrivals and departures,
maintenance pipeline by stage and what is becoming available).

**Properties** — grid, list and schematic map views over one filter set; property profiles with
imagery, address, amenities, price, status, assigned manager, occupancy history, maintenance notes,
documents, financials and an activity feed.

**Status system** — Available, Occupied, Reserved, Under maintenance, Inactive, applied consistently
and always paired with a label.

**Availability** — a portfolio timeline (properties as rows, days as columns), a month calendar with
arrivals and departures, and a list view including everything freeing up in the next 60 days.

**Clients** — tenants, guests and corporate accounts with contacts, ID documents, associated
properties, agreements, payment history, reliability scoring, notes and a single communications
thread across email, calls, SMS, portal messages and internal notes.

**Bookings and tenancies** — three agreement types in one pipeline:

- *Fixed-term lease* — a start, an end and a renewal decision.
- *Open-ended rental* — runs until the tenant gives notice, and pays a cycle at a time: three, six or
  twelve months up front, repeating for as long as the tenancy lasts, so it cannot collapse after one
  or two months and strand the owner. The record carries the cycle length, the notice required and the
  date rent is paid through; alerts fire as that date approaches and again once it lapses.
- *Short stay* — nightly, Airbnb-style.

**Region, currency and language** — figures are held in shillings and presented in whatever currency
you choose, so switching never rewrites a stored amount. Ten currencies, region-aware date and number
formatting, and an interface language setting.

**Payments and invoices** — rent, advances, deposits, bookings and ancillary charges; paid, pending,
part paid, overdue and upcoming; overdue ageing; inline *record payment* and *send reminder*; an
invoice drawer that discloses fees and funding dates.

**Maintenance** — a five-stage board or list, with priority, vendor, assignee, estimated and actual
cost, and a full job timeline.

**Notifications** — approaching due dates, overdue balances, lease expiries, check-ins and
check-outs, vacancy exposure, maintenance deadlines and document renewals, with filters, priority
levels, read state and configurable reminder timing.

**Reports** — occupancy and vacancy rates, revenue performance, collection rate, overdue exposure and
ageing, revenue by district, letting-model comparison, per-property performance and client activity.

**Revenue that tells the truth** — every charge records the period it pays for, and revenue is
recognised across that period day by day. A quarterly advance is earned over its three months, a stay
crossing a month boundary is earned partly in each, and deposits are never earned at all. The
dashboard leads with revenue *earned* on that accrual basis and shows cash collected, the part of it
buying time ahead, and deposits separately — so a six-month advance cannot masquerade as growth, and
a quiet collection month cannot masquerade as decline.

**Role-based access** for Owner, Property Manager, Accountant, Staff and tenant portal logins, enforced in the navigation,
at the route and on individual actions and figures. Switch role from the avatar menu to see it.

## Design

- **Palette** — deep charcoal-navy, warm ivory, muted gold, in a fully theme-aware token system.
  Both light and dark are first-class; the dark theme is a designed set of values, not an inversion.
- **Typography** — Plus Jakarta Sans for headings, Inter for the interface and all data, both
  served with the app. Large figures
  stay in the sans by design.
- **Motion** — one easing curve throughout, page transitions that rise a few pixels, staggered list
  entrances, a shared-layout underline on tabs, and count-ups on figures. Everything short, and
  everything disabled under `prefers-reduced-motion`.
- **Charts** — hand-built SVG: an area trend with a crosshair tooltip, a donut, grouped columns,
  horizontal bars and sparklines. The categorical palette was validated for colour-vision deficiency
  against each theme's own surface, and every chart carries a legend and a table view.

## Running it

```bash
npm install
npm run dev        # development server
npm run build      # production build to dist/
npm run preview    # serve the production build
npm run typecheck  # TypeScript, no emit
npm run check:accounting  # revenue-recognition invariants
npm run check:sso         # identity-token verification, against forged tokens
npm run check:unbundled   # the API resolves when compiled a file at a time
```

The dev server alone has nothing to show: the app holds no records of its own and asks the API for
everything. Start one alongside it, against a database with something in it:

```bash
npm run db:seed    # development only: sample records into Postgres (or PGlite)
npm run api        # http://localhost:5174
npm run dev        # in a second terminal
```

The dev server proxies `/api` to the API process, so nothing needs configuring. Every change is
written through to the database. If the API is not running the app says so and stops — there is
no bundled portfolio to fall back to.

`npm run db:seed` loads a sample portfolio from `scripts/fixture/` into a **development** database
so the checks have a year of agreements and charges to run against. It lives outside `src/` for a
reason: nothing under `src/` may import it, so no build can reach it. `npm run check:nodata` greps
the built bundle for the names in that fixture and fails if it finds one.

### How it fits together

The client holds the whole portfolio in one store and every selector reads plain arrays, so the
database changed nothing about how the pages are written. `src/lib/api.ts` loads the portfolio once
at boot; the store applies each change locally for an instant response, writes it through, and then
adopts the server's copy — so the two cannot drift, and a rejected write re-reads rather than
guessing. Every mutation endpoint answers with the refreshed portfolio for that reason.

| Endpoint | Purpose |
|---|---|
| `GET /api/portfolio` | the bootstrap payload: properties, clients, bookings, invoices, maintenance, team, reminder settings |
| `POST /api/invoices/:id/payment` | record a payment in full |
| `POST /api/invoices/:id/reminder` | log a payment reminder against the client |
| `PATCH /api/properties/:id/status` | move a property between the five states |
| `PATCH /api/maintenance/:id/status` | advance a maintenance request |
| `POST /api/maintenance` | raise a new request |
| `POST /api/clients/:id/notes` | append to a client's communication history |
| `POST /api/properties` | add a property |
| `PUT /api/properties/:id` | edit one |
| `POST /api/clients` | add a client |
| `POST /api/bookings` | open an agreement, with its opening charges |
| `PUT /api/settings/reminders` | change reminder timing |
| `GET /api/workspace` | the plan, the seats it covers, how many are spent, and who is still to accept |
| `POST /api/workspace/invitations` | invite somebody; 402 with the seat figures when the plan is full |
| `DELETE /api/workspace/invitations/:id` | withdraw one, giving the seat back |
| `POST /api/clients/:id/portal` | open a tenant's portal login |
| `DELETE /api/clients/:id/portal` | close it again |
| `GET /api/admin/organizations` | every workspace and its size — Altier's own support staff only |

Plus the ones outside the gate: `GET /api/auth/me`, `POST /api/auth/login`,
`POST /api/auth/logout`, and `GET /api/auth/claimable` + `POST /api/auth/setup`
while the first-run window is open.

## Signing in

Altier has accounts. A deployment with a database behind it refuses every
request without a session, and refuses again if the account's role does not
hold the permission. It is the same matrix the interface draws from, applied
where it protects something rather than only where it is visible.

**First run.** A new database has nobody in it. The sign-in page notices and
asks for a name, an email and a password, and the account it creates is the
owner. That window shuts permanently the moment any account has a password.
**Do it immediately after deploying**, before the address is shared: until you
do, whoever opens the page first becomes the owner. Set `SETUP_TOKEN` in the
environment if you would rather the first account also need a secret.

Afterwards, an owner works from **Team & access**. Two ways in:

- **Invite** them, which is the usual one. They get a link, choose their own
  password, and the seat is held from the moment the invitation goes out until
  they accept or it is withdrawn. Altier has no mail server, so the link is
  handed back to you to pass on rather than claimed to have been sent.
- **Add directly**, for somebody with no email you can reach — you set their
  first password and tell them out of band. Refused if the address already has
  an Altier account, because attaching a stranger's login to your workspace
  would hand you a password reset for an account that may open somebody else's
  books.

Either way a manager or staff member needs properties assigned, or they sign in
to an empty portfolio: those assignments are what the database reads to decide
what their queries return. Owners and accountants see the whole workspace and
have none.

Renters are separate, on **Tenants & guests**. A portal login there opens one
person's own agreement, charges and documents, and on every plan but a
specially configured one it costs no seat.

| Plan | Seats |
|---|---|
| Starter | 3 |
| Professional | 10 |
| Enterprise | unlimited |

The limit is stored on the workspace's subscription rather than read from that
table, so a number agreed with one customer survives a change to the published
plans. Pending invitations count against it. Running out answers 402 — the
request was fine, the subscription is what is in the way — and the interface
shows what the next plan gives rather than an error.

| | |
|---|---|
| Passwords | scrypt (`node:crypto`), OWASP N=2^15 r=8 p=3, per-password salt |
| Sessions | opaque 32-byte token in an httpOnly, SameSite=Lax cookie; 14 days |
| Storage | only the SHA-256 of the token is stored, so the table is not a key ring |
| Revocation | removing somebody from a workspace ends their sessions in it immediately; the policies stop answering them the moment the membership row goes |
| Sign-in history | every sign-in is kept in `sign_ins` after its session has gone, with the time, device and how they came in; an owner reads their own workspace's on Team & access, and no signed-in role can write or alter one |
| Throttling | 8 failed attempts locks an account for 15 minutes, recorded on the row so it survives across serverless instances |
| Enumeration | an unknown email and a wrong password give the same message, and take the same time |

Roles are enforced on the server, not merely in the interface. A staff account
receives no charges at all from `GET /api/portfolio` — they are withheld rather
than hidden — and a request it may not make is answered 403. The smoke test
asserts both, and was verified to fail when the gate is removed.

### One workspace cannot see another

Altier holds many customers in one database, and the wall between them is in
the database rather than in the API's `WHERE` clauses.

Every business row carries an `organization_id`, and every one of those tables
has row-level security switched on and forced. The API connects as the owning
role, and each request then runs inside a transaction that drops to
`altier_app` — a role that bypasses nothing — and says who is asking and which
workspace they claim. The claim is only a proposal: the policy looks the pairing
up in `organization_members` and agrees only if a row says the membership is
real and active. So a bug in a route can name a workspace that is not theirs and
see an empty portfolio; it cannot see somebody else's.

The same policies narrow further by role. An owner and an accountant see the
whole workspace; a manager and a staff member see the properties they are
assigned and the agreements, charges, jobs and clients attached to those; a
tenant sees their own agreement and charges and nothing else.

`npm run check:isolation` is the proof. It connects as `altier_app`, claims to
be four different people — including one claiming a workspace they have no
membership in — and counts what unfiltered `SELECT count(*)` returns from nine
tables. It also tries three writes that would widen access, such as assigning
one's own staff a property belonging to another workspace, and insists each is
refused. Replacing the workspace function with one that believes what it is told
makes it fail.

### Google and Apple

Both are supported, and both are optional — set no environment variables and
Altier works exactly as above, with passwords only. Set them and the sign-in
page grows a button per provider it has keys for.

A Google or Apple account is a **way into an account that already exists**,
never a way to create one. An owner adds or invites somebody with their real
email; that person presses *Continue with Google*; the verified address is
matched against the accounts here, and an address that matches nobody is
refused. Nobody can sign themselves up, and single sign-on stays closed until
the first account has a password.

The flow is written directly against both providers in `server/oidc.ts` — the
OpenID Connect authorization-code flow, PKCE on Google, a one-time state row
bound to the browser, `alg` pinned to RS256, and the signature, issuer,
audience, expiry and nonce all checked. No authentication library: a dependency
in this position sees every credential that passes through it, and the protocol
is about a hundred lines.

`npm run check:sso` forges tokens against the real verifier and insists each is
refused. **[docs/SIGN-IN-WITH-GOOGLE-AND-APPLE.md](docs/SIGN-IN-WITH-GOOGLE-AND-APPLE.md)**
has the console-by-console setup, including the fact that Apple needs a paid
developer account.

The build carries no records at all, so there is nothing to fall back to even
by accident. If the API cannot be reached the app says so and stops — a wrong
connection string that shows twenty-four plausible properties is the kind of
fault nobody thinks to check for. `npm run check:nodata` enforces it in CI by
searching the built bundle for names that exist only in the test fixture.

### The map

The properties page draws a real Google map with a pin per home, and the
property form places one — click the map, or drag the pin, or press *Find the
address* and let the geocoder do it. The pin is a coordinate on the property
record, so it travels with it: the map view, the property page and anyone's
phone all read the same numbers.

It needs a browser key. Create one in the Google Cloud console with **Maps
JavaScript API** and **Geocoding API** enabled, restrict it to your domain, and
set it as `VITE_GOOGLE_MAPS_API_KEY` before building — it is baked into the
bundle at build time like every `VITE_` variable, so a key set after the fact
needs a redeploy.

Without a key nothing breaks. The map view falls back to the schematic district
plan it has always had, the pin picker says plainly that the map is not switched
on, and every other screen is unaffected.

## Deploying

The build is the app and nothing else: it holds no records, so it needs a
database behind it before it can show anybody anything.

Three steps, once:

**1. Create a Postgres.** Neon, Supabase and Vercel Postgres all work. Copy the
**pooled** connection string — a serverless function opens a connection per
instance, and the unpooled endpoint runs out of them.

**2. Create the schema.** Two ways, whichever suits.

*Nothing installed:* open the database's SQL editor, paste
[`docs/setup.sql`](docs/setup.sql) and run it. That creates the schema and
nothing else: no people, no properties, no charges. It refuses to run twice, and it records the migrations
as applied so a later `db:migrate` is a no-op.

*Upgrading a database that already exists*, one that was set up before a
later change added tables or columns: paste
[`docs/upgrade.sql`](docs/upgrade.sql) instead. It applies only the
migrations that database has not seen, skips itself on a second run, and
leaves the records alone. Your properties, clients and charges survive it.

*With the repo cloned:*

```bash
DATABASE_URL='postgres://…' npm run db:init   # same result as setup.sql
DATABASE_URL='postgres://…' npm run db:seed   # development only: sample records
```

`db:seed` is for development. It truncates and replaces everything with the
Kampala sample portfolio, so it refuses to run against a database holding any
workspace or account besides the sample, and always under `NODE_ENV=production`.
`smoke:api` and `check:isolation` seed first, so point them at a scratch
database. To wipe a development database that does hold other workspaces, say
so explicitly: `ALTIER_WIPE_DATABASE=yes npm run db:seed`.
A production deployment uses `db:init` or `docs/setup.sql` and starts empty. `docs/setup.sql` and `docs/upgrade.sql` are generated by `npm run db:sql`;
CI fails if either drifts, and separately proves the upgrade path by taking a
database at the first migration through it twice.

**3. Set `DATABASE_URL` in the hosting project's environment variables** and
redeploy. On Vercel that is Settings → Environment Variables; `vercel.json` and
`api/index.ts` are already in the repository, so the API deploys with the
site.

Check it landed by opening `/api/health` on the deployed URL:

```json
{ "ok": true, "driver": "postgres", "schema": "ready", "properties": 24 }
```

`"schema": "missing"` means step 2 has not been run against that database.
A 500 naming `DATABASE_URL` means step 3 has not. And if the app shows the
"portfolio could not be loaded" screen instead of a sign-in, it never reached
the API at all — the browser's network tab on `/api/portfolio` will say why.

### Pasting the connection string

Hosting dashboards take the *value* of an environment variable. The
documentation everyone copies from shows a shell line:

```
DATABASE_URL="postgresql://…@…pooler.supabase.com:6543/postgres"
```

Paste that whole thing and the quotes become part of the value, so the
database name is `postgres"` and Postgres answers *"database does not
exist"* — which reads as a missing database rather than a stray
character. `tidyUrl` in `server/db/client.ts` strips a matched pair of
surrounding quotes, a `DATABASE_URL=` prefix and stray whitespace,
because none of them can appear in a real URL. A quote inside the
password is left alone.

Use the **pooled** string (port 6543 on Supabase). The direct endpoint is
IPv6-only and unreachable from most hosts.

### Reading `/api/health`

It answers even when the database does not, and it names the fault rather
than reporting one word for all of them:

| `schema` | What it means |
|---|---|
| `ready` | Connected, schema current |
| `behind` | Connected, and missing the migrations it lists. Run `docs/upgrade.sql` |
| `missing` | Connected, no Altier tables. Run `docs/setup.sql` |
| `nodatabase` | Server reached, the database named at the end of the URL is not there |
| `unauthorised` | Credentials refused — usually a placeholder password never replaced |
| `unreachable` | Nothing answered. On Supabase, usually the direct endpoint instead of the pooled one |
| `denied` | Tables exist and this role may not read them |

`detail` carries the database's own words. Drizzle wraps a driver error,
putting its own "Failed query: …" on `message` and the real complaint on
`cause`, so anything that only reads `message` reports the wrapper and
hides the cause — which is how a wrong password, an unreachable host and
an absent table all came to look identical.

### Why routing is declared, not inferred

`api/index.ts` plus a rewrite in `vercel.json`, rather than a catch-all
filename. `api/[...path].ts` reads as a catch-all and was not treated as
one: `/api/health` reached the function while `/api/auth/me` got a 404
from the platform that never touched this code. One path segment routed,
two did not.

The rewrite carries the original path as a parameter and the handler puts
it back, because whether a rewrite preserves the request URL is a
platform detail rather than a guarantee. Carried, it is restored;
absent — running locally, where no rewrite exists — the URL is already
right and nothing is touched.

`npm run check:unbundled` dispatches through that rewrite and asserts
paths one, two and three segments deep all arrive whole.

### Why relative imports carry a `.js` extension

`import { connect } from './db/client.js'` points at a file called
`client.ts`. That looks wrong and is not: the extension names the file the
compiler *emits*, which is what Node resolves at runtime, and TypeScript
follows it back to the source. It is the same convention `moduleResolution:
nodenext` requires.

It matters because the host compiles each file on its own rather than
bundling them, so every relative import survives into the output exactly as
written — and Node's ESM resolver does no extension guessing. Written
`'./db/client.ts'` it looks for a `.ts` file that is no longer there;
written `'./db/client'` it looks for a file with no extension at all. Both
are `ERR_MODULE_NOT_FOUND`, and the deployment answers 500 to every request
while every local check passes, because every local check bundles first.

`npm run check:unbundled` compiles the way the host compiles and serves a
request through the result, so this cannot come back.

### Why the API is one function

`api/index.ts` mounts the same Express app the local process runs. The
catch-all filename is deliberate: Vercel routes every `/api/*` path to it
natively, so no rewrite sits between the request and the app. The app also
re-adds the `/api` prefix if the platform strips it, so it behaves the same
either way — both paths are covered by the smoke test.

PGlite is refused in production on purpose. A serverless filesystem is thrown
away between invocations, so falling back to it would serve an empty portfolio
and look exactly like data loss.

CI runs typecheck, the accounting invariants, the database round trip against both drivers, the API
smoke test and the production build on every pull request and on every push to `main`
(`.github/workflows/ci.yml`).

## Database

Everything on screen comes from Postgres. `server/db/` is that layer: the schema, the migrations,
the reader that reassembles rows into the objects the pages work on, and a seeder that loads the
`scripts/fixture/` portfolio into a development database so the checks have something to run
against. The fixture is dated relative to today, so due dates, arrivals and arrears stay live.

```bash
npm run db:generate   # regenerate migrations after changing the schema
npm run db:migrate    # apply pending migrations
npm run db:init       # apply migrations and say whether a workspace exists
npm run db:seed       # development only: truncate and load samples
npm run db:check      # migrate, seed, then verify the round trip
npm run smoke:api     # boot the API and exercise reads, writes and error paths
```

Set `DATABASE_URL` to point at Postgres (see `.env.example`). Without one, everything falls back to
**PGlite** — Postgres compiled to WebAssembly — so the schema and seeder can be exercised with no
server running. PGlite persists at `.pglite`, so a seed survives between commands. Same SQL either
way; CI runs the round trip against both.

`db:check` is the one to trust. It migrates, seeds, reads the portfolio back out, and asserts:

- no rows lost, and billed and collected totals unchanged to the shilling
- revenue recognition identical month by month against the in-memory figures
- nulls preserved, so an open-ended rental doesn't quietly become a fixed-term lease
- deferred revenue and deposits still separable
- no orphaned relations
- the schema's `CHECK` constraints genuinely reject invalid rows — with a control row that must be
  accepted, so a probe failing for the wrong reason can't produce a false pass

### Schema notes

The domain's string unions are Postgres enums, and the arrays embedded in the in-memory model become
child tables (`property_amenities`, `communications`, `maintenance_events`, and so on). Money is held
in the base currency as whole units; presentation currency is a client concern and is deliberately
not stored per row.

Notifications have no table on purpose — they are derived from invoices, bookings and properties, so
persisting them would only let them go stale.

Invariants the database enforces rather than trusting the application to maintain:

| Constraint | Why |
|---|---|
| `invoices_earns_valid` | recognition divides by the earning period; a zero-length one is a crash |
| `invoices_paid_consistent` | money without a date, or a date without money, is a broken ledger |
| `invoices_paid_within_amount` | an invoice cannot be overpaid |
| `bookings_open_ended_is_rental` | only a rental may omit an end date |
| `maintenance_completed_consistent` | a job is completed exactly when it has a completion date |

Requires Node 20 or newer, and a database — the app carries no records of its own. Amounts are held
in Ugandan shillings and converted at display time. Region, currency and language preferences persist
in `localStorage`; **Settings → Profile → Reload from database** re-reads everything from the
server.

## Stack

React 18 · TypeScript · Vite · Tailwind CSS · Framer Motion · React Router · Lucide icons.
No chart library, no component library, no network calls.
