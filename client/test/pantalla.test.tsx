import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { PantallaTransferencias } from '../src/Pantalla'
import type { CuentaVista, PaginaHistorial, TransferenciaVista } from '../src/api'

const ah: CuentaVista = {
  cuentaId: 'AH-001',
  tipo: 'AHORROS',
  numeroEnmascarado: '******5678',
  saldoDisponible: 5_250_000,
  exentaGmf: true,
  cupoExentoRestante: 800_000,
  usadoDiario: 12_500_000,
  limiteDiarioRestante: 7_500_000,
}

const cc: CuentaVista = {
  cuentaId: 'CC-002',
  tipo: 'CORRIENTE',
  numeroEnmascarado: '******5432',
  saldoDisponible: 3_000_000,
  exentaGmf: false,
  cupoExentoRestante: 0,
  usadoDiario: 0,
  limiteDiarioRestante: 20_000_000,
}

const previa: TransferenciaVista = {
  id: 'T-3',
  fechaHora: '2026-12-16T10:00:00.000-05:00',
  bancoDestino: '003',
  cuentaDestino: '******6677',
  titular: { tipo: 'NIT', numero: '*****7666' },
  monto: 9_000_000,
  gmf: 0,
  estado: 'RECHAZADA',
  codigoRechazo: 'LIMITE_DIARIO_EXCEDIDO',
  concepto: 'Insumos',
}

function pagina(cuenta: CuentaVista, filas: TransferenciaVista[]): PaginaHistorial {
  return {
    cuenta,
    transferencias: filas,
    paginacion: { limite: 20, tieneMas: false, siguienteCursor: null },
  }
}

function json(status: number, cuerpo: unknown): Response {
  return new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('pantalla de transferencia', () => {
  it('muestra el débito total cuando el envío sale bien y actualiza el historial', async () => {
    const usuario = userEvent.setup()
    localStorage.setItem('marca-ajena', 'conservar')
    const historial = [previa]
    const fetchImpl: typeof fetch = async (entrada, init) => {
      const url = String(entrada)
      if (!init?.method || init.method === 'GET') {
        if (url.includes('CC-002')) return json(200, pagina(cc, []))
        return json(200, pagina(ah, historial))
      }
      const cuerpo = JSON.parse(String(init.body)) as { monto: number; numeroCuentaDestino: string }
      expect(cuerpo.numeroCuentaDestino).toBe('123456789012')
      expect(new Headers(init.headers).get('idempotency-key')).toBeTruthy()
      historial.unshift({
        id: 'T-1000',
        fechaHora: '2026-12-16T11:10:00.000-05:00',
        bancoDestino: '001',
        cuentaDestino: '********9012',
        titular: { tipo: 'CC', numero: '****1314' },
        monto: cuerpo.monto,
        gmf: 0,
        estado: 'ACEPTADA',
        codigoRechazo: null,
        concepto: null,
      })
      return json(201, {
        id: 'T-1000',
        estado: 'ACEPTADA',
        monto: 100_000,
        gmf: 0,
        debitoTotal: 100_000,
        saldoDisponible: 5_150_000,
        fechaHora: '2026-12-16T11:10:00.000-05:00',
      })
    }

    render(<PantallaTransferencias fetchImpl={fetchImpl} limiteInactividadMs={180_000} />)
    expect(await screen.findByRole('radio', { name: /terminada en 5678/ })).toBeInTheDocument()
    await usuario.selectOptions(screen.getByLabelText('Banco destino *'), '001')
    await usuario.click(screen.getByLabelText('Ahorros', { selector: 'input' }))
    await usuario.type(screen.getByLabelText('Número de la cuenta destino *'), '123456789012')
    await usuario.type(screen.getByLabelText('Número de documento del titular *'), '79111314')
    await usuario.type(screen.getByLabelText('Monto *'), '100000')
    await usuario.click(screen.getByRole('button', { name: 'Revisar transferencia' }))
    const resumen = await screen.findByRole('heading', { name: 'Resumen antes de enviar' })
    expect(resumen.closest('section')?.textContent).toMatch(/100\.000/)
    await usuario.click(screen.getByRole('button', { name: 'Confirmar transferencia' }))
    expect(await screen.findByRole('heading', { name: 'Transferencia aceptada' })).toBeInTheDocument()
    expect(screen.getByText(/Sale de tu cuenta/)).toHaveTextContent(/100\.000/)
    await waitFor(() => expect(screen.getByRole('cell', { name: 'T-1000' })).toBeInTheDocument())
    expect(screen.getByLabelText('Número de la cuenta destino *')).toHaveValue('')
    expect(localStorage.getItem('marca-ajena')).toBe('conservar')
    expect(JSON.stringify(localStorage)).not.toContain('123456789012')
    expect(JSON.stringify(localStorage)).not.toContain('79111314')
    localStorage.clear()
  })

  it('asocia el error de saldo al monto y conserva lo escrito', async () => {
    const usuario = userEvent.setup()
    const fetchImpl: typeof fetch = async (entrada, init) => {
      const url = String(entrada)
      if (!init?.method || init.method === 'GET') {
        if (url.includes('CC-002')) return json(200, pagina(cc, []))
        return json(200, pagina(ah, [previa]))
      }
      return json(422, {
        codigo: 'SALDO_INSUFICIENTE',
        mensaje: 'El saldo disponible no alcanza para cubrir el monto y el gravamen de esta transferencia.',
        campo: 'monto',
      })
    }

    render(<PantallaTransferencias fetchImpl={fetchImpl} />)
    await screen.findByRole('radio', { name: /terminada en 5678/ })
    await usuario.selectOptions(screen.getByLabelText('Banco destino *'), '002')
    await usuario.click(screen.getByRole('radio', { name: /Corriente$/ }))
    await usuario.type(screen.getByLabelText('Número de la cuenta destino *'), '123456789012')
    await usuario.type(screen.getByLabelText('Número de documento del titular *'), '79111314')
    await usuario.clear(screen.getByLabelText('Monto *'))
    await usuario.type(screen.getByLabelText('Monto *'), '3000000')
    await usuario.click(screen.getByRole('button', { name: 'Revisar transferencia' }))
    const confirmar = await screen.findByRole('button', { name: 'Confirmar transferencia' })
    await usuario.click(confirmar)
    const monto = await screen.findByLabelText('Monto *')
    expect(monto).toHaveAttribute('aria-invalid', 'true')
    expect(monto).toHaveValue('3000000')
    expect(screen.getAllByText(/no alcanza para cubrir el monto/).length).toBeGreaterThan(0)
    expect(screen.getByLabelText('Número de la cuenta destino *')).toHaveValue('123456789012')
  })

  it('al cerrar la sesión no queda el formulario en pantalla', () => {
    render(<PantallaTransferencias faseInicial="cerrada" />)
    expect(screen.getByRole('heading', { name: 'Sesión cerrada' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Número de la cuenta destino *')).not.toBeInTheDocument()
  })
})
