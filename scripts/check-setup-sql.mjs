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
 *   npm run check:setup
 * ------------------------------------------------------------------ */

import { readFileSync, readdirSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'

const db = new PGlite({ extensions: { btree_gist } })
const applied = async () =>
  (await db.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n
const written = readdirSync('server/db/migrations').filter((f) => f.endsWith('.sql')).length

try {
  for (const file of ['docs/setup.sql', 'docs/upgrade.sql']) {
    await db.exec(readFileSync(file, 'utf8')).catch((error) => {
      throw new Error(`${file} fails: ${error.message}`)
    })
    const n = await applied()
    if (n !== written) throw new Error(`after ${file}, ${n} migrations are recorded and there are ${written}`)
  }
  console.log(`SETUP SQL CLEAN — ${written} migrations on an empty database, and nothing left to upgrade`)
} catch (error) {
  console.error(`SETUP SQL BROKEN\n  ${error.message}`)
  process.exitCode = 1
} finally {
  await db.close()
}
