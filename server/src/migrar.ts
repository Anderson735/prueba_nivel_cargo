import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { PoolBd } from './db.js'

const SQL = readFileSync(fileURLToPath(new URL('../sql/001_esquema.sql', import.meta.url)), 'utf8')

export async function migrar(pool: PoolBd): Promise<void> {
  await pool.query(SQL)
}
