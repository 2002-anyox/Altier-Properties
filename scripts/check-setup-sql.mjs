/* ------------------------------------------------------------------ *
 * The setup file has to set something up
 *
 * docs/setup.sql is what somebody pastes into a new database, and being
 * current is not the same as working: it once ended by filling in a
 * column a later migration had removed, so it was regenerated faithfully
 * on every change and failed for everybody who ran it.
 *
 * So: run it on an empty database, then run docs/upgrade.sql on the
 * result, which must find nothing left to do.
 *
 * The empty database is made the way Supabase makes one, with two public
 * web roles that are handed everything created in it. Afterwards those
 * roles must not be able to run any of the app's functions, and no table
 * may be without row-level security.
 *
 *   npm run check:setup
 * ------------------------------------------------------------------ */

import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'

const db = new PGlite({ extensions: { btree_gist } })
const applied = async () =>
  (await db.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n
const written = readdirSync('server/db/migrations').filter((f) => f.endsWith('.sql')).length

const outsiders = ['anon', 'authenticated']

try {
  for (const role of outsiders) {
    await db.exec(`CREATE ROLE ${role} NOLOGIN;
      GRANT USAGE ON SCHEMA public TO ${role};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${role};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO ${role};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ${role};`)
  }

  for (const file of ['docs/setup.sql', 'docs/upgrade.sql']) {
    await db.exec(readFileSync(file, 'utf8')).catch((error) => {
      throw new Error(`${file} fails: ${error.message}`)
    })
    const n = await applied()
    if (n !== written) throw new Error(`after ${file}, ${n} migrations are recorded and there are ${written}`)
  }

  const { rows: open } = await db.query(`
    SELECT r.role || ' can run ' || p.oid::regprocedure AS what
    FROM pg_proc p CROSS JOIN unnest($1::text[]) AS r(role)
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'altier\\_%'
      AND has_function_privilege(r.role, p.oid, 'EXECUTE')
    UNION ALL
    SELECT c.relname || ' has no row-level security'
    FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND NOT c.relrowsecurity
    UNION ALL
    SELECT 'the app itself cannot run ' || p.oid::regprocedure
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'altier\\_%'
      AND p.prorettype <> 'trigger'::regtype
      AND NOT has_function_privilege('altier_app', p.oid, 'EXECUTE')`, [outsiders])
  if (open.length) throw new Error(`the public web roles are not shut out:\n    ${open.map((r) => r.what).join('\n    ')}`)

  console.log(`SETUP SQL CLEAN — ${written} migrations on an empty database, nothing left to upgrade, and nothing open to the public web roles`)
} catch (error) {
  console.error(`SETUP SQL BROKEN\n  ${error.message}`)
  process.exitCode = 1
} finally {
  await db.close()
}
