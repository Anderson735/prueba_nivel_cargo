import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { fechaEnBogota, mesEnBogota } from '@banco/compartido'
import type { FastifyInstance } from 'fastify'
import { URL_BASE_PRUEBA } from '../src/config.js'
import { crearPool, type PoolBd } from '../src/db.js'
import { migrar } from '../src/migrar.js'
import { sembrarBase } from '../src/semilla.js'
import { construirAplicacion } from '../src/app.js'
import { auditoriaTransferencia } from '../src/transferencias.js'

let pool: PoolBd
let app: FastifyInstance

const PROHIBIDOS = ['120045678901', '79111314', '860011223344', '6655443', '5555666677', '900777666', '0012345678']

function solicitud(parcial: Record<string, unknown> = {}) {
  return {
    cuentaOrigenId: 'CC-002',
    bancoDestino: '001',
    tipoCuentaDestino: 'AHORROS',
    numeroCuentaDestino: '123456789012',
    tipoDocumentoTitular: 'CC',
    numeroDocumentoTitular: '79111314',
    monto: 10_000,
    ...parcial,
  }
}

async function postear(
  cuerpo: unknown,
  opciones?: { token?: string | null; clave?: string | null },
) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (opciones?.token !== null) headers.authorization = `Bearer ${opciones?.token ?? 'prueba-c1001'}`
  if (opciones?.clave !== null) headers['idempotency-key'] = opciones?.clave ?? crypto.randomUUID()
  return app.inject({ method: 'POST', url: '/v1/transferencias', headers, payload: cuerpo as object })
}

async function consultar(url: string, token: string | null = 'prueba-c1001') {
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  return app.inject({ method: 'GET', url, headers })
}

async function leerCuenta(cuentaId: string) {
  const { rows } = await pool.query<{
    saldo_disponible: number
    acumulado_exento_mes: number
    acumulado_diario: number
  }>(
    `SELECT saldo_disponible, acumulado_exento_mes, acumulado_diario
     FROM cuentas WHERE cuenta_id = $1`,
    [cuentaId],
  )
  return rows[0]
}

async function contar() {
  const { rows } = await pool.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM transferencias')
  return rows[0]?.n ?? 0
}

beforeAll(async () => {
  pool = crearPool(process.env.DATABASE_URL_PRUEBA ?? URL_BASE_PRUEBA, 50, {
    statementTimeoutMs: 15_000,
    idleTxMs: 15_000,
  })
  await migrar(pool)
  app = await construirAplicacion({ pool })
  await app.ready()
})

beforeEach(async () => {
  await sembrarBase(pool)
})

afterAll(async () => {
  await app?.close()
  await pool?.end()
})

describe('autenticación y autorización', () => {
  it('responde 401 sin token y con un token desconocido, sin crear movimientos', async () => {
    const sinToken = await postear(solicitud(), { token: null })
    const falso = await postear(solicitud(), { token: 'otro-token' })
    expect(sinToken.statusCode).toBe(401)
    expect(falso.statusCode).toBe(401)
    expect(sinToken.json()).toEqual({ codigo: 'NO_AUTENTICADO' })
    expect(await contar()).toBe(3)
  })

  it('responde 403 igual si la cuenta es de otro cliente o no existe', async () => {
    const ajena = await postear(solicitud({ cuentaOrigenId: 'CC-310' }))
    const inexistente = await postear(solicitud({ cuentaOrigenId: 'CC-999' }))
    expect(ajena.statusCode).toBe(403)
    expect(inexistente.statusCode).toBe(403)
    expect(ajena.json()).toEqual({ codigo: 'NO_AUTORIZADO' })
    expect(inexistente.json()).toEqual(ajena.json())
    expect(JSON.stringify(ajena.json())).not.toContain('CC-310')
    expect(await contar()).toBe(3)
  })
})

describe('reglas sobre AH-001 y CC-002', () => {
  it('no cobra GMF dentro del cupo exento y debita solo el monto', async () => {
    const respuesta = await postear(solicitud({ cuentaOrigenId: 'AH-001', monto: 100_000 }), {
      clave: 'ah-exento-100',
    })
    expect(respuesta.statusCode).toBe(201)
    expect(respuesta.json()).toMatchObject({
      estado: 'ACEPTADA',
      monto: 100_000,
      gmf: 0,
      debitoTotal: 100_000,
      saldoDisponible: 5_150_000,
    })
    expect(await leerCuenta('AH-001')).toMatchObject({
      saldo_disponible: 5_150_000,
      acumulado_exento_mes: 17_300_000,
      acumulado_diario: 12_600_000,
    })
  })

  it('agota el cupo exento justo en 800.000 y cobra 4 por mil solo sobre el excedente', async () => {
    const justo = await postear(solicitud({ cuentaOrigenId: 'AH-001', monto: 800_000 }))
    expect(justo.statusCode).toBe(201)
    expect(justo.json()).toMatchObject({ gmf: 0, debitoTotal: 800_000, saldoDisponible: 4_450_000 })

    await sembrarBase(pool)
    const mitad = await postear(solicitud({ cuentaOrigenId: 'AH-001', monto: 800_125 }))
    expect(mitad.statusCode).toBe(201)
    expect(mitad.json()).toMatchObject({ gmf: 1, debitoTotal: 800_126, saldoDisponible: 4_449_874 })

    await sembrarBase(pool)
    const cruce = await postear(solicitud({ cuentaOrigenId: 'AH-001', monto: 1_000_000 }))
    expect(cruce.statusCode).toBe(201)
    expect(cruce.json()).toMatchObject({ gmf: 800, debitoTotal: 1_000_800, saldoDisponible: 4_249_200 })
    expect((await leerCuenta('AH-001'))?.acumulado_exento_mes).toBe(18_200_000)
  })

  it('cobra el 4 por mil en la corriente y redondea la mitad hacia arriba', async () => {
    const base = await postear(solicitud({ monto: 10_000 }))
    expect(base.json()).toMatchObject({ gmf: 40, debitoTotal: 10_040, saldoDisponible: 2_989_960 })

    await sembrarBase(pool)
    const mitad = await postear(solicitud({ monto: 10_125 }))
    expect(mitad.json()).toMatchObject({ gmf: 41, debitoTotal: 10_166, saldoDisponible: 2_989_834 })
  })

  it('permite dejar el saldo en cero y rechaza un peso de débito por encima', async () => {
    const justo = await postear(solicitud({ monto: 2_988_048 }))
    expect(justo.statusCode).toBe(201)
    expect(justo.json()).toMatchObject({ gmf: 11_952, debitoTotal: 3_000_000, saldoDisponible: 0 })

    await sembrarBase(pool)
    const antes = await leerCuenta('CC-002')
    const unoMas = await postear(solicitud({ monto: 2_988_049 }))
    expect(unoMas.statusCode).toBe(422)
    expect(unoMas.json()).toMatchObject({ codigo: 'SALDO_INSUFICIENTE', campo: 'monto' })
    expect(await leerCuenta('CC-002')).toMatchObject(antes ?? {})
  })

  it('acepta el tope diario exacto como falta de saldo y rechaza un peso más sin debitar', async () => {
    const exacto = await postear(solicitud({ cuentaOrigenId: 'AH-001', monto: 7_500_000 }))
    expect(exacto.statusCode).toBe(422)
    expect(exacto.json()).toMatchObject({ codigo: 'SALDO_INSUFICIENTE', campo: 'monto' })
    expect((await leerCuenta('AH-001'))?.saldo_disponible).toBe(5_250_000)

    await sembrarBase(pool)
    const excedido = await postear(solicitud({ cuentaOrigenId: 'AH-001', monto: 7_500_001 }))
    expect(excedido.statusCode).toBe(422)
    expect(excedido.json()).toMatchObject({ codigo: 'LIMITE_DIARIO_EXCEDIDO', campo: 'monto' })
    expect((await leerCuenta('AH-001'))?.acumulado_diario).toBe(12_500_000)
    const historial = await consultar('/v1/transferencias?cuentaOrigenId=AH-001')
    const filas = historial.json().transferencias as Array<{ estado: string; codigoRechazo: string | null; monto: number }>
    expect(filas[0]).toMatchObject({
      estado: 'RECHAZADA',
      codigoRechazo: 'LIMITE_DIARIO_EXCEDIDO',
      monto: 7_500_001,
    })
  })

  it('un rechazo por límite no consume el cupo: después cabe una transferencia pequeña', async () => {
    const rechazo = await postear(solicitud({ cuentaOrigenId: 'AH-001', monto: 7_500_001 }))
    expect(rechazo.statusCode).toBe(422)
    const pequena = await postear(solicitud({ cuentaOrigenId: 'AH-001', monto: 10_000 }))
    expect(pequena.statusCode).toBe(201)
    expect(pequena.json()).toMatchObject({ gmf: 0, debitoTotal: 10_000, saldoDisponible: 5_240_000 })
  })

  it('acepta el monto máximo cuando el saldo y el día alcanzan, y lo rechaza si el día no alcanza', async () => {
    await pool.query(`UPDATE cuentas SET saldo_disponible = 20000000 WHERE cuenta_id = 'CC-002'`)
    const maximo = await postear(solicitud({ monto: 10_000_000 }))
    expect(maximo.statusCode).toBe(201)
    expect(maximo.json()).toMatchObject({ gmf: 40_000, debitoTotal: 10_040_000, saldoDisponible: 9_960_000 })

    await sembrarBase(pool)
    const enAhorros = await postear(solicitud({ cuentaOrigenId: 'AH-001', monto: 10_000_000 }))
    expect(enAhorros.statusCode).toBe(422)
    expect(enAhorros.json()).toMatchObject({ codigo: 'LIMITE_DIARIO_EXCEDIDO' })
  })

  it('reinicia el cupo exento al cambiar el mes y el acumulado diario al cambiar el día', async () => {
    await pool.query(
      `UPDATE cuentas
       SET mes_acumulado_exento = '2020-01-01', acumulado_exento_mes = 18000000
       WHERE cuenta_id = 'AH-001'`,
    )
    const otroMes = await postear(solicitud({ cuentaOrigenId: 'AH-001', monto: 100_000 }))
    expect(otroMes.statusCode).toBe(201)
    expect(otroMes.json()).toMatchObject({ gmf: 0, debitoTotal: 100_000 })
    expect((await leerCuenta('AH-001'))?.acumulado_exento_mes).toBe(100_000)

    await sembrarBase(pool)
    await pool.query(
      `UPDATE cuentas
       SET fecha_acumulado_diario = '2020-01-01', acumulado_diario = 20000000
       WHERE cuenta_id = 'AH-001'`,
    )
    const otroDia = await postear(solicitud({ cuentaOrigenId: 'AH-001', monto: 10_000 }))
    expect(otroDia.statusCode).toBe(201)
    expect((await leerCuenta('AH-001'))?.acumulado_diario).toBe(10_000)
    expect(fechaEnBogota()).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(mesEnBogota().endsWith('-01')).toBe(true)
  })
})

describe('datos de la solicitud', () => {
  it('rechaza montos y datos inválidos sin debitar', async () => {
    const bajo = await postear(solicitud({ monto: 9_999 }))
    const alto = await postear(solicitud({ monto: 10_000_001 }))
    const banco = await postear(solicitud({ bancoDestino: '999' }))
    const corta = await postear(solicitud({ numeroCuentaDestino: '123456789' }))
    const larga = await postear(solicitud({ numeroCuentaDestino: '12345678901234567' }))
    const concepto = await postear(solicitud({ concepto: 'a'.repeat(31) }))
    const sinClave = await postear(solicitud(), { clave: null })
    for (const respuesta of [bajo, alto]) {
      expect(respuesta.statusCode).toBe(422)
      expect(respuesta.json()).toMatchObject({ codigo: 'MONTO_FUERA_DE_RANGO', campo: 'monto' })
    }
    expect(banco.json()).toMatchObject({ codigo: 'DATOS_INVALIDOS', campo: 'bancoDestino' })
    expect(corta.json()).toMatchObject({ campo: 'numeroCuentaDestino' })
    expect(larga.json()).toMatchObject({ campo: 'numeroCuentaDestino' })
    expect(concepto.json()).toMatchObject({ campo: 'concepto' })
    expect(sinClave.json()).toMatchObject({ campo: 'Idempotency-Key' })
    expect((await leerCuenta('CC-002'))?.saldo_disponible).toBe(3_000_000)
    expect(await contar()).toBe(3)
  })

  it('guarda el concepto opcional vacío como nulo y normaliza el pasaporte sin devolverlo completo', async () => {
    const respuesta = await postear(
      solicitud({
        tipoDocumentoTitular: 'PA',
        numeroDocumentoTitular: 'ab12cd',
        concepto: '   ',
      }),
    )
    expect(respuesta.statusCode).toBe(201)
    expect(JSON.stringify(respuesta.json())).not.toContain('AB12CD')
    const { rows } = await pool.query<{ numero_documento_titular: string; concepto: string | null }>(
      `SELECT numero_documento_titular, concepto FROM transferencias WHERE id = $1`,
      [respuesta.json().id],
    )
    expect(rows[0]).toMatchObject({ numero_documento_titular: 'AB12CD', concepto: null })
  })
})

describe('idempotencia y concurrencia', () => {
  it('repite la misma respuesta y no debita dos veces con la misma clave', async () => {
    const clave = 'reintento-mismo-cuerpo'
    const primero = await postear(solicitud(), { clave })
    const segundo = await postear(solicitud(), { clave })
    expect(primero.statusCode).toBe(201)
    expect(segundo.statusCode).toBe(201)
    expect(segundo.json()).toEqual(primero.json())
    expect((await leerCuenta('CC-002'))?.saldo_disponible).toBe(2_989_960)
  })

  it('no reutiliza la clave con otro cuerpo', async () => {
    const clave = 'reintento-otro-cuerpo'
    await postear(solicitud({ monto: 10_000 }), { clave })
    const distinta = await postear(solicitud({ monto: 20_000 }), { clave })
    expect(distinta.statusCode).toBe(409)
    expect(distinta.json()).toMatchObject({ codigo: 'CLAVE_IDEMPOTENCIA_REUTILIZADA' })
    expect((await leerCuenta('CC-002'))?.saldo_disponible).toBe(2_989_960)
  })

  it('diez envíos simultáneos con la misma clave debitan una sola vez', async () => {
    const respuestas = await Promise.all(
      Array.from({ length: 10 }, () => postear(solicitud(), { clave: 'carrera-misma-clave' })),
    )
    expect(respuestas.every((respuesta) => respuesta.statusCode === 201)).toBe(true)
    const ids = new Set(respuestas.map((respuesta) => respuesta.json().id))
    expect(ids.size).toBe(1)
    expect((await leerCuenta('CC-002'))?.saldo_disponible).toBe(2_989_960)
  })

  it('cincuenta débitos simultáneos sobre la misma cuenta no pierden saldo', async () => {
    const respuestas = await Promise.all(
      Array.from({ length: 50 }, (_item, indice) => postear(solicitud(), { clave: `carrera-50-${indice}` })),
    )
    expect(respuestas.every((respuesta) => respuesta.statusCode === 201)).toBe(true)
    expect((await leerCuenta('CC-002'))?.saldo_disponible).toBe(3_000_000 - 50 * 10_040)
  })

  it('cuando el saldo no alcanza para todos, solo entran los que caben y nunca queda negativo', async () => {
    const respuestas = await Promise.all(
      Array.from({ length: 8 }, (_item, indice) =>
        postear(solicitud({ monto: 500_000 }), { clave: `carrera-saldo-${indice}` }),
      ),
    )
    const aceptadas = respuestas.filter((respuesta) => respuesta.statusCode === 201)
    const rechazadas = respuestas.filter((respuesta) => respuesta.statusCode === 422)
    expect(aceptadas).toHaveLength(5)
    expect(rechazadas).toHaveLength(3)
    expect(rechazadas.every((respuesta) => respuesta.json().codigo === 'SALDO_INSUFICIENTE')).toBe(true)
    expect((await leerCuenta('CC-002'))?.saldo_disponible).toBe(3_000_000 - 5 * 502_000)
  })
})

describe('historial', () => {
  it('entrega la cuenta enmascarada y las transferencias de la más reciente a la más antigua', async () => {
    const respuesta = await consultar('/v1/transferencias?cuentaOrigenId=AH-001')
    expect(respuesta.statusCode).toBe(200)
    expect(respuesta.headers['cache-control']).toBe('no-store')
    const cuerpo = respuesta.json()
    expect(cuerpo.cuenta).toMatchObject({
      cuentaId: 'AH-001',
      tipo: 'AHORROS',
      numeroEnmascarado: '******5678',
      saldoDisponible: 5_250_000,
      exentaGmf: true,
      cupoExentoRestante: 800_000,
      usadoDiario: 12_500_000,
      limiteDiarioRestante: 7_500_000,
    })
    expect(cuerpo.transferencias.map((fila: { id: string }) => fila.id)).toEqual(['T-3', 'T-2', 'T-1'])
    expect(cuerpo.transferencias[2]).toMatchObject({
      cuentaDestino: '********8901',
      titular: { tipo: 'CC', numero: '****1314' },
      monto: 7_500_000,
      gmf: 0,
      estado: 'ACEPTADA',
    })
    const texto = JSON.stringify(cuerpo)
    for (const secreto of PROHIBIDOS) expect(texto).not.toContain(secreto)
    expect(cuerpo.paginacion).toEqual({ limite: 20, tieneMas: false, siguienteCursor: null })
  })

  it('pagina con cursor sin repetir ni saltar filas', async () => {
    await pool.query(`DELETE FROM transferencias WHERE cuenta_origen_id = 'AH-001'`)
    await pool.query(
      `INSERT INTO transferencias (
         secuencia, id, cuenta_origen_id, cliente_id, banco_destino, tipo_cuenta_destino,
         numero_cuenta_destino, tipo_documento_titular, numero_documento_titular,
         monto, gmf, debito_total, estado, concepto, fecha_hora
       )
       SELECT nextval('transferencia_id_seq'), 'T-P' || i, 'AH-001', 'C-1001', '001', 'AHORROS',
              '123456789012', 'CC', '10203040', 10000, 0, 10000, 'ACEPTADA', 'Lote',
              TIMESTAMPTZ '2026-12-16 08:00:00-05' + (i || ' seconds')::interval
       FROM generate_series(1, 25) AS g(i)`,
    )
    const primera = await consultar('/v1/transferencias?cuentaOrigenId=AH-001&limite=10')
    const segunda = await consultar(
      `/v1/transferencias?cuentaOrigenId=AH-001&limite=10&cursor=${encodeURIComponent(primera.json().paginacion.siguienteCursor)}`,
    )
    const tercera = await consultar(
      `/v1/transferencias?cuentaOrigenId=AH-001&limite=10&cursor=${encodeURIComponent(segunda.json().paginacion.siguienteCursor)}`,
    )
    const ids = [
      ...primera.json().transferencias,
      ...segunda.json().transferencias,
      ...tercera.json().transferencias,
    ].map((fila: { id: string }) => fila.id)
    expect(ids).toEqual(Array.from({ length: 25 }, (_v, indice) => `T-P${25 - indice}`))
    expect(tercera.json().paginacion.tieneMas).toBe(false)
    expect(JSON.stringify(primera.json())).not.toContain('123456789012')
    expect(JSON.stringify(primera.json())).not.toContain('10203040')
  })

  it('niega el historial de otra cuenta y valida el cursor', async () => {
    const ajena = await consultar('/v1/transferencias?cuentaOrigenId=CC-310')
    const sinToken = await consultar('/v1/transferencias?cuentaOrigenId=AH-001', null)
    const cursor = await consultar('/v1/transferencias?cuentaOrigenId=AH-001&cursor=no-es-cursor')
    const limite = await consultar('/v1/transferencias?cuentaOrigenId=AH-001&limite=51')
    expect(ajena.statusCode).toBe(403)
    expect(sinToken.statusCode).toBe(401)
    expect(cursor.statusCode).toBe(422)
    expect(limite.statusCode).toBe(422)
  })
})

describe('auditoría', () => {
  it('el registro de la operación no contiene la cuenta destino ni el documento', () => {
    const cuerpo = solicitud({ numeroCuentaDestino: '123456789012', numeroDocumentoTitular: '79111314' })
    const texto = JSON.stringify(
      auditoriaTransferencia(
        {
          ...cuerpo,
          bancoDestino: '001',
          tipoCuentaDestino: 'AHORROS',
          tipoDocumentoTitular: 'CC',
          concepto: null,
        },
        201,
        'ACEPTADA',
        'T-1000',
      ),
    )
    expect(texto).not.toContain('123456789012')
    expect(texto).not.toContain('79111314')
  })
})
