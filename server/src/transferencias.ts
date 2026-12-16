import { createHash } from 'node:crypto'
import {
  enmascararIdentificador,
  isoEnBogota,
  resumirCupo,
  type SolicitudTransferencia,
} from '@banco/compartido'
import { esViolacionUnica, type PoolBd } from './db.js'

export type Cuerpo = Record<string, unknown>

export type RespuestaHttp = {
  status: number
  cuerpo: Cuerpo
}

type FilaCuenta = {
  cuenta_id: string
  cliente_id: string
  tipo: 'AHORROS' | 'CORRIENTE'
  numero: string
  saldo_disponible: number
  exenta_gmf: boolean
  acumulado_exento_mes: number
  mes_acumulado_exento: string
  acumulado_diario: number
  fecha_acumulado_diario: string
}

type FilaTransferencia = {
  id: string
  secuencia: number
  fecha_hora: Date
  banco_destino: string
  numero_cuenta_destino: string
  tipo_documento_titular: string
  numero_documento_titular: string
  monto: number
  gmf: number
  estado: string
  codigo_rechazo: string | null
  concepto: string | null
}

const NO_AUTORIZADO = { codigo: 'NO_AUTORIZADO' }
const CONFLICTO_CLAVE = {
  codigo: 'CLAVE_IDEMPOTENCIA_REUTILIZADA',
  mensaje: 'Esa clave de envío ya se usó con otros datos. Revisa el historial antes de intentar otra transferencia.',
}
const CONFLICTO_CONCURRENTE = {
  codigo: 'CONFLICTO_CONCURRENTE',
  mensaje: 'No pudimos confirmar el débito. Revisa el historial antes de enviar otra vez.',
}

export function hashSolicitud(valor: SolicitudTransferencia): string {
  const canonico = JSON.stringify([
    valor.cuentaOrigenId,
    valor.bancoDestino,
    valor.tipoCuentaDestino,
    valor.numeroCuentaDestino,
    valor.tipoDocumentoTitular,
    valor.numeroDocumentoTitular,
    valor.monto,
    valor.concepto,
  ])
  return createHash('sha256').update(canonico).digest('hex')
}

/** Lo que puede quedar en un log. Nunca incluye cuenta destino ni documento. */
export function auditoriaTransferencia(
  solicitud: SolicitudTransferencia,
  status: number,
  codigo: string,
  transferenciaId?: string,
) {
  return {
    cuentaOrigenId: solicitud.cuentaOrigenId,
    bancoDestino: solicitud.bancoDestino,
    tipoCuentaDestino: solicitud.tipoCuentaDestino,
    monto: solicitud.monto,
    estadoHttp: status,
    codigo,
    transferenciaId: transferenciaId ?? null,
  }
}

export function codificarCursor(fecha: Date, secuencia: number): string {
  return Buffer.from(`${fecha.toISOString()}|${secuencia}`, 'utf8').toString('base64url')
}

export function decodificarCursor(cursor: string): { fecha: Date; secuencia: number } | null {
  if (cursor.length < 8 || cursor.length > 200) return null
  try {
    const texto = Buffer.from(cursor, 'base64url').toString('utf8')
    const corte = texto.lastIndexOf('|')
    if (corte <= 0) return null
    const iso = texto.slice(0, corte)
    const secuencia = Number(texto.slice(corte + 1))
    if (!Number.isInteger(secuencia) || secuencia <= 0) return null
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(iso)) return null
    return { fecha: new Date(iso), secuencia }
  } catch {
    return null
  }
}

function presentar(fila: FilaTransferencia) {
  return {
    id: fila.id,
    fechaHora: isoEnBogota(fila.fecha_hora),
    bancoDestino: fila.banco_destino,
    cuentaDestino: enmascararIdentificador(fila.numero_cuenta_destino),
    titular: {
      tipo: fila.tipo_documento_titular,
      numero: enmascararIdentificador(fila.numero_documento_titular),
    },
    monto: fila.monto,
    gmf: fila.gmf,
    estado: fila.estado,
    codigoRechazo: fila.codigo_rechazo,
    concepto: fila.concepto,
  }
}

function presentarCuenta(fila: FilaCuenta) {
  const cupo = resumirCupo({
    saldoDisponible: fila.saldo_disponible,
    exentaGmf: fila.exenta_gmf,
    acumuladoExentoMes: fila.acumulado_exento_mes,
    mesAcumuladoExento: fila.mes_acumulado_exento,
    acumuladoDiario: fila.acumulado_diario,
    fechaAcumuladoDiario: fila.fecha_acumulado_diario,
  })
  return {
    cuentaId: fila.cuenta_id,
    tipo: fila.tipo,
    numeroEnmascarado: enmascararIdentificador(fila.numero),
    saldoDisponible: fila.saldo_disponible,
    exentaGmf: fila.exenta_gmf,
    ...cupo,
  }
}

export async function crearTransferencia(
  pool: PoolBd,
  clienteId: string,
  clave: string,
  solicitud: SolicitudTransferencia,
): Promise<RespuestaHttp> {
  const hash = hashSolicitud(solicitud)
  try {
    const { rows } = await pool.query<{ estado_http: number; cuerpo_json: Cuerpo }>(
      `SELECT estado_http, cuerpo_json
       FROM aplicar_transferencia($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        clienteId,
        clave,
        hash,
        solicitud.cuentaOrigenId,
        solicitud.bancoDestino,
        solicitud.tipoCuentaDestino,
        solicitud.numeroCuentaDestino,
        solicitud.tipoDocumentoTitular,
        solicitud.numeroDocumentoTitular,
        solicitud.monto,
        solicitud.concepto,
      ],
    )
    const fila = rows[0]
    if (!fila) return { status: 503, cuerpo: CONFLICTO_CONCURRENTE }
    return { status: fila.estado_http, cuerpo: fila.cuerpo_json }
  } catch (error) {
    if (!esViolacionUnica(error)) throw error
    return leerReintento(pool, clienteId, clave, hash)
  }
}

async function leerReintento(
  pool: PoolBd,
  clienteId: string,
  clave: string,
  hash: string,
): Promise<RespuestaHttp> {
  const { rows } = await pool.query<{ hash_solicitud: string; http_status: number; respuesta: Cuerpo }>(
    `SELECT hash_solicitud, http_status, respuesta
     FROM transferencias
     WHERE cliente_id = $1 AND clave_idempotencia = $2`,
    [clienteId, clave],
  )
  const previa = rows[0]
  if (!previa || previa.http_status === 0 || previa.respuesta == null) {
    return { status: 503, cuerpo: CONFLICTO_CONCURRENTE }
  }
  if (previa.hash_solicitud !== hash) return { status: 409, cuerpo: CONFLICTO_CLAVE }
  return { status: previa.http_status, cuerpo: previa.respuesta }
}

export async function listarTransferencias(
  pool: PoolBd,
  clienteId: string,
  cuentaOrigenId: string,
  limite: number,
  cursor: { fecha: Date; secuencia: number } | null,
): Promise<RespuestaHttp> {
  const cuentaResultado = await pool.query<FilaCuenta>(
    `SELECT cuenta_id, cliente_id, tipo, numero, saldo_disponible, exenta_gmf,
            acumulado_exento_mes, mes_acumulado_exento::text AS mes_acumulado_exento,
            acumulado_diario, fecha_acumulado_diario::text AS fecha_acumulado_diario
     FROM cuentas
     WHERE cuenta_id = $1 AND cliente_id = $2`,
    [cuentaOrigenId, clienteId],
  )
  const cuenta = cuentaResultado.rows[0]
  if (!cuenta) return { status: 403, cuerpo: NO_AUTORIZADO }

  const parametros: unknown[] = [cuentaOrigenId, limite + 1]
  let filtroCursor = ''
  if (cursor) {
    filtroCursor = 'AND (fecha_hora < $3 OR (fecha_hora = $3 AND secuencia < $4))'
    parametros.push(cursor.fecha, cursor.secuencia)
  }
  const { rows } = await pool.query<FilaTransferencia>(
    `SELECT id, secuencia, fecha_hora, banco_destino, numero_cuenta_destino,
            tipo_documento_titular, numero_documento_titular, monto, gmf, estado,
            codigo_rechazo, concepto
     FROM transferencias
     WHERE cuenta_origen_id = $1
       AND (http_status IS NULL OR http_status <> 0)
       ${filtroCursor}
     ORDER BY fecha_hora DESC, secuencia DESC
     LIMIT $2`,
    parametros,
  )
  const tieneMas = rows.length > limite
  const pagina = rows.slice(0, limite)
  const ultima = pagina.at(-1)
  return {
    status: 200,
    cuerpo: {
      cuenta: presentarCuenta(cuenta),
      transferencias: pagina.map(presentar),
      paginacion: {
        limite,
        tieneMas,
        siguienteCursor: tieneMas && ultima ? codificarCursor(ultima.fecha_hora, ultima.secuencia) : null,
      },
    },
  }
}
