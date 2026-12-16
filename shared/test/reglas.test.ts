import { describe, expect, it } from 'vitest'
import { enmascararIdentificador } from '../src/enmascarar.js'
import { fechaEnBogota, isoEnBogota, mesEnBogota } from '../src/fechas.js'
import {
  calcularGmf,
  decidirTransferencia,
  type ContextoCuenta,
} from '../src/gmf.js'
import { interpretarMonto, validarSolicitud } from '../src/validacion.js'

const ah001: ContextoCuenta = {
  saldoDisponible: 5_250_000,
  exentaGmf: true,
  acumuladoExentoMes: 17_200_000,
  mesAcumuladoExento: mesEnBogota(),
  acumuladoDiario: 12_500_000,
  fechaAcumuladoDiario: fechaEnBogota(),
}

const cc002: ContextoCuenta = {
  saldoDisponible: 3_000_000,
  exentaGmf: false,
  acumuladoExentoMes: 0,
  mesAcumuladoExento: mesEnBogota(),
  acumuladoDiario: 0,
  fechaAcumuladoDiario: fechaEnBogota(),
}

describe('gravamen', () => {
  it('redondea las mitades hacia arriba y el resto al peso más cercano', () => {
    expect(calcularGmf(0)).toBe(0)
    expect(calcularGmf(1)).toBe(0)
    expect(calcularGmf(124)).toBe(0)
    expect(calcularGmf(125)).toBe(1)
    expect(calcularGmf(126)).toBe(1)
    expect(calcularGmf(10_000)).toBe(40)
    expect(calcularGmf(10_125)).toBe(41)
    expect(calcularGmf(10_000_000)).toBe(40_000)
    expect(calcularGmf(200_000)).toBe(800)
  })

  it('no cobra GMF dentro del cupo exento de AH-001 y sí sobre el excedente', () => {
    const dentro = decidirTransferencia(ah001, 800_000)
    expect(dentro).toMatchObject({ aceptada: true, gmf: 0, debitoTotal: 800_000, baseGravable: 0 })

    const unPesoDeBase = decidirTransferencia(ah001, 800_125)
    expect(unPesoDeBase).toMatchObject({
      aceptada: true,
      baseGravable: 125,
      gmf: 1,
      debitoTotal: 800_126,
    })

    const cruce = decidirTransferencia(ah001, 1_000_000)
    expect(cruce).toMatchObject({
      aceptada: true,
      baseGravable: 200_000,
      gmf: 800,
      debitoTotal: 1_000_800,
      nuevoAcumuladoExento: 18_200_000,
    })
  })

  it('cobra el 4 por mil completo en la cuenta no exenta', () => {
    expect(decidirTransferencia(cc002, 10_000)).toMatchObject({ gmf: 40, debitoTotal: 10_040 })
    expect(decidirTransferencia(cc002, 10_125)).toMatchObject({ gmf: 41, debitoTotal: 10_166 })
  })

  it('deja el débito exacto en cero cuando el saldo cubre monto y gravamen justos', () => {
    const justo = decidirTransferencia(cc002, 2_988_048)
    expect(justo).toMatchObject({ aceptada: true, gmf: 11_952, debitoTotal: 3_000_000 })
    const unoMas = decidirTransferencia(cc002, 2_988_049)
    expect(unoMas).toMatchObject({ aceptada: false, codigo: 'SALDO_INSUFICIENTE' })
  })

  it('rechaza por límite diario antes de evaluar el saldo', () => {
    const exacto = decidirTransferencia(ah001, 7_500_000)
    expect(exacto.aceptada).toBe(false)
    if (!exacto.aceptada) expect(exacto.codigo).toBe('SALDO_INSUFICIENTE')

    const excedido = decidirTransferencia(ah001, 7_500_001)
    expect(excedido).toMatchObject({ aceptada: false, codigo: 'LIMITE_DIARIO_EXCEDIDO' })
  })

  it('reinicia el cupo exento y el acumulado diario cuando cambia el período', () => {
    const cuenta: ContextoCuenta = {
      ...ah001,
      saldoDisponible: 20_000_000,
      acumuladoExentoMes: 18_000_000,
      mesAcumuladoExento: '2020-01-01',
      acumuladoDiario: 20_000_000,
      fechaAcumuladoDiario: '2020-01-01',
    }
    const decision = decidirTransferencia(cuenta, 100_000)
    expect(decision).toMatchObject({
      aceptada: true,
      gmf: 0,
      nuevoAcumuladoExento: 100_000,
      nuevoAcumuladoDiario: 100_000,
    })
  })
})

describe('enmascarar', () => {
  it('oculta la cuenta y el documento y conserva el final', () => {
    expect(enmascararIdentificador('120045678901')).toBe('********8901')
    expect(enmascararIdentificador('79111314')).toBe('****1314')
    expect(enmascararIdentificador('1234')).toBe('***4')
  })
})

describe('fechas', () => {
  it('expresa el instante en Colombia con milisegundos', () => {
    expect(isoEnBogota(new Date('2026-12-16T16:05:00.123Z'))).toBe('2026-12-16T11:05:00.123-05:00')
    expect(fechaEnBogota(new Date('2026-12-16T04:30:00.000Z'))).toBe('2026-12-15')
  })
})

describe('validación', () => {
  const valida = {
    cuentaOrigenId: 'AH-001',
    bancoDestino: '001',
    tipoCuentaDestino: 'AHORROS',
    numeroCuentaDestino: '123456789012',
    tipoDocumentoTitular: 'CC',
    numeroDocumentoTitular: '79111314',
    monto: 10_000,
  }

  it('acepta la solicitud mínima y normaliza el pasaporte y el concepto', () => {
    const resultado = validarSolicitud({
      ...valida,
      tipoDocumentoTitular: 'PA',
      numeroDocumentoTitular: ' ab12cd ',
      concepto: '  Niño #2 ',
    })
    expect(resultado.ok).toBe(true)
    if (resultado.ok) {
      expect(resultado.valor.numeroDocumentoTitular).toBe('AB12CD')
      expect(resultado.valor.concepto).toBe('Niño #2')
    }
  })

  it('marca el monto fuera de rango y los datos inválidos en su campo', () => {
    const corto = validarSolicitud({ ...valida, monto: 9_999 })
    expect(corto.ok).toBe(false)
    if (!corto.ok) expect(corto.errores[0]).toMatchObject({ codigo: 'MONTO_FUERA_DE_RANGO', campo: 'monto' })

    const alto = validarSolicitud({ ...valida, monto: 10_000_001 })
    expect(alto.ok).toBe(false)
    if (!alto.ok) expect(alto.errores[0]?.codigo).toBe('MONTO_FUERA_DE_RANGO')

    const decimal = validarSolicitud({ ...valida, monto: 10_000.5 })
    expect(decimal.ok).toBe(false)
    if (!decimal.ok) expect(decimal.errores[0]).toMatchObject({ codigo: 'DATOS_INVALIDOS', campo: 'monto' })

    const banco = validarSolicitud({ ...valida, bancoDestino: '999' })
    expect(banco.ok).toBe(false)
    if (!banco.ok) expect(banco.errores[0]?.campo).toBe('bancoDestino')
  })

  it('interpreta miles con punto y rechaza centavos', () => {
    expect(interpretarMonto('150.000')).toEqual({ ok: true, monto: 150_000 })
    expect(interpretarMonto('10000000')).toEqual({ ok: true, monto: 10_000_000 })
    expect(interpretarMonto('10,5').ok).toBe(false)
    expect(interpretarMonto('10.00.000').ok).toBe(false)
  })
})
