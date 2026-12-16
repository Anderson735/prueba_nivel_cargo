export type Configuracion = {
  port: number
  databaseUrl: string
  poolMax: number
}

export function leerConfig(env: NodeJS.ProcessEnv = process.env): Configuracion {
  return {
    port: Number(env.PORT ?? 3001),
    databaseUrl:
      env.DATABASE_URL ??
      'postgresql://transferencias:transferencias@127.0.0.1:5433/transferencias',
    poolMax: Number(env.POOL_MAX ?? 8),
  }
}

export const URL_BASE_PRUEBA =
  'postgresql://transferencias:transferencias@127.0.0.1:5433/transferencias_prueba'

/** Sesiones simuladas del corte local. No son credenciales de producción. */
export const TOKENS_LOCALES: Record<string, string> = {
  'prueba-c1001': 'C-1001',
  'prueba-e2040': 'E-2040',
}
