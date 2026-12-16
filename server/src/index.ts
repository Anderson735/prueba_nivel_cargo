import { crearPool } from './db.js'
import { construirAplicacion } from './app.js'
import { leerConfig } from './config.js'

const config = leerConfig()
const pool = crearPool(config.databaseUrl, config.poolMax)
const app = await construirAplicacion({ pool, logger: true })

await app.listen({ port: config.port, host: '127.0.0.1' })
app.log.info({ puerto: config.port }, 'api de transferencias escuchando')

async function cerrar(): Promise<void> {
  await app.close()
  await pool.end()
  process.exit(0)
}

process.on('SIGINT', () => {
  void cerrar()
})
process.on('SIGTERM', () => {
  void cerrar()
})
