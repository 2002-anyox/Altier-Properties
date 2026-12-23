/* ------------------------------------------------------------------ *
 * Several reads in one round trip
 *
 * A transaction has one connection, and a connection answers one query
 * at a time, so twenty reads are twenty waits however they are written.
 * With the database a few milliseconds away nobody notices; with it in
 * another city that wait is most of the request.
 *
 * Each select becomes one JSON column of a single statement. The
 * policies apply exactly as they would to the selects on their own.
 * ------------------------------------------------------------------ */

import { is, sql, Column, type SQL } from 'drizzle-orm'
import type { Db } from './client.js'

interface Select {
  getSQL(): SQL
  _: { selectedFields: Record<string, unknown> }
}

/** Runs every select at once, and answers with the rows each would have given. */
export async function together<Q extends Record<string, PromiseLike<unknown[]>>>(
  db: Db, queries: Q,
): Promise<{ [K in keyof Q]: Awaited<Q[K]> }> {
  const plan = Object.entries(queries).map(([name, query]) => {
    const select = query as unknown as Select
    const fields = Object.entries(select._.selectedFields)
    for (const [key, field] of fields) {
      if (!is(field, Column)) throw new Error(`${name}.${key} is not a plain column`)
    }
    return { name, select, fields: fields as Array<[string, Column]> }
  })

  /* Columns are numbered rather than named, so two tables that both have
     an "id" cannot be confused for each other. */
  const parts = plan.map(({ select, fields }) => {
    const numbered = sql.raw(fields.map((_, i) => `c${i}`).join(', '))
    return sql`(select coalesce(json_agg(json_build_array(${numbered})), '[]'::json) from (${select.getSQL()}) as q(${numbered}))`
  })
  const names = plan.map((_, i) => sql.raw(`r${i}`))
  const list = sql.join(parts.map((part, i) => sql`${part} as ${names[i]}`), sql`, `)
  const answer = await db.execute(sql`select ${list}`) as unknown as { rows: Array<Record<string, unknown[][]>> }
  const row = answer.rows[0]!

  return Object.fromEntries(plan.map(({ name, fields }, i) => [
    name,
    row[`r${i}`]!.map((values) => Object.fromEntries(fields.map(([key, column], at) => {
      const value = values[at]
      return [key, value === null ? null : column.mapFromDriverValue(value)]
    }))),
  ])) as { [K in keyof Q]: Awaited<Q[K]> }
}
