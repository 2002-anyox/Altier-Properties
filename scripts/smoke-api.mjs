/* ------------------------------------------------------------------ *
 * API smoke test
 *
 * Boots the API against whatever database the environment points at,
 * then exercises the bootstrap endpoint and one mutation end to end.
 * Cheap, but it catches the wiring the round-trip check cannot see:
 * a bad build path, a route that never registered, an error mapping
 * that turns a 404 into a 500.
 *
 * Run with `npm run smoke:api` (seed first).
 * ------------------------------------------------------------------ */

import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const PORT = process.env.API_PORT ?? '5199'
const today = new Date().toISOString().slice(0, 10)
const plusDays = (from, n) => {
  const d = new Date(`${from}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const plusMonths = (from, n) => {
  const d = new Date(`${from}T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 10)
}
const BASE = `http://127.0.0.1:${PORT}/api`
const TENANT_PASSWORD = 'a-tenant-portal-password'
const fail = []
const ok = (cond, msg) => { console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${msg}`); if (!cond) fail.push(msg) }

/* Credentials that are structurally right and belong to nobody: enough
   to make the flow real up to the point where Google would answer, which
   is as far as a test without a browser can go. */
const SSO_ENV = {
  GOOGLE_CLIENT_ID: 'altier-smoke.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'smoke-secret',
  PUBLIC_URL: `http://127.0.0.1:${PORT}`,
}

const api = spawn('node', ['node_modules/.cache/db/api.mjs'], {
  env: { ...process.env, ...SSO_ENV, API_PORT: PORT },
  stdio: ['ignore', 'inherit', 'inherit'],
})

/* One jar for the whole run: the API is behind a session now, so every
   call carries the cookie the login handed back. A sign-in flow sets a
   second cookie alongside it, so the jar holds them by name rather than
   keeping only the most recent one.

   Redirects are never followed — the sign-in flow answers with one that
   points at Google, and the assertion is about that Location header. */
let cookie = ''

const parseJar = (value) => new Map(
  value.split('; ').filter(Boolean).map((pair) => {
    const eq = pair.indexOf('=')
    return [pair.slice(0, eq), pair.slice(eq + 1)]
  }),
)
const writeJar = (jar) => [...jar].map(([k, v]) => `${k}=${v}`).join('; ')

const get = (path, init = {}) => fetch(`${BASE}${path}`, {
  ...init,
  redirect: 'manual',
  headers: { ...init.headers, ...(cookie && init.cookie !== null ? { cookie } : {}) },
}).then((res) => {
  const jar = parseJar(cookie)
  for (const raw of res.headers.getSetCookie?.() ?? []) {
    const [pair, ...attributes] = raw.split(';')
    const eq = pair.indexOf('=')
    const name = pair.slice(0, eq).trim()
    const value = pair.slice(eq + 1)
    // A cleared cookie arrives as an empty value dated in the past.
    const expired = attributes.some((a) => /^\s*expires=/i.test(a) && new Date(a.split('=')[1]) < new Date())
    if (!value || expired) jar.delete(name)
    else jar.set(name, value)
  }
  cookie = writeJar(jar)
  return res
})

/** The database may take a moment to open; poll rather than guess. */
let health = null
for (let i = 0; i < 60 && !health; i++) {
  health = await get('/health').then((r) => r.json()).catch(() => null)
  if (!health) await sleep(500)
}

try {
  ok(!!health?.ok, `health responded (${health?.driver ?? 'no answer'})`)

  /* ------------------------- authentication -------------------------- *
   * The gate comes first: everything below it needs a session, which is
   * the point. A regression here would leave the whole portfolio open.
   * ------------------------------------------------------------------- */
  const jsonInit = (body) => ({
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })

  const closed = await get('/portfolio')
  ok(closed.status === 401, `the portfolio is closed to strangers (got ${closed.status})`)
  const closedWrite = await get('/clients', jsonInit({ id: 'x', name: 'Mallory', kind: 'tenant', status: 'active' }))
  ok(closedWrite.status === 401, `so are writes (got ${closedWrite.status})`)

  /* A failed sign-in comes back as a page that navigates to the app with
     the reason in the query string — so the reason is what to read. */
  const ssoError = (html) => {
    const found = html.match(/sso_error=([^"'&]+)/)
    return found ? decodeURIComponent(found[1]) : `no sso_error in: ${html.slice(0, 120)}`
  }
  const tooEarly = ssoError(await get('/auth/oauth/google/start').then((r) => r.text()))
  ok(/before using single sign-on/.test(tooEarly),
     `Google sign-in is refused while no account has a password yet (${tooEarly})`)

  /* Nobody has a password yet, so the first-run window is open. It creates
     the owner rather than claiming a seeded one — a production database
     arrives with no people in it at all. */
  const PASSWORD = 'smoke-test-password'
  /* The seeded owner's address. Setup takes over a row that already has
     a workspace rather than opening an empty second one, so everything
     below this line runs against the sample portfolio — which is what
     makes the mutations further down worth testing. */
  const OWNER = {
    name: 'Nakato Ssemakula',
    email: 'nakato.ssemakula@altier.co.ug',
    password: PASSWORD,
  }

  const noName = await get('/auth/setup', jsonInit({ ...OWNER, name: '' }))
  ok(noName.status === 400, `setup insists on a name (got ${noName.status})`)
  const badEmail = await get('/auth/setup', jsonInit({ ...OWNER, email: 'not-an-email' }))
  ok(badEmail.status === 400, `and on a real address (got ${badEmail.status})`)
  const shortPassword = await get('/auth/setup', jsonInit({ ...OWNER, password: 'short' }))
  ok(shortPassword.status === 400, `and on a long enough password (got ${shortPassword.status})`)

  const created = await get('/auth/setup', jsonInit(OWNER))
  ok(created.status === 200, `first-run setup creates the owner (got ${created.status})`)
  const owner = (await created.json()).member
  ok(owner.role === 'owner' && owner.email === OWNER.email,
     `who is an owner with the address given (${owner.role}, ${owner.email})`)

  const again = await get('/auth/setup', jsonInit({ ...OWNER, email: 'someone-else@example.com' }))
  ok(again.status === 403, `and the window shuts behind it (got ${again.status})`)

  const ownerEmail = (await get('/auth/me').then((r) => r.json())).member.email
  const wrong = await get('/auth/login', jsonInit({ email: ownerEmail, password: 'not-it' }))
  ok(wrong.status === 401, `a wrong password is refused (got ${wrong.status})`)

  // A refused login must not have cost us the session we already had.
  const back = await get('/auth/login', jsonInit({ email: ownerEmail, password: PASSWORD }))
  ok(back.status === 200, `and the right one is accepted (got ${back.status})`)

  const stranger = await get('/auth/login', jsonInit({ email: 'nobody@example.com', password: 'whatever-x' }))
  const strangerBody = await stranger.json()
  const wrongBody = await wrong.json()
  ok(Boolean(strangerBody.error) && strangerBody.error === wrongBody.error,
     'an unknown email is refused in the same words as a wrong password')

  /* -------------------------- the front door ------------------------- *
   * Until this existed the only ways in were an invitation or being the
   * first account on an empty database. What matters about opening it is
   * that nothing else opened with it: a sign-up gets its own workspace
   * and can never reach anybody else's.
   * ------------------------------------------------------------------- */
  const mark = Date.now().toString(36)
  const newcomerEmail = `newcomer-${mark}@signup.test`
  const signedUp = await get('/auth/signup', jsonInit({
    name: 'Newcomer Owner',
    email: newcomerEmail,
    password: 'a-sufficiently-long-passphrase',
    organizationName: `Newcomer Lettings ${mark}`,
  }))
  ok(signedUp.status === 200, `a stranger can start a trial (got ${signedUp.status})`)
  const newcomer = await signedUp.json()
  ok(newcomer.member?.role === 'owner', `and owns the workspace it made (${newcomer.member?.role})`)

  /* The whole point. This session is now the newcomer's, and it must see
     a workspace with nothing in it rather than the seeded portfolio. */
  const theirs = await get('/portfolio').then((r) => r.json())
  ok(theirs.properties.length === 0 && theirs.clients.length === 0,
     `a new workspace opens empty (${theirs.properties.length} properties, ${theirs.clients.length} clients)`)
  ok(theirs.team.length === 1, `holding only the person who made it (${theirs.team.length})`)

  const dupe = await get('/auth/signup', jsonInit({
    name: 'Impostor', email: newcomerEmail,
    password: 'another-long-passphrase', organizationName: 'Not Yours',
  }))
  ok(dupe.status === 409, `an email that already has an account is refused (got ${dupe.status})`)

  const feeble = await get('/auth/signup', jsonInit({
    name: 'Feeble', email: `feeble-${mark}@signup.test`,
    password: 'short', organizationName: 'Feeble',
  }))
  ok(feeble.status === 400, `a password under the floor is refused (got ${feeble.status})`)

  const nameless = await get('/auth/signup', jsonInit({
    name: '', email: `nameless-${mark}@signup.test`,
    password: 'a-sufficiently-long-passphrase', organizationName: 'Nameless',
  }))
  ok(nameless.status === 400, `a sign-up with no name is refused (got ${nameless.status})`)

  // Back to the owner, whose session the rest of this file assumes.
  await get('/auth/login', jsonInit({ email: ownerEmail, password: PASSWORD }))
  const reinstated = await get('/portfolio').then((r) => r.json())
  ok(reinstated.properties.length > 0,
     `signing back in returns the real portfolio (${reinstated.properties.length} properties)`)

  /* ------------------ Google and Apple sign-in ----------------------- *
   * The half that does not need a browser: what is offered, what the
   * redirect actually asks for, and every way the callback can be lied
   * to. The token verifier itself is checked in `npm run check:sso`.
   * ------------------------------------------------------------------- */
  ok(health.sso?.includes('google'), `health reports what is configured (${JSON.stringify(health.sso)})`)

  const offered = await get('/auth/providers').then((r) => r.json())
  ok(offered.providers.length === 1 && offered.providers[0].id === 'google',
     `only configured providers are offered (${offered.providers.map((p) => p.id).join(', ') || 'none'})`)
  ok(offered.providers[0].redirectUri === `http://127.0.0.1:${PORT}/api/auth/oauth/google/callback`,
     `the redirect URI to register is spelled out (${offered.providers[0].redirectUri})`)

  const unconfigured = ssoError(await get('/auth/oauth/apple/start').then((r) => r.text()))
  ok(/Apple sign-in is not set up/.test(unconfigured),
     `a provider with no keys says so rather than half-starting (${unconfigured})`)

  const started = await get('/auth/oauth/google/start')
  ok(started.status === 302, `starting a sign-in redirects (got ${started.status})`)
  const sent = new URL(started.headers.get('location'))
  ok(sent.origin === 'https://accounts.google.com', `to Google (${sent.origin})`)
  ok(sent.searchParams.get('client_id') === SSO_ENV.GOOGLE_CLIENT_ID, 'carrying our client id')
  ok(sent.searchParams.get('response_type') === 'code', 'asking for an authorization code')
  ok(sent.searchParams.get('code_challenge_method') === 'S256'
     && (sent.searchParams.get('code_challenge') ?? '').length > 20, 'with a PKCE challenge')
  ok((sent.searchParams.get('state') ?? '').length > 20, 'and an unguessable state')
  ok((sent.searchParams.get('nonce') ?? '').length > 10, 'and a nonce')
  ok(sent.searchParams.get('redirect_uri') === offered.providers[0].redirectUri,
     'and the redirect URI it advertises')
  ok(/altier_oauth=/.test(cookie), 'the browser is given something to be recognised by')

  const state = sent.searchParams.get('state')
  const callback = (query, init) => get(`/auth/oauth/google/callback?${query}`, init)

  const invented = ssoError(await callback('state=made-up&code=made-up').then((r) => r.text()))
  ok(/already been used, or has expired/.test(invented), `a state we never issued is refused (${invented})`)

  /* The attack this defends against: an attacker starts a flow and hands
     somebody else the finished link, landing them in the attacker's
     account. Without the cookie, the state alone must not be enough. */
  const elsewhere = ssoError(await callback(`state=${encodeURIComponent(state)}&code=x`, { cookie: null }).then((r) => r.text()))
  ok(/started in a different browser/.test(elsewhere),
     `a state without the matching browser is refused (${elsewhere})`)

  const cancelled = ssoError(await callback(`state=${encodeURIComponent(state)}&error=access_denied`).then((r) => r.text()))
  ok(/was cancelled/.test(cancelled), `pressing cancel says so plainly (${cancelled})`)

  const replayed = ssoError(await callback(`state=${encodeURIComponent(state)}&code=x`).then((r) => r.text()))
  ok(/already been used, or has expired/.test(replayed), `and a state is single use (${replayed})`)

  const notLinked = await get('/auth/identities/google', { method: 'DELETE' })
  ok(notLinked.status === 404, `unlinking what was never linked answers 404 (got ${notLinked.status})`)

  const whoami = await get('/auth/me').then((r) => r.json())
  ok(whoami.hasPassword === true && Array.isArray(whoami.identities) && whoami.identities.length === 0,
     'the session reports a password and no linked accounts')

  const portfolio = await get('/portfolio').then((r) => r.json())
  ok(portfolio.properties?.length > 0, `portfolio: ${portfolio.properties?.length} properties, ${portfolio.invoices?.length} invoices`)
  ok(!!portfolio.reminders, 'reminder settings came back')

  const target = portfolio.invoices.find((i) => i.status === 'overdue')
  ok(!!target, `found an overdue charge to pay (${target?.number})`)

  const paid = await get(`/invoices/${target.id}/payment`, { method: 'POST' }).then((r) => r.json())
  const after = paid.invoices.find((i) => i.id === target.id)
  ok(after.status === 'paid' && after.paidAmount === target.amount,
     `payment applied: ${after.status}, ${after.paidAmount} of ${target.amount}`)

  const reread = await get('/portfolio').then((r) => r.json())
  ok(reread.invoices.find((i) => i.id === target.id).status === 'paid', 'still paid on a fresh read')

  const missing = await get('/invoices/does-not-exist/payment', { method: 'POST' })
  ok(missing.status === 404, `unknown invoice answers 404 (got ${missing.status})`)

  const empty = await get(`/clients/${portfolio.clients[0].id}/notes`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '  ' }),
  })
  ok(empty.status === 400, `an empty note answers 400 (got ${empty.status})`)

  /* ------------------------- creating records ------------------------ */
  const json = (body) => ({
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const put = (body) => ({
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const stamp = Date.now().toString(36)

  const property = {
    id: `p-smoke-${stamp}`, code: `SMOKE-${stamp}`, name: 'Smoke Test House',
    type: 'house', mode: 'rental', status: 'available',
    address: { line1: '1 Smoke Road', district: 'Bugolobi', city: 'Kampala', country: 'Uganda', x: 0.4, y: 0.6 },
    bedrooms: 3, bathrooms: 2, sizeSqm: 180, amenities: ['Borehole water', 'Standby generator'],
    price: 2_500_000, currency: 'UGX', managerId: portfolio.team[0].id, rating: 0,
    availableFrom: today, acquiredOn: today, yieldPct: 0, notes: '',
    photoSeed: 1, documents: [], occupancyHistory: [], maintenanceNotes: [],
  }
  const madeProperty = await get('/properties', json(property)).then((r) => r.json())
  const storedProperty = madeProperty.properties?.find((p) => p.id === property.id)
  ok(storedProperty?.amenities?.length === 2,
     `property created with its amenities (${storedProperty?.amenities?.length ?? 'missing'})`)

  /* ---------------------------- the pin ------------------------------ *
   * map_x and map_y were never coordinates — a hash of the district name
   * spread over a square. These are the real thing, and the point of
   * storing them is that they come back unchanged: a pin that drifts is
   * a plumber at the wrong gate.
   * ------------------------------------------------------------------- */
  ok(storedProperty?.address?.lat === null && storedProperty?.address?.lng === null,
     'a property saved without a pin has none, rather than a guess')

  const pinned = { ...property, address: { ...property.address, lat: 0.335412, lng: 32.590118 } }
  const withPin = await get(`/properties/${property.id}`, put(pinned)).then((r) => r.json())
  const located = withPin.properties?.find((p) => p.id === property.id)
  ok(located?.address?.lat === 0.335412 && located?.address?.lng === 32.590118,
     `a dropped pin reads back exactly (${located?.address?.lat}, ${located?.address?.lng})`)

  const offEarth = await get(`/properties/${property.id}`, put({
    ...property, address: { ...property.address, lat: 91, lng: 32 },
  }))
  ok(offEarth.status === 400, `a latitude past the pole is refused (got ${offEarth.status})`)

  const halfPin = await get(`/properties/${property.id}`, put({
    ...property, address: { ...property.address, lat: 0.335, lng: null },
  }))
  const afterHalf = await get('/portfolio').then((r) => r.json())
  ok(halfPin.status === 200
     && afterHalf.properties.find((p) => p.id === property.id)?.address?.lat === null,
     'half a pin is stored as no pin at all')

  const notAPlace = await get(`/properties/${property.id}`, put({
    ...property, address: { ...property.address, lat: 'somewhere', lng: 'over there' },
  }))
  ok(notAPlace.status === 400, `words where a coordinate belongs answer 400 (got ${notAPlace.status})`)

  // Put the pin back so the property ends this run as it was found.
  await get(`/properties/${property.id}`, put(pinned))

  const client = {
    id: `c-smoke-${stamp}`, name: 'Smoke Test Tenant', kind: 'tenant',
    email: 'smoke@example.com', phone: '+256 700 000 000', nationality: 'Ugandan',
    since: today, status: 'prospect', propertyIds: [], idDocuments: [], notes: '',
    emergencyContact: '', communications: [], lifetimeValue: 0, rating: 0,
  }
  const madeClient = await get('/clients', json(client)).then((r) => r.json())
  ok(!!madeClient.clients?.find((c) => c.id === client.id), 'client created')

  /* Two more, because a client holds one home at a time now: the checks
     below that need a second and third tenancy need a second and third
     person to sign them. */
  const second = { ...client, id: `c-other-${stamp}`, name: 'Smoke Test Second', email: 'second@example.com' }
  const third = { ...client, id: `c-third-${stamp}`, name: 'Smoke Test Third', email: 'third@example.com' }
  await get('/clients', json(second))
  await get('/clients', json(third))

  const booking = {
    id: `b-smoke-${stamp}`, reference: `SMOKE-${stamp}`, propertyId: property.id,
    clientId: client.id, mode: 'rental', status: 'in_progress', start: today, end: null,
    rate: 2_500_000, deposit: 2_500_000, advanceMonths: 3, paidThrough: null,
    noticeDays: 60, guests: 2, source: 'direct', checkIn: '12:00', checkOut: '12:00',
    notes: '', createdAt: today,
  }
  const charge = {
    id: `i-smoke-${stamp}`, number: `SMOKE-INV-${stamp}`, propertyId: property.id,
    clientId: client.id, bookingId: booking.id, type: 'advance', issuedOn: today,
    dueOn: today, amount: 7_500_000, earnsFrom: today, earnsTo: plusMonths(today, 3),
    paidAmount: 0, status: 'pending', method: null, paidOn: null, memo: '3-month advance',
  }
  const madeBooking = await get('/bookings', json({ booking, invoices: [charge] })).then((r) => r.json())
  const storedBooking = madeBooking.bookings?.find((b) => b.id === booking.id)
  ok(storedBooking?.end === null, `open-ended rental kept its null end (${storedBooking?.end})`)
  const opening = madeBooking.invoices?.filter((i) => i.bookingId === booking.id) ?? []
  ok(opening.some((i) => i.type === 'advance' && i.amount === 7_500_000)
     && opening.some((i) => i.type === 'deposit' && i.amount === 2_500_000) && opening.length === 2,
     `the server raises the opening charges itself (${opening.map((i) => `${i.type} ${i.amount}`).join(', ')})`)
  ok(!madeBooking.invoices?.some((i) => i.id === charge.id), 'and takes none from the request')

  /* An agreement sent with no rate and no charges. It used to be stored
     exactly as written: a unit let at nothing, with nothing billed for
     it, and no sign on any screen that anything was wrong. The property
     is what it costs, so the property is what the bill comes from. */
  const priced = portfolio.properties.find((p) => p.id !== property.id && p.status === 'available')
  if (priced) {
    const nights = 4
    const from = plusDays(today, 30)
    const to = plusDays(from, nights)
    const free = {
      id: `b-free-${stamp}`, reference: `FREE-${stamp}`, propertyId: priced.id,
      clientId: second.id, mode: priced.mode === 'rental' ? 'long_term' : priced.mode,
      status: 'upcoming', start: from, end: to,
      rate: 0, deposit: undefined, advanceMonths: 0, paidThrough: null, noticeDays: 0,
      guests: 2, source: 'direct', checkIn: '15:00', checkOut: '11:00',
      notes: '', createdAt: today,
    }
    const billed = await get('/bookings', json({ booking: free, invoices: [] })).then((r) => r.json())
    const stored = billed.bookings?.find((b) => b.id === free.id)
    ok(stored?.rate === priced.price,
       `an agreement with no rate takes the property's (${stored?.rate} vs ${priced.price})`)
    ok((stored?.deposit ?? 0) > 0, `and, with none given, a deposit proportional to it (${stored?.deposit})`)

    const raised = (billed.invoices ?? []).filter((i) => i.bookingId === free.id)
    ok(raised.length >= 2, `charges are raised rather than none at all (${raised.length})`)
    const rent = raised.find((i) => i.type !== 'deposit')
    const expected = free.mode === 'short_stay' ? priced.price * nights : priced.price
    ok(rent?.amount === expected,
       `and the amount is the property's price (${rent?.amount} vs ${expected})`)

    await get(`/bookings/${free.id}`, { method: 'DELETE' })
  }
  /* Occupied means somebody lives there. Until they check in, an agreement
     holds the unit for them — which is what reserved says. */
  ok(madeBooking.properties?.find((p) => p.id === property.id)?.status === 'reserved',
     'the agreement reserves the unit until somebody arrives')

  /* An agreement must never half-land: a bad charge has to take the whole
     write with it, or a unit shows occupied against a tenancy that isn't. */
  const secondProperty = { ...property, id: `p-rb-${stamp}`, code: `RB-${stamp}`, status: 'available' }
  await get('/properties', json(secondProperty))
  const doomed = await get('/bookings', json({
    booking: {
      ...booking, id: `b-rb-${stamp}`, propertyId: secondProperty.id, clientId: third.id,
      mode: 'long_term', start: today, end: '2020-01-01',
    },
  }))
  ok(doomed.status === 400, `an agreement that ends before it starts is refused as 400 (got ${doomed.status})`)
  const negative = await get('/bookings', json({
    booking: { ...booking, id: `b-rb-${stamp}`, propertyId: secondProperty.id, clientId: third.id, rate: -5 },
  }))
  ok(negative.status === 400, `and so is a negative rent (got ${negative.status})`)
  const afterRollback = await get('/portfolio').then((r) => r.json())
  ok(afterRollback.properties.find((p) => p.id === secondProperty.id)?.status === 'available',
     'the rejected agreement left the property untouched')
  ok(!afterRollback.bookings.find((b) => b.id === `b-rb-${stamp}`), 'the rejected agreement stored no row')

  const malformed = await get('/properties', json({ id: 'x', name: '' }))
  ok(malformed.status === 400, `a property with no name answers 400 (got ${malformed.status})`)

  /* ---------------------- one home at a time ------------------------- *
   * A client who has not moved out cannot be placed somewhere else. It
   * is nearly always the wrong name picked off a list, and it would
   * raise a second set of charges — rent for two homes, from one
   * mis-click. Refused here, not just greyed out in the form.
   * ------------------------------------------------------------------- */
  const spareProperty = { ...property, id: `p-second-${stamp}`, code: `SEC-${stamp}`, status: 'available' }
  await get('/properties', json(spareProperty))

  const secondHome = {
    ...booking, id: `b-second-${stamp}`, reference: `SECOND-${stamp}`,
    propertyId: spareProperty.id, mode: 'long_term', status: 'upcoming',
    start: plusDays(today, 7), end: plusMonths(plusDays(today, 7), 12),
  }
  const twoHomes = await get('/bookings', json({ booking: secondHome, invoices: [] }))
  ok(twoHomes.status === 409,
     `a client still in one home is refused a second (got ${twoHomes.status})`)
  const refusalText = await twoHomes.json().then((b) => b.error ?? '').catch(() => '')
  ok(refusalText.includes(property.name),
     `and the refusal names the home they are in (${refusalText.slice(0, 80)})`)

  const afterRefusal = await get('/portfolio').then((r) => r.json())
  ok(!afterRefusal.bookings.find((b) => b.id === secondHome.id),
     'the refused agreement stored nothing')
  ok(afterRefusal.properties.find((p) => p.id === spareProperty.id)?.status === 'available',
     'and left the other unit free')

  /* The same unit is not a second home — renewing a lease, or a guest
     extending, is the home they are already in. */
  const renewal = {
    ...booking, id: `b-renew-${stamp}`, reference: `RENEW-${stamp}`,
    mode: 'long_term', status: 'upcoming',
    start: plusMonths(today, 12), end: plusMonths(today, 24),
  }
  /* The running agreement here is an open-ended rental, so anything later
     on this unit overlaps it. The point stands — the same unit is not a
     second home — and it shows in what the refusal is about: the overlap,
     never "still in". */
  const renewed = await get('/bookings', json({ booking: renewal, invoices: [] }))
  const renewedBody = await renewed.json()
  ok(renewed.status === 409 && /already let/.test(renewedBody.error ?? '')
     && !/still in/.test(renewedBody.error ?? ''),
     `the same unit is refused only as an overlap, never as a second home (got ${renewed.status})`)

  /* ------------------------- arriving and leaving -------------------- *
   * The two moments the business turns on, and until now there was no
   * way to record either — an agreement went from upcoming to running by
   * the calendar alone, and ending one was the only way to close it.
   * ------------------------------------------------------------------- */
  const arrivedOn = plusDays(today, -1)
  const notYet = await get(`/bookings/${booking.id}/check-out`, json({ on: today }))
  ok(notYet.status === 409, `you cannot check out somebody who never arrived (got ${notYet.status})`)

  const arrived = await get(`/bookings/${booking.id}/check-in`, json({ on: arrivedOn }))
  ok(arrived.status === 200, `checking in is accepted (got ${arrived.status})`)
  const afterArrival = await arrived.json()
  const running = afterArrival.bookings.find((b) => b.id === booking.id)
  ok(running?.arrivedOn === arrivedOn,
     `and the day they actually came is what is stored (${running?.arrivedOn})`)
  ok(running?.status === 'in_progress', `the agreement is running (${running?.status})`)
  ok(afterArrival.properties.find((p) => p.id === property.id)?.status === 'occupied',
     'and the unit is held')

  const alreadyIn = await get(`/bookings/${booking.id}/check-in`, json({ on: today }))
  ok(alreadyIn.status === 409, `checking in twice is refused (got ${alreadyIn.status})`)

  const backwards = await get(`/bookings/${booking.id}/check-out`, json({ on: plusDays(arrivedOn, -3) }))
  ok(backwards.status === 409, `leaving before arriving is refused (got ${backwards.status})`)

  const leftOn = today
  const left = await get(`/bookings/${booking.id}/check-out`, json({ on: leftOn }))
  ok(left.status === 200, `checking out is accepted (got ${left.status})`)
  const afterDeparture = await left.json()
  const departed = afterDeparture.bookings.find((b) => b.id === booking.id)
  ok(departed?.departedOn === leftOn, `the departure date is stored (${departed?.departedOn})`)
  ok(departed?.status === 'completed', `the agreement is closed (${departed?.status})`)
  const freed = afterDeparture.properties.find((p) => p.id === property.id)
  ok(freed?.status === 'available' && freed?.availableFrom === leftOn,
     `and the unit is free from the day they went (${freed?.status}, ${freed?.availableFrom})`)
  ok(typeof afterDeparture.settled?.outstanding === 'number',
     `check-out says what is still owed (${afterDeparture.settled?.outstanding})`)
  const depositOf = (from) => from.invoices.find((i) => i.bookingId === booking.id && i.type === 'deposit')
  ok(depositOf(afterArrival)?.paidAmount === 0 && !depositOf(afterDeparture),
     'and a deposit that was never paid is no longer asked for')

  /* ------------------ the bill follows the days spent ---------------- *
   * A stay is priced before anybody has stayed in it. What somebody
   * actually owes is knowable only at the door on the way out, so a
   * departure reconciles the two — and does it by raising a new document
   * rather than editing a charge that was already sent.
   * ------------------------------------------------------------------- */
  const stayProperty = {
    ...property, id: `p-stay-${stamp}`, code: `STAY-${stamp}`,
    status: 'available', mode: 'short_stay', price: 200_000,
  }
  await get('/properties', json(stayProperty))

  /* Each scenario on a unit of its own. They all sit within the same week,
     and on one unit they overlapped — which is now refused, as it should
     always have been. */
  const unitFor = async (label) => {
    const unit = { ...stayProperty, id: `p-${label}-${stamp}`, code: `${label.toUpperCase()}-U-${stamp}` }
    await get('/properties', json(unit))
    return unit
  }

  const runStay = async (label, { nights, leaveAfter, rate = 200_000 }) => {
    const from = plusDays(today, -Math.max(nights, leaveAfter))
    const unit = await unitFor(label)
    const stayBooking = {
      id: `b-${label}-${stamp}`, reference: `${label.toUpperCase()}-${stamp}`,
      propertyId: unit.id, clientId: third.id, mode: 'short_stay',
      status: 'in_progress', start: from, end: plusDays(from, nights),
      rate, deposit: 0, advanceMonths: 0, paidThrough: null, noticeDays: 0,
      guests: 2, source: 'direct', checkIn: '15:00', checkOut: '11:00',
      notes: '', createdAt: today,
    }
    const opened = await get('/bookings', json({ booking: stayBooking })).then((r) => r.json())
    const sent = opened.invoices.find((i) => i.bookingId === stayBooking.id)
    await get(`/bookings/${stayBooking.id}/check-in`, json({ on: from }))
    const out = await get(`/bookings/${stayBooking.id}/check-out`, json({ on: plusDays(from, leaveAfter) }))
    const body = await out.json()
    return {
      booking: stayBooking,
      sent,
      settled: body.settled,
      raised: (body.invoices ?? []).filter(
        (i) => i.bookingId === stayBooking.id && i.id !== sent.id,
      ),
    }
  }

  /* Seven nights booked, three slept. Four nights of somebody else's
     money is sitting on the ledger and has to come back. */
  const early = await runStay('early', { nights: 7, leaveAfter: 3 })
  ok(early.settled?.credit === 800_000,
     `leaving four nights early credits those four nights (${early.settled?.credit})`)
  ok(early.settled?.due === 0, `and charges nothing further (${early.settled?.due})`)
  ok(early.settled?.daysStayed === 3, `three nights in residence (${early.settled?.daysStayed})`)
  const creditNote = early.raised.find((i) => i.type === 'credit_note')
  ok(!!creditNote, `a credit note is raised, not an edit to the original charge (${early.raised.length} raised)`)
  ok(creditNote?.amount === 800_000, `carrying the four nights (${creditNote?.amount})`)
  ok(creditNote?.amount > 0, 'stored as a positive amount, as the column requires')
  ok(creditNote?.bookingId === early.booking.id, 'and tied to the agreement it adjusts')
  ok(creditNote?.status === 'paid' && creditNote?.payments.every((x) => x.method === 'credit'),
     'and put against the bill nobody had paid, so no refund is owed for money never received')
  ok(early.settled?.outstanding === 600_000,
     `the account nets down to the nights actually slept (${early.settled?.outstanding})`)

  /* The original charge is untouched. A bill that quietly changes after
     it was sent is not a bill, and this is the assertion that keeps it
     that way. */
  const ledger = await get('/portfolio').then((r) => r.json())
  const original = ledger.invoices.find((i) => i.id === early.sent.id)
  ok(original?.amount === 1_400_000,
     `the charge that was sent still says what it said (${original?.amount})`)

  /* Booked four nights, stayed six. The two nights nobody paid for are
     charged at the rate that was already running. */
  const over = await runStay('over', { nights: 4, leaveAfter: 6 })
  ok(over.settled?.due === 400_000, `two nights beyond the agreement are charged (${over.settled?.due})`)
  ok(over.settled?.credit === 0, `and nothing is refunded (${over.settled?.credit})`)
  const extra = over.raised.find((i) => i.type !== 'credit_note')
  ok(extra?.amount === 400_000, `the extra charge carries the two nights (${extra?.amount})`)
  ok(over.settled?.outstanding === 1_200_000,
     `and the account comes to all six nights (${over.settled?.outstanding})`)

  /* A departure the manager decides not to reconcile — a late
     cancellation nobody is refunding. The flag is the whole decision;
     the amount is never taken from the browser. */
  const waivedFrom = plusDays(today, -7)
  const waivedUnit = await unitFor('waived')
  const waivedBooking = {
    id: `b-waived-${stamp}`, reference: `WAIVED-${stamp}`,
    propertyId: waivedUnit.id, clientId: third.id, mode: 'short_stay',
    status: 'in_progress', start: waivedFrom, end: plusDays(waivedFrom, 7),
    rate: 200_000, deposit: 0, advanceMonths: 0, paidThrough: null, noticeDays: 0,
    guests: 2, source: 'direct', checkIn: '15:00', checkOut: '11:00',
    notes: '', createdAt: today,
  }
  await get('/bookings', json({ booking: waivedBooking }))
  await get(`/bookings/${waivedBooking.id}/check-in`, json({ on: waivedFrom }))
  const waived = await get(`/bookings/${waivedBooking.id}/check-out`,
                           json({ on: plusDays(waivedFrom, 2), settle: false })).then((r) => r.json())
  ok(waived.settled?.credit === 0, `settling can be waived (${waived.settled?.credit})`)
  ok(waived.settled?.adjusted === 0, 'and then nothing at all is raised')
  ok(waived.settled?.outstanding === 1_400_000,
     `the agreed figure stands (${waived.settled?.outstanding})`)
  ok(waived.settled?.daysStayed === 2,
     `and the days are still counted and reported, just not billed on (${waived.settled?.daysStayed})`)

  /* An amount proposed by the caller is ignored: the settlement is worked
     out from the ledger, or it is worth nothing. */
  const forgedFrom = plusDays(today, -7)
  const forgedUnit = await unitFor('forged')
  const forgedBooking = { ...waivedBooking, id: `b-forged-${stamp}`, reference: `FORGED-${stamp}`, propertyId: forgedUnit.id, start: forgedFrom, end: plusDays(forgedFrom, 7) }
  await get('/bookings', json({ booking: forgedBooking }))
  await get(`/bookings/${forgedBooking.id}/check-in`, json({ on: forgedFrom }))
  const forged = await get(`/bookings/${forgedBooking.id}/check-out`, json({
    on: plusDays(forgedFrom, 3), settle: true, credit: 99_000_000, due: 0,
  })).then((r) => r.json())
  ok(forged.settled?.credit === 800_000,
     `a credit the caller asked for is ignored in favour of the days (${forged.settled?.credit})`)

  for (const id of [`b-early-${stamp}`, `b-over-${stamp}`, `b-waived-${stamp}`, `b-forged-${stamp}`]) {
    await get(`/bookings/${id}`, { method: 'DELETE' })
  }

  /* And now that they have actually moved out, the home that was refused
     a moment ago is theirs to take. That is the whole rule: not "one
     home ever", but "one at a time". */
  const nowAllowed = await get('/bookings', json({ booking: secondHome, invoices: [] }))
  ok(nowAllowed.status === 200,
     `once they have moved out, the next home is allowed (got ${nowAllowed.status})`)
  const placed = await nowAllowed.json()
  ok(!!placed.bookings?.find((b) => b.id === secondHome.id), 'and the agreement is on file')
  await get(`/bookings/${secondHome.id}`, { method: 'DELETE' })

  /* ------------------------ editing and removal ---------------------- */
  const renamed = await get(`/clients/${client.id}`, put({ ...client, name: 'Renamed Tenant', status: 'active' }))
    .then((r) => r.json())
  ok(renamed.clients?.find((c) => c.id === client.id)?.name === 'Renamed Tenant', 'client edit persisted')

  /* A client with charges behind them must not be deletable — that history
     is the record of what was owed and paid. */
  const refused = await get(`/clients/${client.id}`, { method: 'DELETE' })
  ok(refused.status === 409, `a client with history refuses deletion as 409 (got ${refused.status})`)
  const stillThere = await get('/portfolio').then((r) => r.json())
  ok(!!stillThere.clients.find((c) => c.id === client.id), 'the refused client is still there')

  /* The same rule for a property. It used to delete every charge on the
     unit first, paid ones included, so removing a property erased money
     that had actually moved. */
  const chargesBefore = stillThere.invoices.filter((i) => i.propertyId === property.id).length
  const propRefused = await get(`/properties/${property.id}`, { method: 'DELETE' })
  ok(propRefused.status === 409, `a property with history refuses deletion as 409 (got ${propRefused.status})`)
  const propKept = await get('/portfolio').then((r) => r.json())
  ok(propKept.invoices.filter((i) => i.propertyId === property.id).length === chargesBefore
     && chargesBefore > 0,
     `and its charges are untouched (${chargesBefore})`)

  /* Over is over: the terms of a finished tenancy are what was billed. */
  const lateEdit = await get(`/bookings/${booking.id}`, put({ ...booking, rate: 9_000_000, notes: 'left keys' }))
    .then((r) => r.json())
  const afterEdit = lateEdit.bookings?.find((b) => b.id === booking.id)
  ok(afterEdit?.rate === 2_500_000 && afterEdit?.notes === 'left keys',
     `a finished agreement keeps its rent and takes a note (${afterEdit?.rate})`)
  const calledOff = await get(`/bookings/${booking.id}/cancel`, json({}))
  ok(calledOff.status === 409, `and cannot be cancelled after the fact (got ${calledOff.status})`)

  /* Somebody stayed in this one — checked in, checked out, credited — so
     it is history. Deleting used to destroy its unpaid charges and its
     pending credit note and orphan the rest; it is refused now, and ended
     instead. Status is checked first: these assertions used to read a
     refusal's body as if it were a portfolio, find nothing in it, and
     pass. */
  const keptStay = await get(`/bookings/${booking.id}`, { method: 'DELETE' })
  ok(keptStay.status === 409, `an agreement somebody stayed in refuses deletion as 409 (got ${keptStay.status})`)
  const afterKeep = await get('/portfolio').then((r) => r.json())
  ok(!!afterKeep.bookings.find((b) => b.id === booking.id), 'and it is still on file')
  ok(afterKeep.invoices.some((i) => i.bookingId === booking.id && i.type === 'credit_note'),
     'with its credit note on the account')

  /* A mistake — nobody arrived, nothing paid — is what deleting is for,
     and its charges go with it rather than leaving arrears nobody owes. */
  const mistake = {
    ...booking, id: `b-mistake-${stamp}`, reference: `MISTAKE-${stamp}`,
    status: 'upcoming', start: plusMonths(today, 6), end: plusMonths(today, 18),
    arrivedOn: null, departedOn: null,
  }
  const madeMistake = await get('/bookings', json({ booking: mistake, invoices: [] }))
  ok(madeMistake.status === 200, `a mistaken agreement can be recorded (got ${madeMistake.status})`)
  const mistakeCharges = (await madeMistake.json()).invoices
    .filter((i) => i.bookingId === mistake.id).map((i) => i.id)
  const unmade = await get(`/bookings/${mistake.id}`, { method: 'DELETE' })
  ok(unmade.status === 200, `and deleted (got ${unmade.status})`)
  const afterUnmade = await unmade.json()
  ok(!afterUnmade.bookings.find((b) => b.id === mistake.id), 'leaving no agreement behind')
  ok(mistakeCharges.length > 0
     && mistakeCharges.every((id) => !afterUnmade.invoices.find((i) => i.id === id)),
     `and none of the ${mistakeCharges.length} charges it raised`)


  /* ------------------------ money in and out -------------------------- *
   * Part payments, receipts, cancelled payments, deposits held, kept and
   * returned, and a cancelled agreement that leaves nobody chased.
   * ------------------------------------------------------------------- */
  {
    const unit = { ...property, id: `p-led-${stamp}`, status: 'available', mode: 'rental', price: 1_000_000 }
    await get('/properties', json(unit))
    const payer = { ...client, id: `c-led-${stamp}`, name: 'Ledger Tenant', email: `led-${stamp}@example.com` }
    await get('/clients', json(payer))
    const lease = {
      ...booking, id: `b-led-${stamp}`, propertyId: unit.id, clientId: payer.id,
      rate: 1_000_000, deposit: 1_000_000, advanceMonths: 1, start: today, end: null,
    }
    const read = async (res) => {
      const body = await res.json()
      const mine = (body.invoices ?? []).filter((i) => i.bookingId === lease.id)
      return { status: res.status, body, mine, of: (type) => mine.find((i) => i.type === type) }
    }
    let at = await read(await get('/bookings', json({ booking: lease })))
    const rent = at.mine.find((i) => i.type !== 'deposit')
    const deposit = at.of('deposit')

    at = await read(await get(`/invoices/${rent.id}/payment`, json({ amount: 400_000, method: 'mobile_money', provider: 'MTN', reference: `MM${stamp}` })))
    let now = at.mine.find((i) => i.id === rent.id)
    ok(now.paidAmount === 400_000 && now.status === 'partial', `a part payment leaves the rest owing (${now.paidAmount}, ${now.status})`)
    ok(/^RCT-\d{5}$/.test(now.payments[0]?.number ?? ''), `and gets a receipt number (${now.payments[0]?.number})`)
    const tooMuch = await get(`/invoices/${rent.id}/payment`, json({ amount: 600_001 }))
    ok(tooMuch.status === 400, `more than is owed is refused (got ${tooMuch.status})`)
    const future = await get(`/invoices/${rent.id}/payment`, json({ amount: 1, paidOn: plusDays(today, 2) }))
    ok(future.status === 400, `and so is a payment dated ahead (got ${future.status})`)
    const invented = await get(`/invoices/${rent.id}/payment`, json({ amount: 1, method: 'credit' }))
    ok(invented.status === 400, `and a method only the ledger may write (got ${invented.status})`)

    const [a, b] = await Promise.all([1, 2].map(() => get(`/invoices/${rent.id}/payment`, json({ amount: 600_000 }))))
    ok([a.status, b.status].sort().join() === '200,409', `the same balance paid twice at once is taken once (${a.status}, ${b.status})`)
    at = await read(await get('/portfolio'))
    now = at.mine.find((i) => i.id === rent.id)
    ok(now.paidAmount === 1_000_000 && now.payments.length === 2, `and settles the charge with two receipts (${now.paidAmount})`)

    const noReason = await get(`/payments/${now.payments[1].id}/void`, json({}))
    ok(noReason.status === 400, `cancelling a payment needs a reason (got ${noReason.status})`)
    at = await read(await get(`/payments/${now.payments[1].id}/void`, json({ reason: 'Entered twice' })))
    now = at.mine.find((i) => i.id === rent.id)
    ok(now.paidAmount === 400_000 && now.payments.length === 2 && now.payments.some((x) => x.voided?.reason === 'Entered twice'),
       'a cancelled payment stays on record and stops counting')

    await get(`/invoices/${deposit.id}/payment`, json({ method: 'cash' }))
    at = await read(await get(`/bookings/${lease.id}/deposit/deduct`, json({ amount: 150_000, reason: 'Broken window' })))
    const damage = at.of('maintenance_recharge')
    ok(damage?.amount === 150_000 && damage?.status === 'paid' && damage?.payments[0]?.method === 'deposit',
       'a deduction is a charge the tenant can read, settled from the deposit')
    const overRefund = await get(`/bookings/${lease.id}/deposit/refund`, json({ amount: 850_001 }))
    ok(overRefund.status === 400, `no more than is held can go back (got ${overRefund.status})`)
    at = await read(await get(`/bookings/${lease.id}/deposit/refund`, json({ method: 'cash' })))
    const back = at.of('deposit').payments.find((x) => x.kind === 'refund')
    ok(back?.amount === 850_000 && /^RFD-/.test(back?.number), `the rest is returned with its own number (${back?.amount}, ${back?.number})`)
    const again = await get(`/bookings/${lease.id}/deposit/refund`, json({}))
    ok(again.status === 409, `and only once (got ${again.status})`)
    const undo = await get(`/payments/${at.of('deposit').payments.find((x) => x.kind === 'payment').id}/void`, json({ reason: 'x' }))
    ok(undo.status === 409, `a deposit already returned cannot be un-received (got ${undo.status})`)

    at = await read(await get('/invoices', json({ bookingId: lease.id, type: 'utilities', amount: 80_000, memo: 'Water, March' })))
    const water = at.of('utilities')
    ok(water?.amount === 80_000, 'a water bill can be charged')
    const forgedType = await get('/invoices', json({ bookingId: lease.id, type: 'credit_note', amount: 80_000, memo: 'x' }))
    ok(forgedType.status === 400, `a credit note cannot be raised by hand (got ${forgedType.status})`)
    at = await read(await get(`/invoices/${water.id}/waive`, json({ reason: 'Meter fault' })))
    ok(at.mine.find((i) => i.id === water.id)?.status === 'paid'
       && at.mine.some((i) => i.type === 'credit_note' && i.amount === 80_000 && i.status === 'paid'),
       'and written off, with a credit note that answers for it')

    /* Notice, and an agreement called off before anybody arrives. */
    const early = await get(`/bookings/${lease.id}/notice`, json({ leavingOn: plusDays(today, -3) }))
    ok(early.status === 400, `nobody can leave before they gave notice (got ${early.status})`)
    at = await read(await get(`/bookings/${lease.id}/notice`, json({ leavingOn: plusDays(today, 60) })))
    ok(at.body.bookings.find((x) => x.id === lease.id)?.leavingOn === plusDays(today, 60), 'notice records the day they leave')
    at = await read(await get(`/bookings/${lease.id}/notice`, { method: 'DELETE' }))
    ok(at.body.bookings.find((x) => x.id === lease.id)?.leavingOn === null, 'and can be withdrawn')
    at = await read(await get(`/bookings/${lease.id}/cancel`, json({ reason: 'Changed their mind' })))
    ok(at.body.bookings.find((x) => x.id === lease.id)?.status === 'cancelled', 'an agreement nobody moved in on can be cancelled')
    const owing = at.mine.filter((i) => i.type !== 'credit_note' && i.paidAmount < i.amount)
    ok(owing.length === 0, `and nobody is chased for it afterwards (${owing.length} still open)`)
    const refund = at.mine.filter((i) => i.type === 'credit_note').reduce((n, i) => n + i.amount - i.paidAmount, 0)
    ok(refund === 400_000 + 150_000, `what they had paid is owed back (${refund})`)

    /* ------------------------- expenses -------------------------- */
    const spent = await get('/expenses', json({
      propertyId: unit.id, category: 'insurance', description: 'Fire cover', amount: 300_000, spentOn: today,
    })).then((r) => r.json())
    const cost = spent.expenses?.find((x) => x.propertyId === unit.id)
    ok(cost?.amount === 300_000, 'an expense is recorded')
    const dropped = await get(`/expenses/${cost.id}`, { method: 'DELETE' }).then((r) => r.json())
    ok(!dropped.expenses.some((x) => x.id === cost.id), 'and removed')

    /* ------------------------- documents ------------------------- */
    const pdf = Buffer.from('%PDF-1.4\n%smoke\n')
    const send = (path, bytes) => get(path, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes })
    const filed = await send(`/properties/${unit.id}/documents?name=Lease%20copy&category=lease`, pdf)
    ok(filed.status === 200, `a document uploads (got ${filed.status})`)
    const doc = (await filed.json()).properties.find((x) => x.id === unit.id)?.documents[0]
    ok(doc?.hasFile === true && doc?.name === 'Lease copy', 'and is listed with its file')
    const fetched = await get(`/documents/${doc.id}/file`)
    ok(fetched.status === 200 && Buffer.from(await fetched.arrayBuffer()).equals(pdf), 'the file comes back byte for byte')
    ok(/attachment/.test(fetched.headers.get('content-disposition') ?? '')
       && fetched.headers.get('x-content-type-options') === 'nosniff', 'as a download, never as a page')
    const page = await send(`/properties/${unit.id}/documents?name=x&category=lease`, Buffer.from('<html><script>1</script>'))
    ok(page.status === 400, `a web page dressed as a document is refused (got ${page.status})`)
    const huge = await send(`/properties/${unit.id}/documents?name=x&category=lease`, Buffer.alloc(4 * 1024 * 1024 + 10, 1))
    ok(huge.status === 413, `and so is one too large (got ${huge.status})`)
    const removed = await get(`/documents/${doc.id}`, { method: 'DELETE' })
    ok(removed.status === 200 && (await get(`/documents/${doc.id}/file`)).status === 404, 'and it can be deleted')

    /* --------------- business details and what was read ----------- */
    const named = await get('/settings/business', put({ name: 'Smoke Homes', phone: '0700', email: '', address: 'Kampala', tin: '1000', paymentDetails: 'MTN 0700' })).then((r) => r.json())
    ok(named.business?.paymentDetails === 'MTN 0700', 'the business details are kept')
    await get('/notifications/read', json({ ids: ['n-1', 'n-2'], state: 'read' }))
    await get('/notifications/read', json({ ids: ['n-2'], state: 'dismissed' }))
    const reads = await get('/notifications/read', json({ ids: ['n-1'], state: 'unread' })).then((r) => r.json())
    ok(reads.reads?.length === 1 && reads.reads[0].id === 'n-2' && reads.reads[0].dismissed, 'what was read stays read')

    /* ------------------ ids that belong to somebody else ---------- */
    const stranger = await get('/properties', json({ ...unit, id: `p-x-${stamp}`, managerId: 'tm-nobody' }))
    ok(stranger.status === 400, `a manager who is not on the team is refused (got ${stranger.status})`)
    const long = await get('/clients', json({ ...payer, id: `c-x-${stamp}`, notes: 'x'.repeat(5000) }))
    ok(long.status === 400, `and so is a note of five thousand letters (got ${long.status})`)
    const twice = await get('/clients', json(payer))
    ok(twice.status === 409, `and the same record saved twice (got ${twice.status})`)
  }

  /* A client and a property with no history at all can go. The ones above
     are now history, so these are fresh. */
  const cleanClient = {
    ...client, id: `c-clean-${stamp}`, name: 'Clean Record', email: `clean-${stamp}@example.com`,
  }
  await get('/clients', json(cleanClient))
  const gone = await get(`/clients/${cleanClient.id}`, { method: 'DELETE' })
  ok(gone.status === 200, `a client with no history deletes (got ${gone.status})`)

  const cleanProperty = { ...property, id: `p-clean-${stamp}`, code: `CLEAN-${stamp}` }
  await get('/properties', json(cleanProperty))
  const propGone = await get(`/properties/${cleanProperty.id}`, { method: 'DELETE' })
  ok(propGone.status === 200, `a property with no history deletes (got ${propGone.status})`)

  /* -------------------------------- team ----------------------------- */
  const member = {
    id: `tm-smoke-${stamp}`, name: 'Smoke Manager', role: 'manager',
    title: 'Property Manager', email: `smoke-${stamp}@altier.co.ug`,
    phone: '+256 700 111 222', since: today,
  }
  const added = await get('/team', json(member)).then((r) => r.json())
  ok(!!added.team?.find((m) => m.id === member.id), 'team member added')

  const promoted = await get(`/team/${member.id}`, put({ ...member, role: 'accountant' })).then((r) => r.json())
  ok(promoted.team?.find((m) => m.id === member.id)?.role === 'accountant', 'team member role changed')

  /* Someone holding properties cannot simply be removed — the properties
     would be left without a manager. */
  const holder = added.team.find((m) => portfolio.properties.some((p) => p.managerId === m.id))
  if (holder) {
    const blocked = await get(`/team/${holder.id}`, { method: 'DELETE' })
    ok(blocked.status === 409, `a member managing properties refuses removal as 409 (got ${blocked.status})`)
  }

  const removed = await get(`/team/${member.id}`, { method: 'DELETE' })
  ok(removed.status === 200, `an unencumbered team member is removed (got ${removed.status})`)

  /* --------------------------- who does the job ---------------------- *
   * A new job used to be assigned to a seeded identifier that does not
   * exist in a real workspace. It goes to whoever logged it unless
   * somebody is named, and it can be handed on afterwards.
   * ------------------------------------------------------------------- */
  const logged = await get('/maintenance', json({
    propertyId: portfolio.properties[0].id,
    title: `Smoke job ${stamp}`,
    description: 'Raised by the smoke test.',
    priority: 'medium',
    vendor: 'Test Vendor',
    dueOn: plusDays(today, 7),
    estimatedCost: 450_000,
  })).then((r) => r.json())
  const job = logged.maintenance.find((m) => m.title === `Smoke job ${stamp}`)
  ok(!!job, 'a maintenance job can be raised')
  ok(logged.team.some((t) => t.id === job?.assigneeId),
     `and lands with somebody who exists (${job?.assigneeId})`)

  ok(job?.estimatedCost === 450_000,
     `carrying the estimate it was given (${job?.estimatedCost})`)

  /* Completing used to copy the estimate into the actual cost, so the
     spend figure was a sum of guesses. It is asked for now, and absent
     means absent. */
  const closedBlind = await get(`/maintenance/${job.id}/status`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'completed' }),
  }).then((r) => r.json())
  const blind = closedBlind.maintenance.find((m) => m.id === job.id)
  ok(blind?.actualCost === null,
     `closing without a figure leaves it uninvoiced rather than guessing (${blind?.actualCost})`)

  const closedWithCost = await get(`/maintenance/${job.id}/status`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'completed', actualCost: 512_000 }),
  }).then((r) => r.json())
  const invoiced = closedWithCost.maintenance.find((m) => m.id === job.id)
  ok(invoiced?.actualCost === 512_000, `and the figure given is what is stored (${invoiced?.actualCost})`)
  ok(invoiced?.timeline?.some((e) => e.label.includes('512,000')),
     'with the amount on its timeline')

  await get(`/maintenance/${job.id}/status`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'in_progress' }),
  })

  const other = logged.team.find((t) => t.id !== job?.assigneeId && t.role !== 'tenant')
  if (job && other) {
    const handed = await get(`/maintenance/${job.id}/assignee`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assigneeId: other.id }),
    })
    ok(handed.status === 200, `and be handed to a colleague (got ${handed.status})`)
    const after = (await handed.json()).maintenance.find((m) => m.id === job.id)
    ok(after?.assigneeId === other.id, `who now has it (${after?.assigneeId})`)
    ok(after?.timeline?.some((e) => e.label.includes(other.name)),
       'with the handover on its timeline')

    const stranger = await get(`/maintenance/${job.id}/assignee`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assigneeId: 'om-somebody-elses-staff' }),
    })
    ok(stranger.status === 404,
       `but not to somebody outside this workspace (got ${stranger.status})`)
  }

  /* ------------------------- seats and invitations ------------------- *
   * The subscription decides how many people can work here, and this is
   * the check that the number is counted where the rows are rather than
   * believed from the browser. The sample workspace is Professional: ten
   * seats, seven of them already taken by the seeded team.
   * ------------------------------------------------------------------- */
  const workspace = await get('/workspace').then((r) => r.json())
  ok(workspace.seats?.plan === 'professional' && workspace.seats?.limit === 10,
     `the plan and its seat count come back (${workspace.seats?.planLabel}, ${workspace.seats?.limit})`)
  const spent = workspace.seats.used
  ok(spent === portfolio.team.length,
     `every member of the team holds one (${spent} seats, ${portfolio.team.length} people)`)
  ok(workspace.seats.remaining === workspace.seats.limit - spent,
     `and what is left is the difference (${workspace.seats.remaining})`)

  const invitee = `invited-${stamp}@altier.co.ug`
  const invited = await get('/workspace/invitations', json({
    email: invitee, role: 'manager', title: 'Lettings',
  })).then((r) => r.json())
  ok(!!invited.link && invited.link.includes('/join/'),
     'inviting somebody hands back a link to pass on')
  ok(invited.seats.used === spent + 1,
     `a pending invitation holds a seat (${invited.seats.used} of ${invited.seats.limit})`)
  ok(invited.invitations.some((i) => i.email === invitee), 'and it is listed as outstanding')

  const twice = await get('/workspace/invitations', json({ email: invitee, role: 'staff' }))
  ok(twice.status === 409, `inviting the same address twice is refused (got ${twice.status})`)

  /* Fill the plan, then ask for one more. The refusal is a 402 rather
     than a 403: nothing is wrong, the workspace has simply run out. */
  const filler = []
  while (true) {
    const seats = await get('/workspace').then((r) => r.json())
    if (seats.seats.remaining === 0) break
    const email = `filler-${filler.length}-${stamp}@altier.co.ug`
    const res = await get('/workspace/invitations', json({ email, role: 'staff' }))
    if (res.status !== 200) { ok(false, `filling a seat answered ${res.status}`); break }
    filler.push((await res.json()).invitation.id)
  }
  const overLimit = await get('/workspace/invitations', json({
    email: `one-too-many-${stamp}@altier.co.ug`, role: 'staff',
  }))
  const refusal = await overLimit.json()
  ok(overLimit.status === 402, `a full plan refuses the next invitation as 402 (got ${overLimit.status})`)
  ok(refusal.upgrade === true && /Professional plan covers 10 seats/.test(refusal.error ?? ''),
     `and says what is full and what the next plan gives (${refusal.error})`)
  ok(refusal.seats?.used === refusal.seats?.limit, 'with the figures the prompt needs')

  const givenBack = await get(`/workspace/invitations/${filler.pop()}`, { method: 'DELETE' })
    .then((r) => r.json())
  ok(givenBack.seats.remaining === 1, 'withdrawing one gives the seat back')

  /* A tenant's portal login: free, and narrow. This walks it end to end,
     because the two ways it has broken were both invisible from the
     owner's side — a policy that handed a renter the other renters'
     charges, and one that closed a settings row the reader insisted on
     and answered the whole portfolio with a 500. */
  const tenantOf = stillThere.clients.find((c) => c.email && c.kind === 'tenant')
  if (tenantOf) {
    const before = await get('/workspace').then((r) => r.json())
    const portal = await get(`/clients/${tenantOf.id}/portal`, json({ password: TENANT_PASSWORD }))
    ok(portal.status === 200, `portal access opens for a tenant (got ${portal.status})`)
    const after = await get('/workspace').then((r) => r.json())
    ok(after.seats.used === before.seats.used,
       `and costs no seat (${before.seats.used} before, ${after.seats.used} after)`)
    ok(after.seats.tenants === before.seats.tenants + 1,
       `though it is counted as a portal login (${after.seats.tenants})`)

    /* Something internal to withhold, written before the measurement so
       the check below cannot pass by there being nothing there. */
    await get(`/clients/${tenantOf.id}/notes`, json({
      text: 'Internal: lease under review, do not discuss with the tenant.',
    }))

    /* What the owner can see of this tenant, to measure the portal against. */
    const ownerView = await get('/portfolio').then((r) => r.json())
    const theirBookings = ownerView.bookings.filter((b) => b.clientId === tenantOf.id).length
    const theirInvoices = ownerView.invoices.filter((i) => i.clientId === tenantOf.id).length

    const ownerHere = cookie
    cookie = ''
    const asTenant = await get('/auth/login', jsonInit({
      email: tenantOf.email, password: TENANT_PASSWORD,
    }))
    ok(asTenant.status === 200, `the tenant can sign in (got ${asTenant.status})`)
    ok((await asTenant.json()).member?.role === 'tenant', 'as a tenant, not as staff')

    const theirs = await get('/portfolio')
    ok(theirs.status === 200, `and their portfolio loads (got ${theirs.status})`)
    const portalView = await theirs.json()
    ok(portalView.bookings.length === theirBookings,
       `holding their agreements and no one else's (${portalView.bookings.length} of ${ownerView.bookings.length})`)
    ok(portalView.invoices.length === theirInvoices,
       `and their charges (${portalView.invoices.length} of ${ownerView.invoices.length})`)
    ok(portalView.bookings.every((b) => b.clientId === tenantOf.id)
       && portalView.invoices.every((i) => i.clientId === tenantOf.id),
       'every row of it with their name on')
    ok(portalView.team.length === 0 && portalView.maintenance.length === 0,
       `and neither the staff list nor the repair board (${portalView.team.length} staff, ${portalView.maintenance.length} jobs)`)

    /* The right rows is not the same as the right columns. `notes` and the
       'note' thread are what staff write *about* somebody, and Settings
       calls them internal — so the portal must not carry them even on the
       tenant's own row. Measured against the owner's copy of that row, so
       this fails if the fixture ever stops having anything to withhold. */
    const ownerRow = ownerView.clients.find((c) => c.id === tenantOf.id)
    const portalRow = portalView.clients.find((c) => c.id === tenantOf.id)
    const ownerNotes = ownerRow.communications.filter((m) => m.channel === 'note').length
    ok(ownerNotes > 0,
       `the owner's copy has an internal thread to withhold (${ownerNotes} entries)`)
    ok(portalRow && portalRow.name === ownerRow.name,
       'the tenant still receives their own record')
    ok(portalRow.notes === '',
       `and not the private notes on it (${JSON.stringify(portalRow.notes)})`)
    ok(portalRow.communications.every((m) => m.channel !== 'note'),
       `nor the internal thread (${portalRow.communications.filter((m) => m.channel === 'note').length} of ${ownerNotes} leaked)`)

    const peek = await get('/workspace')
    ok(peek.status === 403, `a tenant cannot open Team & access (got ${peek.status})`)
    const meddle = await get('/team', jsonInit({
      id: 'om-evil', name: 'Mallory', role: 'owner', title: 'x',
      email: 'mallory@example.com', phone: 'x', since: today,
    }))
    ok(meddle.status === 403, `nor add themselves to the team (got ${meddle.status})`)

    cookie = ownerHere
    const closed = await get(`/clients/${tenantOf.id}/portal`, { method: 'DELETE' })
    ok(closed.status === 200, `and the owner can close it again (got ${closed.status})`)

    cookie = ''
    const afterClosing = await get('/auth/login', jsonInit({
      email: tenantOf.email, password: TENANT_PASSWORD,
    }))
    const stillIn = afterClosing.status === 200
      ? (await get('/portfolio')).status
      : afterClosing.status
    ok(stillIn === 403 || stillIn === 401,
       `after which that login reaches nothing (got ${stillIn})`)
    cookie = ownerHere

    /* Closing access used to leave the account behind, so the credentials
       went on authenticating and opening access again collided with the
       leftover profile. Both halves are checked: it is refused, and it can
       be granted again. */
    ok(afterClosing.status === 401,
       `the closed credentials no longer authenticate at all (got ${afterClosing.status})`)
    const reopened = await get(`/clients/${tenantOf.id}/portal`, json({ password: TENANT_PASSWORD }))
    ok(reopened.status === 200, `and access can be opened again (got ${reopened.status})`)

    /* A login granted from a record cannot outlive it. Deleting the client
       has to take the membership with it — otherwise the login kept
       working and read whatever record next took the id. */
    const sacrificial = `c-portal-life-${stamp}`
    await get('/clients', json({
      id: sacrificial, name: 'Portal Lifetime', kind: 'tenant',
      email: `portal.life.${stamp}@example.com`, phone: '', nationality: 'Ugandan',
      since: today, status: 'active', propertyIds: [], idDocuments: [], notes: '',
      emergencyContact: '', communications: [], lifetimeValue: 0, rating: 0,
    }))
    await get(`/clients/${sacrificial}/portal`, json({ password: TENANT_PASSWORD }))
    const removed = await get(`/clients/${sacrificial}`, { method: 'DELETE' })
    ok(removed.status === 200, `a client with no history can be deleted (got ${removed.status})`)
    const listed = await get('/clients/portal').then((r) => r.json())
    ok(!listed.portal.some((row) => row.clientId === sacrificial),
       'and its portal login goes with it')
    const ownerAgain = cookie
    cookie = ''
    const orphaned = await get('/auth/login', jsonInit({
      email: `portal.life.${stamp}@example.com`, password: TENANT_PASSWORD,
    }))
    ok(orphaned.status === 401,
       `so those credentials cannot sign in afterwards (got ${orphaned.status})`)
    cookie = ownerAgain
  }

  /* Accepting the invitation, in what is effectively another browser:
     the token is the whole credential, and it works once. */
  const ownerSession = cookie
  const joinToken = invited.link.split('/join/')[1]
  cookie = ''
  const onOffer = await get(`/auth/invitation/${joinToken}`).then((r) => r.json())
  ok(onOffer.invitation?.email === invitee && onOffer.invitation?.role === 'manager',
     'a stranger holding the link is told what it offers, and for whom')

  const joined = await get(`/auth/invitation/${joinToken}`, json({
    name: 'Invited Manager', password: 'a-perfectly-fine-password',
  }))
  ok(joined.status === 200, `accepting it creates the membership and signs them in (got ${joined.status})`)
  const joinedAs = (await joined.json()).member
  ok(joinedAs?.role === 'manager', `in the role they were invited to (${joinedAs?.role})`)

  const replay = await get(`/auth/invitation/${joinToken}`, json({
    name: 'Someone Else', password: 'another-fine-password',
  }))
  ok(replay.status === 409, `and the link cannot be used twice (got ${replay.status})`)

  cookie = ownerSession
  const afterJoining = await get('/workspace').then((r) => r.json())
  ok(!afterJoining.invitations.some((i) => i.email === invitee),
     'the accepted invitation is no longer outstanding')
  ok(afterJoining.seats.used === invited.seats.used + filler.length,
     `and the seat it held is now the seat they hold (${afterJoining.seats.used})`)

  /* A link is handed to whoever sent the invitation, since there is no
     mail server — so holding one proves nothing about owning the address.
     Invite somebody who already has an account in another workspace, and
     try to accept as the inviter would: with no password, then the wrong
     one. Both used to sign the holder in as that person. */
  await get(`/workspace/invitations/${filler.pop()}`, { method: 'DELETE' })
  const existingInvite = await get('/workspace/invitations', json({ email: newcomerEmail, role: 'staff' }))
  ok(existingInvite.status === 200, `an existing account can be invited (got ${existingInvite.status})`)
  const existingToken = (await existingInvite.json()).link.split('/join/')[1]
  cookie = ''
  const noProof = await get(`/auth/invitation/${existingToken}`, json({}))
  ok(noProof.status === 401, `holding the link is not enough to join as them (got ${noProof.status})`)
  const wrongProof = await get(`/auth/invitation/${existingToken}`, json({ password: 'not-their-password-at-all' }))
  ok(wrongProof.status === 401, `nor is guessing their password (got ${wrongProof.status})`)
  const realProof = await get(`/auth/invitation/${existingToken}`, json({ password: 'a-sufficiently-long-passphrase' }))
  ok(realProof.status === 200, `their own password accepts it (got ${realProof.status})`)
  cookie = ownerSession

  for (const id of filler) await get(`/workspace/invitations/${id}`, { method: 'DELETE' })

  /* ---------------------- a tenant's own link ------------------------ *
   * The link is how most tenants get in: they choose the password, and
   * nobody here ever knows it. The second half is somebody who already
   * has an account of their own — setting a password for them is refused,
   * and closing their login here must not touch that account.
   * ------------------------------------------------------------------- */
  const renter = (id, email) => ({
    id, name: 'Linked Renter', kind: 'tenant', email, phone: '', nationality: 'Ugandan',
    since: today, status: 'active', propertyIds: [], idDocuments: [], notes: '',
    emergencyContact: '', communications: [], lifetimeValue: 0, rating: 0,
  })
  const tokenOf = async (res) => (await res.json()).link.split('/join/')[1]
  const linked = `c-link-${stamp}`
  const linkedEmail = `linked.${stamp}@example.com`
  await get('/clients', json(renter(linked, linkedEmail)))
  const seatsBefore = (await get('/workspace').then((r) => r.json())).seats.used
  const firstLink = await get(`/clients/${linked}/portal-invitation`, json({}))
  ok(firstLink.status === 200, `a tenant can be given a link (got ${firstLink.status})`)
  const firstToken = await tokenOf(firstLink)
  const pendingRow = (await get('/clients/portal').then((r) => r.json())).portal.find((r) => r.clientId === linked)
  ok(pendingRow?.invited === true, 'and is listed as invited, not as signed up')
  const nowSpace = await get('/workspace').then((r) => r.json())
  ok(nowSpace.seats.used === seatsBefore && !nowSpace.invitations.some((i) => i.email === linkedEmail),
     'taking no seat, and off the staff list')
  const secondToken = await tokenOf(await get(`/clients/${linked}/portal-invitation`, json({})))
  cookie = ''
  const stale = await get(`/auth/invitation/${firstToken}`, json({ name: 'X Y', password: TENANT_PASSWORD }))
  ok(stale.status >= 400, `a new link retires the old one (got ${stale.status})`)
  const tookUp = await get(`/auth/invitation/${secondToken}`, json({ name: 'Linked Renter', password: TENANT_PASSWORD }))
  ok(tookUp.status === 200, `the current one lets them choose a password (got ${tookUp.status})`)
  const linkedView = await get('/portfolio').then((r) => r.json())
  ok(linkedView.clients.length === 1 && linkedView.clients[0].id === linked,
     `and shows them their own record alone (${linkedView.clients.length})`)
  cookie = ownerSession

  const withdrawn = `c-withdrawn-${stamp}`
  await get('/clients', json(renter(withdrawn, `withdrawn.${stamp}@example.com`)))
  const deadToken = await tokenOf(await get(`/clients/${withdrawn}/portal-invitation`, json({})))
  const pulled = await get(`/clients/${withdrawn}/portal`, { method: 'DELETE' })
  ok(pulled.status === 200, `a link can be withdrawn (got ${pulled.status})`)
  cookie = ''
  const afterPull = await get(`/auth/invitation/${deadToken}`, json({ name: 'X Y', password: TENANT_PASSWORD }))
  ok(afterPull.status >= 400, `and is dead from then on (got ${afterPull.status})`)

  const ownEmail = `own.account.${stamp}@example.com`
  const ownSignup = await get('/auth/signup', jsonInit({
    name: 'Own Account', email: ownEmail, password: 'their-own-long-password', organizationName: 'Their Own Place',
  }))
  ok(ownSignup.status === 200, `somebody has an account of their own (got ${ownSignup.status})`)
  cookie = ownerSession
  const both = `c-both-${stamp}`
  await get('/clients', json(renter(both, ownEmail)))
  const clash = await get(`/clients/${both}/portal`, json({ password: TENANT_PASSWORD }))
  ok(clash.status === 409 || clash.status === 400, `their password cannot be set from here (got ${clash.status})`)
  const bothToken = await tokenOf(await get(`/clients/${both}/portal-invitation`, json({})))
  cookie = ''
  const bothIn = await get(`/auth/invitation/${bothToken}`, json({ password: 'their-own-long-password' }))
  ok(bothIn.status === 200, `but a link and their own password let them in (got ${bothIn.status})`)
  cookie = ownerSession
  const bothOut = await get(`/clients/${both}/portal`, { method: 'DELETE' })
  ok(bothOut.status === 200, `closing it here works (got ${bothOut.status})`)
  cookie = ''
  const survives = await get('/auth/login', jsonInit({ email: ownEmail, password: 'their-own-long-password' }))
  ok(survives.status === 200, `and leaves their own account alone (got ${survives.status})`)
  const theirOrg = (await get('/auth/me').then((r) => r.json())).workspace?.organizationId
  ok(!!theirOrg, 'with its own workspace still in it')

  /* --------------------- plans, set by Altier ------------------------ */
  const noPlan = await get(`/admin/organizations/${theirOrg}/subscription`, put({ plan: 'enterprise', status: 'active' }))
  ok(noPlan.status === 403, `an owner cannot set their own plan (got ${noPlan.status})`)
  if (process.env.DATABASE_URL) {
    const { default: pg } = await import('pg')
    const direct = new pg.Client({ connectionString: process.env.DATABASE_URL })
    await direct.connect()
    await direct.query('update profiles set is_super_admin = true where email = $1', [ownEmail])
    const badPlan = await get(`/admin/organizations/${theirOrg}/subscription`, put({ plan: 'golden', status: 'active' }))
    ok(badPlan.status === 400, `support cannot set a plan that does not exist (got ${badPlan.status})`)
    const setPlan = await get(`/admin/organizations/${theirOrg}/subscription`, put({ plan: 'enterprise', status: 'active' }))
    ok(setPlan.status === 200, `and can set one that does (got ${setPlan.status})`)
    const seatsNow = (await get('/workspace').then((r) => r.json())).seats
    ok(seatsNow.limit === null, `which changes the seats at once (${seatsNow.limit})`)
    await direct.query('update profiles set is_super_admin = false where email = $1', [ownEmail])
    await direct.end()
  }
  cookie = ownerSession

  /* ---------------------- the roles are enforced --------------------- *
   * The matrix used to decide what the interface drew. This is the check
   * that it now decides what the server will do, which is the only place
   * it protects anything.
   * ------------------------------------------------------------------- */
  const ownerCookie = cookie
  const staff = portfolio.team.find((m) => m.role === 'staff')

  /* Two properties, chosen from the twenty-odd in the workspace. What
     comes back below is the test: not "fewer than everything" but exactly
     these, because the database is filtering on this list, not the API. */
  const assigned = portfolio.properties.slice(0, 2).map((p) => p.id)
  const withProperties = await get(`/team/${staff.id}`, put({ ...staff, propertyIds: assigned }))
    .then((r) => r.json())
  ok(
    (withProperties.team?.find((m) => m.id === staff.id)?.propertyIds ?? []).length === 2,
    'a staff member can be assigned properties',
  )

  await get(`/team/${staff.id}/password`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'staff-smoke-password' }),
  })
  const signedInAsStaff = await get('/auth/login', jsonInit({ email: staff.email, password: 'staff-smoke-password' }))
  ok(signedInAsStaff.status === 200, `a staff account signs in (got ${signedInAsStaff.status})`)

  const staffPortfolio = await get('/portfolio').then((r) => r.json())
  ok(staffPortfolio.invoices.length === 0,
     `staff receive no charges at all (got ${staffPortfolio.invoices.length}) — withheld, not hidden`)
  ok(
    staffPortfolio.properties.length === 2
    && staffPortfolio.properties.every((p) => assigned.includes(p.id)),
    `they receive the two properties they were assigned and no others `
    + `(got ${staffPortfolio.properties.length} of ${portfolio.properties.length})`,
  )
  ok(
    staffPortfolio.clients.length < portfolio.clients.length,
    `and only the clients holding those (${staffPortfolio.clients.length} of ${portfolio.clients.length})`,
  )

  const payAttempt = await get('/invoices/i-01/payment', { method: 'POST' })
  ok(payAttempt.status === 403, `staff cannot record a payment (got ${payAttempt.status})`)

  /* ------------------------- the matrix is real ---------------------- *
   * It used to be a constant compiled into the app, drawn as ticks
   * nobody could press. The point of making them pressable is that the
   * server changes its answer — so that is what this asserts, from both
   * sides, with the same request either way.
   * ------------------------------------------------------------------- */
  const staffCookie = cookie
  cookie = ownerCookie

  await get('/permissions', put({ role: 'staff', permission: 'view:payments', allowed: true }))
  const granted = await get('/permissions', put({
    role: 'staff', permission: 'edit:payments', allowed: true,
  }))
  ok(granted.status === 200, `an owner can grant a permission (got ${granted.status})`)
  const grantedMatrix = (await granted.json()).permissions
  ok(grantedMatrix?.staff?.includes('edit:payments'),
     'and the portfolio comes back carrying the change')

  /* The whole point: the same account, the same request, a different
     answer — and not merely permitted but carried out. */
  cookie = staffCookie
  const withCharges = await get('/portfolio').then((r) => r.json())
  ok(withCharges.invoices.length > 0,
     `staff now receive the charges they were withheld (${withCharges.invoices.length})`)

  const payable = withCharges.invoices.find((i) => i.paidAmount < i.amount)
  if (payable) {
    const paid = await get(`/invoices/${payable.id}/payment`, { method: 'POST' })
    ok(paid.status === 200, `and the payment staff were refused now goes through (got ${paid.status})`)
    const settled = (await paid.json()).invoices.find((i) => i.id === payable.id)
    ok(settled?.status === 'paid', `the charge is settled (${settled?.status})`)
  }

  cookie = ownerCookie
  const revoked = await get('/permissions', put({
    role: 'manager', permission: 'edit:bookings', allowed: false,
  }))
  ok(revoked.status === 200, `and take one away (got ${revoked.status})`)
  ok(!(await revoked.json()).permissions?.manager?.includes('edit:bookings'),
     'which the matrix reflects')

  const suicide = await get('/permissions', put({
    role: 'owner', permission: 'manage:team', allowed: false,
  }))
  ok(suicide.status === 400,
     `an owner cannot take team access from owners (got ${suicide.status})`)

  const nonsense = await get('/permissions', put({
    role: 'staff', permission: 'edit:everything', allowed: true,
  }))
  ok(nonsense.status === 400, `nor invent a permission (got ${nonsense.status})`)

  const restored = await get('/permissions', { method: 'DELETE' })
  ok(restored.status === 200, `resetting puts the defaults back (got ${restored.status})`)
  const defaults = (await restored.json()).permissions
  ok(!defaults?.staff?.includes('edit:payments') && defaults?.manager?.includes('edit:bookings'),
     'both roles reach what they started with')

  cookie = staffCookie
  const withheldAgain = await get('/portfolio').then((r) => r.json())
  ok(withheldAgain.invoices.length === 0,
     `and staff have the charges withheld again (${withheldAgain.invoices.length})`)
  const refusedAgain = await get('/invoices/i-01/payment', { method: 'POST' })
  ok(refusedAgain.status === 403,
     `and the payment is refused again (got ${refusedAgain.status})`)
  const teamAttempt = await get('/team', jsonInit({
    id: 'tm-evil', name: 'Mallory', role: 'owner', title: 'x',
    email: 'mallory@example.com', phone: 'x', since: today,
  }))
  ok(teamAttempt.status === 403, `staff cannot add themselves an owner (got ${teamAttempt.status})`)
  const jobAttempt = await get('/maintenance', jsonInit({
    propertyId: staffPortfolio.properties[0].id, title: 'Leak', description: 'x',
    priority: 'medium', vendor: 'x', dueOn: today,
  }))
  ok(jobAttempt.status === 200, `but staff can raise a maintenance job (got ${jobAttempt.status})`)

  /* --------------------------- rent recurs ---------------------------- *
   * An agreement used to raise its opening charge and nothing after it, so
   * a year-long lease billed one month. A lease begun three months ago has
   * to arrive at the portfolio with the months since raised — once, however
   * many times the portfolio is read.
   * ------------------------------------------------------------------- */
  cookie = ownerCookie
  const rentHome = { ...property, id: `p-rent-${stamp}`, code: `RENT-${stamp}`, name: 'Recurring Rent House' }
  await get('/properties', json(rentHome))
  const rentTenant = {
    ...client, id: `c-rent-${stamp}`, name: 'Recurring Tenant', email: `rent-${stamp}@example.com`,
    propertyIds: [rentHome.id],
  }
  await get('/clients', json(rentTenant))
  const leaseStart = plusMonths(today, -3)
  const lease = {
    ...booking, id: `b-rent-${stamp}`, reference: `RENT-AGR-${stamp}`, propertyId: rentHome.id,
    clientId: rentTenant.id, mode: 'long_term', status: 'in_progress', start: leaseStart,
    end: plusMonths(leaseStart, 12), arrivedOn: leaseStart, departedOn: null, rate: 900_000, deposit: 0,
  }
  const leased = await get('/bookings', json({ booking: lease, invoices: [] }))
  ok(leased.status === 200, `a lease begun three months ago can be recorded (got ${leased.status})`)
  await Promise.all([get('/portfolio'), get('/portfolio'), get('/portfolio')])
  const rentNow = (await get('/portfolio').then((r) => r.json())).invoices
    .filter((i) => i.bookingId === lease.id && i.type === 'rent')
  const periods = new Set(rentNow.map((i) => i.earnsFrom))
  ok(rentNow.length >= 4, `and arrives with the months since raised (${rentNow.length} rent charges)`)
  ok(periods.size === rentNow.length, 'each period once, however many times it was read at once')

  /* ---------------------- saved means saved --------------------------- *
   * Answers used to leave before the transaction had committed. A quick
   * next request could miss the change, and a commit that failed had
   * already been reported as a success. This makes one fail at exactly
   * that moment and insists the caller is told.
   * ------------------------------------------------------------------- */
  if (process.env.DATABASE_URL) {
    const { default: pg } = await import('pg')
    const direct = new pg.Client({ connectionString: process.env.DATABASE_URL })
    await direct.connect()
    try {
      await direct.query(`
        create or replace function smoke_refuse() returns trigger language plpgsql as
          $$ begin raise exception 'refused at commit'; end $$;
        create constraint trigger smoke_refuse after insert on clients
          deferrable initially deferred for each row
          when (new.name = 'Refused At Commit') execute function smoke_refuse()`)
      const lost = { ...client, id: `c-lost-${stamp}`, name: 'Refused At Commit', email: `lost-${stamp}@example.com` }
      const answer = await get('/clients', json(lost))
      ok(answer.status === 500, `a change that fails as it is saved is not reported as saved (got ${answer.status})`)
      const after = await get('/portfolio').then((r) => r.json())
      ok(!after.clients.some((c) => c.id === lost.id), 'and is not there afterwards')
    } finally {
      await direct.query('drop trigger if exists smoke_refuse on clients; drop function if exists smoke_refuse()')
      await direct.end()
    }
  }

  /* ------------------- a manager can do a manager's job --------------- *
   * The role is granted edit:properties and edit:clients by default, and
   * could do neither: the policies demanded a row be visible before it
   * could be written, and a new row cannot be. Both inserts failed as a
   * 500. Asserted from the manager's side, with nothing granted beyond
   * the defaults.
   * ------------------------------------------------------------------- */
  cookie = ownerCookie
  const manager = {
    id: `tm-mgr-${stamp}`, name: 'Smoke Manager Two', role: 'manager', title: 'Property Manager',
    email: `smoke-mgr-${stamp}@example.com`, phone: '', since: today, propertyIds: [],
  }
  const mgrAdded = await get('/team', json({ ...manager, password: 'manager-smoke-password' }))
  ok(mgrAdded.status === 200, `an owner adds a manager (got ${mgrAdded.status}${mgrAdded.status === 200 ? '' : ` ${await mgrAdded.clone().text()}`})`)
  cookie = ''
  const mgrSignedIn = await get('/auth/login', jsonInit({
    email: manager.email, password: 'manager-smoke-password',
  }))
  ok(mgrSignedIn.status === 200, `a manager signs in (got ${mgrSignedIn.status})`)
  const mgrProperty = { ...property, id: `p-mgr-${stamp}`, code: `MGR-${stamp}`, name: 'Manager Made' }
  const mgrMadeProperty = await get('/properties', json(mgrProperty))
  ok(mgrMadeProperty.status === 200, `a manager can add a property (got ${mgrMadeProperty.status})`)
  ok((await mgrMadeProperty.json()).properties.some((p) => p.id === mgrProperty.id),
     'and sees it afterwards')
  const mgrClient = {
    ...client, id: `c-mgr-${stamp}`, name: 'Manager Client', email: `mgr-client-${stamp}@example.com`,
    propertyIds: [mgrProperty.id],
  }
  const mgrMadeClient = await get('/clients', json(mgrClient))
  ok(mgrMadeClient.status === 200, `a manager can add a client to their property (got ${mgrMadeClient.status})`)
  ok((await mgrMadeClient.json()).clients.some((c) => c.id === mgrClient.id),
     'and sees them afterwards')
  const mgrLoose = await get('/clients', json({
    ...client, id: `c-loose-${stamp}`, email: `loose-${stamp}@example.com`, propertyIds: [],
  }))
  ok(mgrLoose.status === 400,
     `one linked to nothing is refused rather than saved out of sight (got ${mgrLoose.status})`)

  /* ------------------------- who has signed in ----------------------- *
   * The history is an owner's, it outlives the sessions it describes, and
   * removing somebody really does end theirs.
   * ------------------------------------------------------------------- */
  {
    const mgrLooks = await get('/workspace/sign-ins')
    ok(mgrLooks.status === 403, `a manager cannot read the sign-in history (got ${mgrLooks.status})`)
    await get('/auth/logout', { method: 'POST' })
    cookie = ownerCookie
    const history = async (before) =>
      (await get(`/workspace/sign-ins${before ? `?before=${before}` : ''}`)).json()
    const seenBy = await history()
    const mgrEntry = seenBy.signIns?.find((e) => e.email === manager.email)
    ok(mgrEntry?.method === 'password' && mgrEntry.role === 'manager',
       `an owner sees the manager signed in with a password (${mgrEntry?.method}, ${mgrEntry?.role})`)
    ok(mgrEntry?.open === false && Boolean(mgrEntry.endedAt), 'and that they have since signed out')
    const newest = seenBy.signIns.map((e) => e.signedInAt)
    ok(newest.length > 1 && newest.every((at, i) => i === 0 || at <= newest[i - 1]), 'the newest come first')
    ok(!/token|hash|password_/i.test(JSON.stringify(seenBy.signIns)), 'and nothing in it could be used to sign in')
    const pages = [...seenBy.signIns]
    for (let page = seenBy; page.more && pages.length < 500;) {
      page = await history(pages[pages.length - 1].id)
      pages.push(...page.signIns)
    }
    ok(new Set(pages.map((e) => e.id)).size === pages.length, `older pages repeat nothing (${pages.length} in all)`)
    ok(pages.filter((e) => e.current).length === 1, 'exactly one is the device asking')

    /* The same person signs back in, and is removed while signed in. */
    cookie = ''
    await get('/auth/login', jsonInit({ email: manager.email, password: 'manager-smoke-password' }))
    const leaverCookie = cookie
    cookie = ownerCookie
    const stillHere = (await history()).signIns.find((e) => e.email === manager.email)
    ok(stillHere?.open === true, 'somebody who has not signed out shows as signed in')
    const gone = await get(`/team/${manager.id}`, { method: 'DELETE' })
    ok(gone.status === 200, `removing them succeeds (got ${gone.status})`)
    const after = (await history()).signIns.find((e) => e.email === manager.email)
    ok(after?.name === manager.name && after.open === false && Boolean(after.endedAt),
       'their sign-in stays on record, and is over')
    cookie = leaverCookie
    const lingering = await get('/auth/me').then((r) => r.json())
    ok(!lingering.member, 'and the browser they left open is signed out')
  }

  cookie = ownerCookie
  const loggedOut = await get('/auth/logout', { method: 'POST' })
  ok(loggedOut.status === 200, 'sign out succeeds')
  const afterLogout = await get('/portfolio')
  ok(afterLogout.status === 401, `and the session is gone (got ${afterLogout.status})`)
  const unlinkOut = await get('/auth/identities/google', { method: 'DELETE' })
  ok(unlinkOut.status === 401, `unlinking needs a session too (got ${unlinkOut.status})`)
} finally {
  api.kill('SIGINT')
  await sleep(1500)
  api.kill('SIGKILL')
}

if (fail.length) {
  console.error(`\nAPI smoke test failed:\n${fail.map((f) => `  - ${f}`).join('\n')}`)
  process.exit(1)
}
console.log('\nAPI SMOKE TEST CLEAN')
