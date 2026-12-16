import { fechaEnBogota, mesEnBogota } from './fechas.js'

/** 4 por mil. El denominador es 1000 y el numerador es 4. */
export const TOPE_EXENTO_MENSUAL = 18_000_000
export const LIMITE_DIARIO = 20_000_000
export const MONTO_MINIMO = 10_000
export const MONTO_MAXIMO = 10_000_000

/**
 * Redondeo al peso más cercano; las mitades, hacia arriba.
 * Equivale a floor(base * 4 / 1000 + 1/2) para enteros positivos.
 */
export function calcularGmf(baseGravable: number): number {
  if (!Number.isInteger(baseGravable) || baseGravable <= 0) return 0
  return Math.floor((baseGravable * 4 + 500) / 1000)
}

export type ContextoCuenta = {
  saldoDisponible: number
  exentaGmf: boolean
  acumuladoExentoMes: number
  mesAcumuladoExento: string
  acumuladoDiario: number
  fechaAcumuladoDiario: string
}

export type DecisionAceptada = {
  aceptada: true
  gmf: number
  debitoTotal: number
  baseGravable: number
  nuevoAcumuladoExento: number
  nuevoAcumuladoDiario: number
  mes: string
  fecha: string
}

export type DecisionRechazada = {
  aceptada: false
  codigo: 'LIMITE_DIARIO_EXCEDIDO' | 'SALDO_INSUFICIENTE'
  mensaje: string
}

export const MENSAJE_LIMITE =
  'Esta transferencia superaría el límite de 20.000.000 pesos por día en la cuenta de origen.'
export const MENSAJE_SALDO =
  'El saldo disponible no alcanza para cubrir el monto y el gravamen de esta transferencia.'

/**
 * El límite diario se evalúa antes que el saldo: un rechazo por tope no debe
 * presentarse como falta de fondos. El cupo exento solo cubre lo que falta
 * para llegar a 18 millones en el mes; el resto paga 4 por mil.
 * La función SQL aplicar_transferencia repite esta fórmula: si cambia una, cambia la otra.
 */
export function decidirTransferencia(
  cuenta: ContextoCuenta,
  monto: number,
  ahora: Date = new Date(),
): DecisionAceptada | DecisionRechazada {
  const fecha = fechaEnBogota(ahora)
  const mes = mesEnBogota(ahora)
  const exentoVigente =
    cuenta.exentaGmf && cuenta.mesAcumuladoExento === mes ? cuenta.acumuladoExentoMes : 0
  const diarioVigente = cuenta.fechaAcumuladoDiario === fecha ? cuenta.acumuladoDiario : 0

  if (diarioVigente + monto > LIMITE_DIARIO) {
    return { aceptada: false, codigo: 'LIMITE_DIARIO_EXCEDIDO', mensaje: MENSAJE_LIMITE }
  }

  const cupoRestante = cuenta.exentaGmf ? Math.max(0, TOPE_EXENTO_MENSUAL - exentoVigente) : 0
  const baseGravable = cuenta.exentaGmf ? Math.max(0, monto - cupoRestante) : monto
  const gmf = calcularGmf(baseGravable)
  const debitoTotal = monto + gmf

  if (cuenta.saldoDisponible < debitoTotal) {
    return { aceptada: false, codigo: 'SALDO_INSUFICIENTE', mensaje: MENSAJE_SALDO }
  }

  return {
    aceptada: true,
    gmf,
    debitoTotal,
    baseGravable,
    nuevoAcumuladoExento: cuenta.exentaGmf ? exentoVigente + monto : cuenta.acumuladoExentoMes,
    nuevoAcumuladoDiario: diarioVigente + monto,
    mes,
    fecha,
  }
}

export function resumirCupo(cuenta: ContextoCuenta, ahora: Date = new Date()) {
  const fecha = fechaEnBogota(ahora)
  const mes = mesEnBogota(ahora)
  const exentoVigente =
    cuenta.exentaGmf && cuenta.mesAcumuladoExento === mes ? cuenta.acumuladoExentoMes : 0
  const diarioVigente = cuenta.fechaAcumuladoDiario === fecha ? cuenta.acumuladoDiario : 0
  return {
    cupoExentoRestante: cuenta.exentaGmf ? Math.max(0, TOPE_EXENTO_MENSUAL - exentoVigente) : 0,
    usadoDiario: diarioVigente,
    limiteDiarioRestante: Math.max(0, LIMITE_DIARIO - diarioVigente),
  }
}
