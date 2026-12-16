import { describe, expect, it, vi } from 'vitest'
import { enviarTransferencia } from '../src/api'
import { reducirSesion } from '../src/sesion'

const solicitud = {
  cuentaOrigenId: 'CC-002',
  bancoDestino: '001' as const,
  tipoCuentaDestino: 'AHORROS' as const,
  numeroCuentaDestino: '123456789012',
  tipoDocumentoTitular: 'CC' as const,
  numeroDocumentoTitular: '79111314',
  monto: 10_000,
  concepto: null,
}

describe('reintento del canal', () => {
  it('repite el mismo envío hasta 2 veces si no hay respuesta', async () => {
    const claves: string[] = []
    let llamadas = 0
    const fetchImpl: typeof fetch = async (_url, init) => {
      llamadas += 1
      claves.push(new Headers(init?.headers).get('idempotency-key') ?? '')
      if (llamadas < 3) {
        return new Promise((_resolver, rechazar) => {
          init?.signal?.addEventListener('abort', () => {
            rechazar(Object.assign(new Error('sin respuesta'), { name: 'TimeoutError' }))
          })
        })
      }
      return new Response(
        JSON.stringify({
          id: 'T-1000',
          estado: 'ACEPTADA',
          monto: 10_000,
          gmf: 40,
          debitoTotal: 10_040,
          saldoDisponible: 2_989_960,
          fechaHora: '2026-12-16T11:00:00.000-05:00',
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      )
    }

    const resultado = await enviarTransferencia(solicitud, 'clave-fija-01', { fetchImpl, timeoutMs: 20 })
    expect(resultado.status).toBe(201)
    expect(llamadas).toBe(3)
    expect(new Set(claves)).toEqual(new Set(['clave-fija-01']))
  })

  it('no reintenta cuando el servidor responde un error de negocio', async () => {
    let llamadas = 0
    const fetchImpl: typeof fetch = async () => {
      llamadas += 1
      return new Response(
        JSON.stringify({ codigo: 'SALDO_INSUFICIENTE', mensaje: 'Sin saldo', campo: 'monto' }),
        { status: 422, headers: { 'content-type': 'application/json' } },
      )
    }
    const resultado = await enviarTransferencia(solicitud, 'clave-fija-02', { fetchImpl, timeoutMs: 20 })
    expect(resultado.status).toBe(422)
    expect(llamadas).toBe(1)
  })
})

describe('sesión', () => {
  it('avisa, cierra y al entrar no revive el estado anterior', () => {
    expect(reducirSesion('activa', 'aviso')).toBe('aviso')
    expect(reducirSesion('aviso', 'actividad')).toBe('activa')
    expect(reducirSesion('aviso', 'vencer')).toBe('cerrada')
    expect(reducirSesion('cerrada', 'actividad')).toBe('cerrada')
    expect(reducirSesion('cerrada', 'entrar')).toBe('activa')
  })

  it('no usa temporizadores falsos en el módulo', () => {
    expect(vi.isFakeTimers()).toBe(false)
  })
})
