import type { SolicitudTransferencia } from '@banco/compartido'

export const TOKEN_SESION = 'prueba-c1001'
const INTENTOS = 3

export type Cuerpo = Record<string, unknown>

export type TransferenciaVista = {
  id: string
  fechaHora: string
  bancoDestino: string
  cuentaDestino: string
  titular: { tipo: string; numero: string }
  monto: number
  gmf: number
  estado: string
  codigoRechazo: string | null
  concepto: string | null
}

export type CuentaVista = {
  cuentaId: string
  tipo: 'AHORROS' | 'CORRIENTE'
  numeroEnmascarado: string
  saldoDisponible: number
  exentaGmf: boolean
  cupoExentoRestante: number
  usadoDiario: number
  limiteDiarioRestante: number
}

export type PaginaHistorial = {
  cuenta: CuentaVista
  transferencias: TransferenciaVista[]
  paginacion: { limite: number; tieneMas: boolean; siguienteCursor: string | null }
}

type Opciones = {
  fetchImpl?: typeof fetch
  token?: string
  timeoutMs?: number
}

function esFaltaDeRespuesta(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('name' in error)) return false
  const nombre = String(error.name)
  return nombre === 'TimeoutError' || nombre === 'TypeError'
}

export async function obtenerHistorial(
  cuentaOrigenId: string,
  opciones: Opciones & { cursor?: string | null } = {},
): Promise<PaginaHistorial> {
  const fetchImpl = opciones.fetchImpl ?? fetch
  const parametros = new URLSearchParams({ cuentaOrigenId, limite: '20' })
  if (opciones.cursor) parametros.set('cursor', opciones.cursor)
  const respuesta = await fetchImpl(`/v1/transferencias?${parametros.toString()}`, {
    headers: { authorization: `Bearer ${opciones.token ?? TOKEN_SESION}` },
  })
  if (respuesta.status === 401) throw new Error('SESION')
  if (!respuesta.ok) throw new Error('HISTORIAL')
  return (await respuesta.json()) as PaginaHistorial
}

/**
 * El canal reintenta hasta 2 veces si no hay respuesta en 5 segundos.
 * Las tres llamadas llevan la misma Idempotency-Key: un reintento no es otra transferencia.
 */
export async function enviarTransferencia(
  solicitud: SolicitudTransferencia,
  clave: string,
  opciones: Opciones = {},
): Promise<{ status: number; cuerpo: Cuerpo }> {
  const fetchImpl = opciones.fetchImpl ?? fetch
  const timeoutMs = opciones.timeoutMs ?? 5000
  let ultimo: unknown
  for (let intento = 0; intento < INTENTOS; intento += 1) {
    try {
      const respuesta = await fetchImpl('/v1/transferencias', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${opciones.token ?? TOKEN_SESION}`,
          'idempotency-key': clave,
        },
        body: JSON.stringify(solicitud),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const cuerpo = (await respuesta.json()) as Cuerpo
      return { status: respuesta.status, cuerpo }
    } catch (error) {
      ultimo = error
      if (!esFaltaDeRespuesta(error) || intento === INTENTOS - 1) throw error
    }
  }
  throw ultimo
}
