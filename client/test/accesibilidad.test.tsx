import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { describe, expect, it } from 'vitest'
import { PantallaTransferencias } from '../src/Pantalla'
import type { CuentaVista, PaginaHistorial } from '../src/api'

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

function pagina(cuenta: CuentaVista): PaginaHistorial {
  return { cuenta, transferencias: [], paginacion: { limite: 20, tieneMas: false, siguienteCursor: null } }
}

async function sinViolaciones(contenedor: HTMLElement) {
  const resultado = await axe.run(contenedor, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    rules: { 'color-contrast': { enabled: false } },
  })
  expect(resultado.violations.map((violacion) => `${violacion.id}: ${violacion.help}`)).toEqual([])
}

describe('accesibilidad de la pantalla', () => {
  it('no tiene violaciones de WCAG en el formulario y en el resumen', async () => {
    const usuario = userEvent.setup()
    const fetchImpl: typeof fetch = async (entrada) => {
      const cuenta = String(entrada).includes('CC-002')
        ? { ...ah, cuentaId: 'CC-002', tipo: 'CORRIENTE' as const, numeroEnmascarado: '******5432', exentaGmf: false }
        : ah
      return new Response(JSON.stringify(pagina(cuenta)), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const vista = render(<PantallaTransferencias fetchImpl={fetchImpl} />)
    await screen.findByRole('radio', { name: /terminada en 5678/ })
    await sinViolaciones(vista.container)
    await usuario.selectOptions(screen.getByLabelText('Banco destino *'), '001')
    await usuario.click(screen.getByLabelText('Ahorros', { selector: 'input' }))
    await usuario.type(screen.getByLabelText('Número de la cuenta destino *'), '123456789012')
    await usuario.type(screen.getByLabelText('Número de documento del titular *'), '79111314')
    await usuario.type(screen.getByLabelText('Monto *'), '100000')
    await usuario.click(screen.getByRole('button', { name: 'Revisar transferencia' }))
    await screen.findByRole('heading', { name: 'Resumen antes de enviar' })
    await sinViolaciones(vista.container)
  })
})
