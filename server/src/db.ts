import pg from 'pg'
import { leerConfig } from './config.js'

const { Pool, types } = pg

// bigint cabe en Number para los montos de este corte (muy por debajo de 2^53).
types.setTypeParser(20, (valor) => Number(valor))
// La fecha calendario no debe convertirse a Date: en UTC-5 cambia de día.
types.setTypeParser(1082, (valor) => valor)

export type PoolBd = pg.Pool
export type ClienteBd = pg.PoolClient

export function crearPool(
  databaseUrl = leerConfig().databaseUrl,
  max = leerConfig().poolMax,
  opciones?: { statementTimeoutMs?: number; idleTxMs?: number },
): PoolBd {
  const statement = opciones?.statementTimeoutMs ?? 2000
  const idle = opciones?.idleTxMs ?? 5000
  return new Pool({
    connectionString: databaseUrl,
    max,
    options: `-c statement_timeout=${statement} -c idle_in_transaction_session_timeout=${idle}`,
  })
}

export function esViolacionUnica(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505'
}

export function esViolacionChequeo(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23514'
}
