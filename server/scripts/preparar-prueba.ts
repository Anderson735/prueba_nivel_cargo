import pg from 'pg'
import { leerConfig, URL_BASE_PRUEBA } from '../src/config.js'

const admin = new pg.Pool({
  connectionString: leerConfig().databaseUrl,
  max: 1,
})

const existe = await admin.query(`SELECT 1 FROM pg_database WHERE datname = 'transferencias_prueba'`)
if (existe.rowCount === 0) {
  await admin.query('CREATE DATABASE transferencias_prueba')
}
await admin.end()
console.log(`Base de pruebas lista: ${URL_BASE_PRUEBA}`)
