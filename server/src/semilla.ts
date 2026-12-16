import type { PoolBd } from './db.js'
import { fechaEnBogota, mesEnBogota } from '@banco/compartido'

export async function sembrarBase(pool: PoolBd, ahora = new Date()): Promise<void> {
  const fecha = fechaEnBogota(ahora)
  const mes = mesEnBogota(ahora)
  const enElDia = (retrocesoMs: number) => {
    const inicio = new Date(`${fecha}T00:00:01.000-05:00`).getTime()
    return new Date(Math.max(inicio, ahora.getTime() - retrocesoMs))
  }
  const t1 = enElDia(150_000)
  const t2 = enElDia(90_000)
  const t3 = enElDia(30_000)
  const cliente = await pool.connect()
  try {
    await cliente.query('BEGIN')
    await cliente.query('TRUNCATE TABLE transferencias, cuentas')
    await cliente.query(
      `INSERT INTO cuentas (
         cuenta_id, cliente_id, tipo, numero, saldo_disponible, exenta_gmf,
         acumulado_exento_mes, mes_acumulado_exento, acumulado_diario, fecha_acumulado_diario
       ) VALUES
       ('AH-001', 'C-1001', 'AHORROS', '0012345678', 5250000, true, 17200000, $1::date, 12500000, $2::date),
       ('CC-002', 'C-1001', 'CORRIENTE', '0098765432', 3000000, false, 0, $1::date, 0, $2::date),
       ('CC-310', 'E-2040', 'CORRIENTE', '0310000310', 500000000, false, 0, $1::date, 0, $2::date)`,
      [mes, fecha],
    )
    await cliente.query(
      `INSERT INTO transferencias (
         secuencia, id, cuenta_origen_id, cliente_id, banco_destino, tipo_cuenta_destino,
         numero_cuenta_destino, tipo_documento_titular, numero_documento_titular,
         monto, gmf, debito_total, estado, codigo_rechazo, concepto, fecha_hora
       ) VALUES
       (1, 'T-1', 'AH-001', 'C-1001', '001', 'AHORROS', '120045678901', 'CC', '79111314',
        7500000, 0, 7500000, 'ACEPTADA', NULL, 'Pago arriendo', $1),
       (2, 'T-2', 'AH-001', 'C-1001', '002', 'CORRIENTE', '860011223344', 'CE', '6655443',
        5000000, 0, 5000000, 'ACEPTADA', NULL, 'Colegio', $2),
       (3, 'T-3', 'AH-001', 'C-1001', '003', 'AHORROS', '5555666677', 'NIT', '900777666',
        9000000, 0, 0, 'RECHAZADA', 'LIMITE_DIARIO_EXCEDIDO', 'Insumos', $3)`,
      [t1, t2, t3],
    )
    await cliente.query(
      `SELECT setval('transferencia_id_seq', GREATEST(999, (SELECT MAX(secuencia) FROM transferencias)), true)`,
    )
    await cliente.query('COMMIT')
  } catch (error) {
    await cliente.query('ROLLBACK')
    throw error
  } finally {
    cliente.release()
  }
}

/** 38.000 movimientos sintéticos del mes en curso para la cuenta CC-310. */
export async function sembrarVolumen(pool: PoolBd, ahora = new Date()): Promise<number> {
  const fecha = fechaEnBogota(ahora)
  const inicio = `${fecha.slice(0, 7)}-01 00:00:00`
  const dias = Number(fecha.slice(8, 10))
  const insertadas = await pool.query(
    `INSERT INTO transferencias (
       secuencia, id, cuenta_origen_id, cliente_id, banco_destino, tipo_cuenta_destino,
       numero_cuenta_destino, tipo_documento_titular, numero_documento_titular,
       monto, gmf, debito_total, estado, codigo_rechazo, concepto, fecha_hora
     )
     SELECT
       calc.n,
       'T-' || calc.n,
       'CC-310',
       'E-2040',
       (ARRAY['001', '002', '003'])[1 + (g.i % 3)],
       CASE WHEN g.i % 2 = 0 THEN 'AHORROS' ELSE 'CORRIENTE' END,
       lpad((100000000000::bigint + g.i)::text, 12, '0'),
       'NIT',
       lpad((900000000 + (g.i % 1000))::text, 9, '0'),
       calc.monto,
       (calc.monto * 4 + 500) / 1000,
       calc.monto + (calc.monto * 4 + 500) / 1000,
       'ACEPTADA',
       NULL,
       'Pago de volumen',
       (($1::timestamp + ((g.i % $2) || ' days')::interval + ((g.i % 86400) || ' seconds')::interval)
         AT TIME ZONE 'America/Bogota')
     FROM generate_series(1, 38000) AS g(i)
     CROSS JOIN LATERAL (
       SELECT nextval('transferencia_id_seq') AS n,
              (20000 + (g.i % 50) * 1000)::bigint AS monto
     ) AS calc`,
    [inicio, dias],
  )
  await pool.query(
    `UPDATE cuentas
     SET acumulado_diario = COALESCE((
           SELECT SUM(monto)::bigint
           FROM transferencias
           WHERE cuenta_origen_id = 'CC-310'
             AND estado = 'ACEPTADA'
             AND (fecha_hora AT TIME ZONE 'America/Bogota')::date = $1::date
         ), 0),
         fecha_acumulado_diario = $1::date
     WHERE cuenta_id = 'CC-310'`,
    [fecha],
  )
  await pool.query('ANALYZE cuentas')
  await pool.query('ANALYZE transferencias')
  return insertadas.rowCount ?? 0
}
