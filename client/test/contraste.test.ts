import { describe, expect, it } from 'vitest'

function luminancia(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16)
  const canales = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((valor) => {
    const s = valor / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (canales[0] ?? 0) + 0.7152 * (canales[1] ?? 0) + 0.0722 * (canales[2] ?? 0)
}

function contraste(a: string, b: string): number {
  const [clara, oscura] = [luminancia(a), luminancia(b)].sort((x, y) => y - x)
  return (clara + 0.05) / (oscura + 0.05)
}

describe('contraste de la pantalla', () => {
  it('supera 4.5 a 1 en texto y botones', () => {
    expect(contraste('#1c1917', '#f7f4ef')).toBeGreaterThan(4.5)
    expect(contraste('#ffffff', '#0f3d32')).toBeGreaterThan(4.5)
    expect(contraste('#9f1239', '#ffffff')).toBeGreaterThan(4.5)
    expect(contraste('#9a3412', '#fff7ed')).toBeGreaterThan(4.5)
  })
})
