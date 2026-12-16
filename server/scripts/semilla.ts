import { leerConfig } from '../src/config.js'
import { crearPool } from '../src/db.js'
import { migrar } from '../src/migrar.js'
import { sembrarBase, sembrarVolumen } from '../src/semilla.js'

const config = leerConfig()
const pool = crearPool(config.databaseUrl, 2, { statementTimeoutMs: 120_000, idleTxMs: 120_000 })
const inicio = Date.now()
await migrar(pool)
await sembrarBase(pool)
const volumen = await sembrarVolumen(pool)
await pool.end()
console.log(`Semilla lista en ${Date.now() - inicio} ms. Volumen de CC-310: ${volumen}.`)
