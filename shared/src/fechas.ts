const ZONA = 'America/Bogota'

const FORMATO_FECHA = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** Día calendario en Colombia, YYYY-MM-DD. El banco no usa UTC para topes ni exención. */
export function fechaEnBogota(instante: Date = new Date()): string {
  return FORMATO_FECHA.format(instante)
}

export function mesEnBogota(instante: Date = new Date()): string {
  return `${fechaEnBogota(instante).slice(0, 7)}-01`
}

/**
 * Instante con offset fijo -05:00. Colombia no tiene horario de verano.
 * Incluye milisegundos para que el cursor del historial no pierda precisión.
 */
export function isoEnBogota(instante: Date): string {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
    hourCycle: 'h23',
  }).formatToParts(instante)
  const tomar = (tipo: Intl.DateTimeFormatPartTypes) =>
    partes.find((parte) => parte.type === tipo)?.value ?? '00'
  const hora = tomar('hour') === '24' ? '00' : tomar('hour')
  return `${tomar('year')}-${tomar('month')}-${tomar('day')}T${hora}:${tomar('minute')}:${tomar('second')}.${tomar('fractionalSecond')}-05:00`
}

export function formatoPesos(valor: number): string {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0,
  }).format(valor)
}
