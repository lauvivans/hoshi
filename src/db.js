import { readFile } from 'node:fs/promises'
import pg from 'pg'

export const pool = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL ?? 'postgres://hoshi:hoshi@localhost:5433/hoshi',
})

export const query = (text, params) => pool.query(text, params)

export async function migrate() {
  await query(await readFile(new URL('schema.sql', import.meta.url), 'utf8'))
}
