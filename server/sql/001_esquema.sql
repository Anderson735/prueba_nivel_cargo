-- Esquema local del corte v1.
-- Migrar vuelve a crear las tablas: npm start restablece después con la semilla.
-- El débito vive en aplicar_transferencia: un solo viaje a la base, con el candado
-- de la cuenta, para que 50 envíos simultáneos no se salgan de 200 ms.

DROP FUNCTION IF EXISTS aplicar_transferencia(text, text, text, text, text, text, text, text, text, bigint, text);
DROP FUNCTION IF EXISTS registrar_resultado(text, text, text, text, text, text, text, text, text, bigint, bigint, bigint, text, text, text, timestamptz, integer, jsonb);
DROP TABLE IF EXISTS transferencias;
DROP TABLE IF EXISTS cuentas;
DROP SEQUENCE IF EXISTS transferencia_id_seq;

CREATE SEQUENCE transferencia_id_seq AS bigint START WITH 1000;

CREATE TABLE cuentas (
  cuenta_id text PRIMARY KEY,
  cliente_id text NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('AHORROS', 'CORRIENTE')),
  numero text NOT NULL CHECK (numero ~ '^[0-9]{10,16}$'),
  saldo_disponible bigint NOT NULL CHECK (saldo_disponible >= 0),
  exenta_gmf boolean NOT NULL,
  acumulado_exento_mes bigint NOT NULL CHECK (acumulado_exento_mes >= 0),
  mes_acumulado_exento date NOT NULL,
  acumulado_diario bigint NOT NULL CHECK (acumulado_diario >= 0),
  fecha_acumulado_diario date NOT NULL,
  CHECK (NOT exenta_gmf OR tipo = 'AHORROS')
);

CREATE TABLE transferencias (
  secuencia bigint NOT NULL UNIQUE,
  id text PRIMARY KEY,
  cuenta_origen_id text NOT NULL REFERENCES cuentas (cuenta_id),
  cliente_id text NOT NULL,
  banco_destino text NOT NULL CHECK (banco_destino IN ('001', '002', '003')),
  tipo_cuenta_destino text NOT NULL CHECK (tipo_cuenta_destino IN ('AHORROS', 'CORRIENTE')),
  numero_cuenta_destino text NOT NULL CHECK (numero_cuenta_destino ~ '^[0-9]{10,16}$'),
  tipo_documento_titular text NOT NULL CHECK (tipo_documento_titular IN ('CC', 'CE', 'NIT', 'PA')),
  numero_documento_titular text NOT NULL CHECK (char_length(numero_documento_titular) BETWEEN 5 AND 20),
  monto bigint NOT NULL CHECK (monto > 0),
  gmf bigint NOT NULL CHECK (gmf >= 0),
  debito_total bigint NOT NULL CHECK (debito_total >= 0),
  estado text NOT NULL CHECK (estado IN ('ACEPTADA', 'RECHAZADA')),
  codigo_rechazo text,
  concepto text CHECK (concepto IS NULL OR char_length(concepto) <= 30),
  fecha_hora timestamptz NOT NULL,
  clave_idempotencia text,
  hash_solicitud text,
  http_status integer,
  respuesta jsonb,
  CONSTRAINT transferencia_estado_coherente CHECK (
    (estado = 'ACEPTADA' AND codigo_rechazo IS NULL)
    OR (
      estado = 'RECHAZADA'
      AND codigo_rechazo IN ('SALDO_INSUFICIENTE', 'LIMITE_DIARIO_EXCEDIDO')
    )
  )
);

-- Varias filas históricas tienen clave nula. La unicidad solo aplica cuando hay clave.
CREATE UNIQUE INDEX ux_transferencias_idempotencia
  ON transferencias (cliente_id, clave_idempotencia)
  WHERE clave_idempotencia IS NOT NULL;

-- Historial de una cuenta, de la más reciente a la más antigua.
-- El índice del incidente (solo fecha) no sirve: la consulta siempre trae la cuenta.
CREATE INDEX ix_transferencias_cuenta_fecha
  ON transferencias (cuenta_origen_id, fecha_hora DESC, secuencia DESC);

CREATE FUNCTION registrar_resultado(
  p_cliente_id text,
  p_clave text,
  p_hash text,
  p_cuenta_origen_id text,
  p_banco text,
  p_tipo_cuenta text,
  p_numero_cuenta text,
  p_tipo_documento text,
  p_numero_documento text,
  p_monto bigint,
  p_gmf bigint,
  p_debito bigint,
  p_estado text,
  p_codigo text,
  p_concepto text,
  p_momento timestamptz,
  p_http integer,
  p_cuerpo jsonb
) RETURNS void
LANGUAGE sql
AS $reg$
  INSERT INTO transferencias (
    secuencia, id, cuenta_origen_id, cliente_id, banco_destino, tipo_cuenta_destino,
    numero_cuenta_destino, tipo_documento_titular, numero_documento_titular,
    monto, gmf, debito_total, estado, codigo_rechazo, concepto, fecha_hora,
    clave_idempotencia, hash_solicitud, http_status, respuesta
  )
  SELECT
    n, 'T-' || n, p_cuenta_origen_id, p_cliente_id, p_banco, p_tipo_cuenta,
    p_numero_cuenta, p_tipo_documento, p_numero_documento,
    p_monto, p_gmf, p_debito, p_estado, p_codigo, p_concepto, p_momento,
    p_clave, p_hash, p_http, p_cuerpo
  FROM (SELECT nextval('transferencia_id_seq') AS n) AS origen;
$reg$;

-- Misma fórmula que decidirTransferencia en el paquete compartido:
-- límite diario antes que saldo; GMF solo sobre lo que supera el cupo exento;
-- redondeo (base * 4 + 500) / 1000.
CREATE FUNCTION aplicar_transferencia(
  p_cliente_id text,
  p_clave text,
  p_hash text,
  p_cuenta_origen_id text,
  p_banco text,
  p_tipo_cuenta text,
  p_numero_cuenta text,
  p_tipo_documento text,
  p_numero_documento text,
  p_monto bigint,
  p_concepto text
) RETURNS TABLE (estado_http integer, cuerpo_json jsonb)
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_cuenta cuentas%ROWTYPE;
  v_previa transferencias%ROWTYPE;
  v_reintento boolean := false;
  v_momento timestamptz;
  v_fecha date;
  v_mes date;
  v_exento bigint;
  v_diario bigint;
  v_cupo bigint;
  v_base bigint;
  v_gmf bigint;
  v_debito bigint;
  v_secuencia bigint;
  v_saldo bigint;
  v_cuerpo jsonb;
  v_fecha_hora text;
BEGIN
  SELECT * INTO v_previa
  FROM transferencias AS t
  WHERE t.cliente_id = p_cliente_id AND t.clave_idempotencia = p_clave;

  IF FOUND THEN
    v_reintento := true;
  ELSE
    SELECT * INTO v_cuenta
    FROM cuentas AS c
    WHERE c.cuenta_id = p_cuenta_origen_id AND c.cliente_id = p_cliente_id
    FOR UPDATE;

    IF NOT FOUND THEN
      estado_http := 403;
      cuerpo_json := jsonb_build_object('codigo', 'NO_AUTORIZADO');
      RETURN NEXT;
      RETURN;
    END IF;

    SELECT * INTO v_previa
    FROM transferencias AS t
    WHERE t.cliente_id = p_cliente_id AND t.clave_idempotencia = p_clave;
    IF FOUND THEN
      v_reintento := true;
    END IF;
  END IF;

  IF v_reintento THEN
    IF v_previa.hash_solicitud IS DISTINCT FROM p_hash THEN
      estado_http := 409;
      cuerpo_json := jsonb_build_object(
        'codigo', 'CLAVE_IDEMPOTENCIA_REUTILIZADA',
        'mensaje', 'Esa clave de envío ya se usó con otros datos. Revisa el historial antes de intentar otra transferencia.'
      );
    ELSIF v_previa.http_status IS NULL OR v_previa.http_status = 0 OR v_previa.respuesta IS NULL THEN
      estado_http := 503;
      cuerpo_json := jsonb_build_object(
        'codigo', 'CONFLICTO_CONCURRENTE',
        'mensaje', 'No pudimos confirmar el débito. Revisa el historial antes de enviar otra vez.'
      );
    ELSE
      estado_http := v_previa.http_status;
      cuerpo_json := v_previa.respuesta;
    END IF;
    RETURN NEXT;
    RETURN;
  END IF;

  v_momento := date_trunc('milliseconds', clock_timestamp());
  v_fecha := (v_momento AT TIME ZONE 'America/Bogota')::date;
  v_mes := date_trunc('month', v_fecha)::date;
  v_exento := CASE
    WHEN v_cuenta.exenta_gmf AND v_cuenta.mes_acumulado_exento = v_mes THEN v_cuenta.acumulado_exento_mes
    ELSE 0
  END;
  v_diario := CASE
    WHEN v_cuenta.fecha_acumulado_diario = v_fecha THEN v_cuenta.acumulado_diario
    ELSE 0
  END;

  IF v_diario + p_monto > 20000000 THEN
    v_cuerpo := jsonb_build_object(
      'codigo', 'LIMITE_DIARIO_EXCEDIDO',
      'mensaje', 'Esta transferencia superaría el límite de 20.000.000 pesos por día en la cuenta de origen.',
      'campo', 'monto'
    );
    PERFORM registrar_resultado(
      p_cliente_id, p_clave, p_hash, p_cuenta_origen_id, p_banco, p_tipo_cuenta,
      p_numero_cuenta, p_tipo_documento, p_numero_documento, p_monto, 0, 0,
      'RECHAZADA', 'LIMITE_DIARIO_EXCEDIDO', p_concepto, v_momento, 422, v_cuerpo
    );
    estado_http := 422;
    cuerpo_json := v_cuerpo;
    RETURN NEXT;
    RETURN;
  END IF;

  v_cupo := CASE WHEN v_cuenta.exenta_gmf THEN GREATEST(18000000 - v_exento, 0) ELSE 0 END;
  v_base := CASE WHEN v_cuenta.exenta_gmf THEN GREATEST(p_monto - v_cupo, 0) ELSE p_monto END;
  v_gmf := CASE WHEN v_base <= 0 THEN 0 ELSE (v_base * 4 + 500) / 1000 END;
  v_debito := p_monto + v_gmf;

  IF v_cuenta.saldo_disponible < v_debito THEN
    v_cuerpo := jsonb_build_object(
      'codigo', 'SALDO_INSUFICIENTE',
      'mensaje', 'El saldo disponible no alcanza para cubrir el monto y el gravamen de esta transferencia.',
      'campo', 'monto'
    );
    PERFORM registrar_resultado(
      p_cliente_id, p_clave, p_hash, p_cuenta_origen_id, p_banco, p_tipo_cuenta,
      p_numero_cuenta, p_tipo_documento, p_numero_documento, p_monto, 0, 0,
      'RECHAZADA', 'SALDO_INSUFICIENTE', p_concepto, v_momento, 422, v_cuerpo
    );
    estado_http := 422;
    cuerpo_json := v_cuerpo;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE cuentas
  SET saldo_disponible = saldo_disponible - v_debito,
      acumulado_exento_mes = CASE WHEN exenta_gmf THEN v_exento + p_monto ELSE acumulado_exento_mes END,
      mes_acumulado_exento = CASE WHEN exenta_gmf THEN v_mes ELSE mes_acumulado_exento END,
      acumulado_diario = v_diario + p_monto,
      fecha_acumulado_diario = v_fecha
  WHERE cuenta_id = v_cuenta.cuenta_id
    AND saldo_disponible >= v_debito
  RETURNING cuentas.saldo_disponible INTO v_saldo;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SIN_DEBITO' USING ERRCODE = 'P0001';
  END IF;

  v_secuencia := nextval('transferencia_id_seq');
  v_fecha_hora := to_char(v_momento AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD"T"HH24:MI:SS.MS') || '-05:00';
  v_cuerpo := jsonb_build_object(
    'id', 'T-' || v_secuencia,
    'estado', 'ACEPTADA',
    'monto', p_monto,
    'gmf', v_gmf,
    'debitoTotal', v_debito,
    'saldoDisponible', v_saldo,
    'fechaHora', v_fecha_hora
  );
  INSERT INTO transferencias (
    secuencia, id, cuenta_origen_id, cliente_id, banco_destino, tipo_cuenta_destino,
    numero_cuenta_destino, tipo_documento_titular, numero_documento_titular,
    monto, gmf, debito_total, estado, codigo_rechazo, concepto, fecha_hora,
    clave_idempotencia, hash_solicitud, http_status, respuesta
  ) VALUES (
    v_secuencia, 'T-' || v_secuencia, p_cuenta_origen_id, p_cliente_id, p_banco, p_tipo_cuenta,
    p_numero_cuenta, p_tipo_documento, p_numero_documento,
    p_monto, v_gmf, v_debito, 'ACEPTADA', NULL, p_concepto, v_momento,
    p_clave, p_hash, 201, v_cuerpo
  );

  estado_http := 201;
  cuerpo_json := v_cuerpo;
  RETURN NEXT;
END;
$fn$;
