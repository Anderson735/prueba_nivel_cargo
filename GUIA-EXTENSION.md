# Guía para agregar un filtro por rango de fechas al historial

Esta guía es para agregar, en el cliente y en la API que ya existen, un filtro por fechas al historial de la cuenta seleccionada. No hace falta un endpoint nuevo ni otra pantalla. Al terminar, `GET /v1/transferencias` sigue paginado y una cuenta con decenas de miles de filas no viaja completa al navegador.

Lee primero `INCIDENTE.md`. El defecto de v3 fue devolver el mes entero. El filtro no puede convertirse en eso.

## Comportamiento que vas a dejar

- Query params nuevos, opcionales, en el GET que ya existe: `desde` y `hasta`.
- Formato `AAAA-MM-DD`, calendario de America/Bogota. Los dos extremos son inclusivos: `desde=2026-10-01&hasta=2026-10-01` incluye todo ese día.
- Si falta uno de los dos, responde 422 con `codigo: DATOS_INVALIDOS`, `campo` en el que falta y un mensaje que la pantalla pueda mostrar.
- Si `desde` es posterior a `hasta`, 422 con `campo: desde`.
- Si el rango supera 31 días, 422 con `campo: hasta`. Así nadie pide un año de una microempresa (el máximo del enunciado es 41.300 filas al mes) “para filtrar en el navegador”.
- Sin `desde` ni `hasta`, el GET se comporta como hoy.
- La página sigue siendo de más reciente a más antigua, con `limite` (1 a 50, 20 por defecto) y `cursor`.
- Al cambiar `desde`, `hasta` o la cuenta, el cursor anterior no sirve. Se pide la primera página otra vez.
- La cuenta destino y el documento siguen enmascarados. El filtro no se guarda en `localStorage` ni en `sessionStorage`.

Ejemplo de rango sobre una marca de tiempo guardada en `timestamptz`:

```sql
fecha_hora >= (desde::timestamp AT TIME ZONE 'America/Bogota')
AND fecha_hora < ((hasta::date + 1)::timestamp AT TIME ZONE 'America/Bogota')
```

`hasta` inclusivo se expresa como “antes del día siguiente”, no como `<= hasta 00:00:00`. Colombia no tiene horario de verano; el desplazamiento es `-05:00`. No uses la zona de la máquina donde corre Node.

## 1. Validación compartida

Crea `rangoHistorial` en `shared/src/validacion.ts` y expórtalo en `shared/src/index.ts`.

Entrada: los dos strings o `undefined`. Salida: `{ ok: true, desde: string | null, hasta: string | null }` o `{ ok: false, codigo, mensaje, campo }`.

Reglas, en este orden:

1. Los dos ausentes: éxito, ambos `null`.
2. Solo uno presente: error en el que falta.
3. Cualquiera que no cumpla `/^\d{4}-\d{2}-\d{2}$/`, o que `Date` no reconozca (rechaza `2026-02-31`): error en ese campo.
4. `desde > hasta`: error en `desde`.
5. Más de 31 días entre ambos, contando los extremos: error en `hasta`.

Prueba esa función en `shared/test/reglas.test.ts` antes de tocar la API. Casos mínimos: ambos vacíos, solo `desde`, `2026-02-31`, `desde` mayor que `hasta`, 32 días, y un día inclusivo válido.

## 2. API

`GET /v1/transferencias` está en `server/src/app.ts`. Ahí ya se leen `cuentaOrigenId`, `limite` y `cursor`. Lee `desde` y `hasta` del query y pásalos por `rangoHistorial`. Si no es válido, responde 422 y no llames a la base.

`listarTransferencias` en `server/src/transferencias.ts` arma hoy esta consulta:

```sql
WHERE cuenta_origen_id = $1
  AND (http_status IS NULL OR http_status <> 0)
  AND (fecha_hora < $3 OR (fecha_hora = $3 AND secuencia < $4))  -- solo si hay cursor
ORDER BY fecha_hora DESC, secuencia DESC
LIMIT $2
```

Agrega el predicado de fechas **además** del de cuenta y del cursor. No quites `cuenta_origen_id`: el índice `ix_transferencias_cuenta_fecha` es `(cuenta_origen_id, fecha_hora DESC, secuencia DESC)`. Un índice solo por fecha fue la sugerencia incorrecta del 26 de octubre.

No traigas las filas y filtres en TypeScript. No cambies el cursor a `OFFSET`. Con 38.000 filas en CC-310, el offset recorre lo que ya se mostró.

Cuando haya rango, el cursor sigue siendo `fecha|secuencia` de la última fila **de esa página ya filtrada**. Un cursor de otro rango o de otra cuenta puede caer en una página vacía; por eso el cliente lo descarta al cambiar el filtro. No hace falta un cursor nuevo.

Pruebas en `server/test/api.test.ts`, con la semilla de AH-001 (T-1, T-2 y T-3 son de “hoy” en Bogota):

- `desde` y `hasta` de hoy devuelven las tres, de T-3 a T-1, y ningún número de cuenta completo.
- Un día anterior a hoy devuelve `transferencias: []` y `tieneMas: false`.
- `desde` posterior a `hasta` responde 422 y no 200.
- `limite=2` con el rango de hoy devuelve dos filas y `siguienteCursor`; la página siguiente trae la tercera y ninguna de otro día.
- La cuenta de otro cliente sigue en 403 aunque el rango sea válido.

Después de las pruebas, corre `EXPLAIN (ANALYZE, BUFFERS)` de la primera página de CC-310 con un rango de 31 días. El plan debe usar `ix_transferencias_cuenta_fecha`. Si ves un `Seq Scan` sobre `transferencias`, el predicado no se puede combinar con el `ORDER BY` y hay que corregirlo antes de dar por cerrada la extensión. El script `server/scripts/rendimiento.ts` ya imprime el plan sin filtro; puedes copiar esa consulta y añadir el rango.

## 3. Cliente

`obtenerHistorial` en `client/src/api.ts` arma `URLSearchParams` con `cuentaOrigenId`, `limite` y, si hay, `cursor`. Agrega `desde` y `hasta` solo cuando vengan con valor. No mandes strings vacíos.

En `client/src/Pantalla.tsx` el historial está en la sección `titulo-historial`. Encima de la tabla, dos campos:

- `<label for="desde">Desde</label>` e `<input id="desde" type="date">`.
- `<label for="hasta">Hasta</label>` e `<input id="hasta" type="date">`.
- Un botón “Aplicar fechas” y otro “Quitar filtro”.

Guárdalos en el estado del componente, junto al formulario. No uses `localStorage`. Al cerrar la sesión (`fase === 'cerrada'`) ese estado ya se descarta con el resto; no dejes una rama que lo restaure en “Volver a entrar”.

`cargar` hoy pide el historial de la cuenta. Extiéndelo para pasar el rango. Cuando cambie la cuenta, `desde` o `hasta`, llama `cargar` sin cursor y sin `acumular`. El botón “Cargar transferencias más antiguas” sigue pasando el cursor y `acumular = true`, con el mismo rango con el que se pidió la primera página. Si el usuario cambia una fecha, el cursor guardado se pone en `null` antes de la petición nueva.

Si la API responde 422, muestra `mensaje` en un `role="alert"` asociado al campo que vino en `campo`, sin borrar lo que la persona ya escribió en el formulario de transferencia. Es el mismo criterio del débito: un error no obliga a empezar de cero.

Pruebas en `client/test/pantalla.test.tsx`:

- Con fechas de hoy, la tabla sigue mostrando T-3 (el mock debe recibir `desde` y `hasta` en la URL).
- Al aplicar un rango, la llamada no lleva `cursor`.
- Después de aplicar, `localStorage` no contiene las fechas ni un número de cuenta.
- `client/test/accesibilidad.test.tsx` debe seguir en verde: cada input con su `label`, sin violaciones nuevas de axe (etiquetas `wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`).

## 4. Qué no hacer

- No filtres las 38.000 filas en el navegador ni pidas `limite=500`.
- No crees `GET /v1/transferencias/buscar` ni otra entidad.
- No reemplaces el índice por uno de solo `fecha`.
- No compares fechas con la zona local del servidor (`toISOString().slice(0, 10)` en UTC cambia el día después de las 19:00 en Colombia).
- No escribas el rango, la cuenta destino ni el documento en almacenamiento del navegador ni en el log. Si registras la consulta, registra cuenta de origen, `desde`, `hasta` y el status.
- No des por bueno el filtro si el `EXPLAIN` deja de usar `ix_transferencias_cuenta_fecha`.

## 5. Cómo saber que terminaste

Desde la raíz del repositorio:

```bash
npm test
```

Eso levanta Postgres, prepara la base de prueba y corre shared, servidor y cliente. Los casos nuevos de rango tienen que estar ahí. Con la API ya levantada (`npm start`), un GET manual:

```bash
curl -s -H "Authorization: Bearer prueba-c1001" ^
  "http://127.0.0.1:3001/v1/transferencias?cuentaOrigenId=AH-001&desde=2026-12-16&hasta=2026-12-16&limite=20"
```

La fecha del ejemplo es el día en que corras la semilla: T-1, T-2 y T-3 se insertan “hoy” en America/Bogota, no el 16 de diciembre fijo. Usa la fecha que muestre la columna Fecha de la pantalla.
