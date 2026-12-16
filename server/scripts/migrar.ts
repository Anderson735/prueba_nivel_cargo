import { crearPool } from '../src/db.js'
import { migrar } from '../src/migrar.js'
import { leerConfig } from '../src/config.js'

const config = leerConfig()
const pool = crearPool(config.databaseUrl, 2, { statementTimeoutMs: 120_000, idleTxMs: 120_000 })
await migrar(pool)
await pool.end()
console.log('Esquema listo.')
