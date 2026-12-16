import { performance } from 'node:perf_hooks'
import { leerConfig } from '../src/config.js'
import { crearPool } from '../src/db.js'

const BASE = `http://127.0.0.1:${leerConfig().port}`
const TOKEN_PERSONA = 'prueba-c1001'
const TOKEN_EMPRESA = 'prueba-e2040'

function percentil(muestras: number[], p: number): number {
  const ordenadas = [...muestras].sort((a, b) => a - b)
  const indice = Math.min(ordenadas.length - 1, Math.max(0, Math.ceil((p / 100) * ordenadas.length) - 1))
  return ordenadas[indice] ?? 0
}

async function cronometrar(trabajo: () => Promise<void>): Promise<number> {
  const inicio = performance.now()
  await trabajo()
  return performance.now() - inicio
}

async function exigirServidor(): Promise<void> {
  try {
    const respuesta = await fetch(`${BASE}/salud`)
    if (!respuesta.ok) throw new Error(`salud ${respuesta.status}`)
  } catch {
    console.error('La API no responde. En otra terminal ejecuta: npm start')
    process.exit(1)
  }
}

async function medirGet(): Promise<number[]> {
  const tiempos: number[] = []
  for (let i = 0; i < 100; i += 1) {
    tiempos.push(
      await cronometrar(async () => {
        const respuesta = await fetch(`${BASE}/v1/transferencias?cuentaOrigenId=CC-310&limite=20`, {
          headers: { authorization: `Bearer ${TOKEN_EMPRESA}` },
        })
        if (respuesta.status !== 200) throw new Error(`GET ${respuesta.status}`)
        const cuerpo = (await respuesta.json()) as { transferencias: unknown[] }
        if (cuerpo.transferencias.length !== 20) throw new Error('la página no trajo 20 filas')
      }),
    )
  }
  return tiempos
}

async function medirPost(): Promise<{ tiempos: number[]; saldo: number; aceptadas: number }> {
  const pool = crearPool(leerConfig().databaseUrl, 1, { statementTimeoutMs: 30_000, idleTxMs: 30_000 })
  await pool.query(
    `DELETE FROM transferencias WHERE cuenta_origen_id = 'CC-002'`,
  )
  await pool.query(
    `UPDATE cuentas
     SET saldo_disponible = 3000000,
         acumulado_diario = 0,
         fecha_acumulado_diario = (now() AT TIME ZONE 'America/Bogota')::date
     WHERE cuenta_id = 'CC-002'`,
  )
  await pool.end()

  const tiempos = new Array<number>(50)
  const respuestas = await Promise.all(
    Array.from({ length: 50 }, async (_vacio, indice) => {
      const inicio = performance.now()
      const respuesta = await fetch(`${BASE}/v1/transferencias`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TOKEN_PERSONA}`,
          'content-type': 'application/json',
          'idempotency-key': `rendimiento-${indice}-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({
          cuentaOrigenId: 'CC-002',
          bancoDestino: '001',
          tipoCuentaDestino: 'AHORROS',
          numeroCuentaDestino: '123456789012',
          tipoDocumentoTitular: 'CC',
          numeroDocumentoTitular: '79111314',
          monto: 10_000,
        }),
      })
      tiempos[indice] = performance.now() - inicio
      return respuesta.status
    }),
  )
  const aceptadas = respuestas.filter((status) => status === 201).length
  if (aceptadas !== 50) {
    const conteo = respuestas.reduce<Record<string, number>>((acc, status) => {
      const clave = String(status)
      acc[clave] = (acc[clave] ?? 0) + 1
      return acc
    }, {})
    console.error('Estados POST:', conteo)
  }
  const consulta = await fetch(`${BASE}/v1/transferencias?cuentaOrigenId=CC-002&limite=1`, {
    headers: { authorization: `Bearer ${TOKEN_PERSONA}` },
  })
  const cuerpo = (await consulta.json()) as { cuenta: { saldoDisponible: number } }
  return { tiempos, saldo: cuerpo.cuenta.saldoDisponible, aceptadas }
}

async function explicar(): Promise<void> {
  const pool = crearPool(leerConfig().databaseUrl, 1, { statementTimeoutMs: 30_000 })
  const plan = await pool.query(
    `EXPLAIN (ANALYZE, BUFFERS)
     SELECT id
     FROM transferencias
     WHERE cuenta_origen_id = 'CC-310'
     ORDER BY fecha_hora DESC, secuencia DESC
     LIMIT 20`,
  )
  await pool.end()
  console.log('\nPlan de la primera página de CC-310:')
  for (const fila of plan.rows) console.log(fila['QUERY PLAN'])
}

const salud = await exigirServidor()
void salud
console.log('Midendo GET paginado sobre CC-310 (38.000 filas, 100 veces)...')
const gets = await medirGet()
console.log(
  `GET  p50=${percentil(gets, 50).toFixed(1)} ms  p95=${percentil(gets, 95).toFixed(1)} ms  max=${Math.max(...gets).toFixed(1)} ms`,
)

console.log('Midendo 50 POST concurrentes sobre CC-002...')
const posts = await medirPost()
console.log(
  `POST p50=${percentil(posts.tiempos, 50).toFixed(1)} ms  p95=${percentil(posts.tiempos, 95).toFixed(1)} ms  max=${Math.max(...posts.tiempos).toFixed(1)} ms`,
)
console.log(`POST aceptadas=${posts.aceptadas}/50  saldo=${posts.saldo} (esperado 2498000)`)
await explicar()

const getOk = percentil(gets, 95) < 200
const postOk = percentil(posts.tiempos, 95) < 200 && posts.aceptadas === 50 && posts.saldo === 2_498_000
if (!getOk || !postOk) {
  console.error('\nLa medición no cumple el objetivo de 200 ms en el percentil 95 o el saldo no cuadra.')
  process.exit(1)
}
console.log('\nRendimiento dentro del objetivo.')
