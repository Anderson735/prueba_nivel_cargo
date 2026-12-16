/**
 * Deja visibles los últimos 4 caracteres (el último, si el dato es más corto).
 * Sirve para cuenta destino y documento del titular.
 */
export function enmascararIdentificador(valor: string): string {
  const limpio = valor.trim()
  const visibles = limpio.length <= 4 ? 1 : 4
  const ocultos = Math.max(limpio.length - visibles, 0)
  return `${'*'.repeat(ocultos)}${limpio.slice(-visibles)}`
}
