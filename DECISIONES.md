# Registro de decisiones — DS-FS-20261119-ovgp

Inicio: 10:30 · Fin de la Parte 1: 11:00 · Fin: 11:26

Horas de Colombia del 16 de diciembre de 2026. La Parte 1 cierra cuando los dos endpoints, la semilla y las pruebas de API quedaron en verde (11:00). El fin incluye la pantalla, el incidente y esta verificación.

## Supuestos

| # | Supuesto | Por qué lo asumí | Qué cambiaría si es falso |
|---|---|---|---|
| S1 | El stack de IAS admite Node 22, TypeScript, React y Postgres. El enunciado dice “stack libre dentro de las tecnologías de IAS” y no lista cuáles son. | Son las que permiten un corte local con un comando, pruebas y una pantalla accesible en el tiempo de la prueba. | Si IAS obliga Java o .NET, se porta la función SQL y el contrato HTTP; las reglas de `shared/` son el inventario de lo que hay que reescribir. |
| S2 | El acumulado exento de 17.200.000 de AH-001 ya incluye T-1 y T-2 de hoy. T-3, rechazada, no entra. El saldo de 5.250.000 ya tiene descontados esos débitos. | El enunciado da el saldo y el acumulado “de hoy” junto con esas tres transferencias. Si el acumulado no las incluyera, el cupo exento restante no cuadraría con “acumulado del mes”. | Recalcularía el acumulado al sembrar, sumando solo las aceptadas del mes, y ajustaría las pruebas de 800.000 restantes. |
| S3 | El tope diario de 20.000.000 aplica al monto transferido, no al monto más el GMF. | El enunciado dice “límite diario de 20.000.000 por cuenta de origen” al lado del rango del monto de la operación. T-1 más T-2 suman 12.500.000 de monto. | Si el tope incluyera el GMF, la comparación en `decidirTransferencia` y en `aplicar_transferencia` sumaría el gravamen, y 7.500.000 exactos desde AH-001 podrían cambiar de resultado. |
| S4 | Si el monto se pasa del tope y además no hay saldo, se responde `LIMITE_DIARIO_EXCEDIDO`. | Las dos reglas fallan a la vez en 7.500.001 desde AH-001 (quedan 7.500.000 de cupo y el saldo es 5.250.000). El tope es el dato que la persona puede corregir sin mirar el gravamen. | Invertiría el `if` en la función SQL y en TypeScript, y la prueba que hoy espera límite pasaría a esperar saldo. |
| S5 | La exención cubre solo el tramo que falta para 18.000.000. Lo que se pasa de ese tramo paga 4 por mil. El acumulado del mes suma el monto aceptado, no la base gravable. | El glosario dice que lo que exceda el tope sí paga, y el acumulado de AH-001 está en 17.200.000 después de transferencias grandes: si solo se acumulara la base gravable, no habría forma de llegar a esa cifra con exención. | Cambiaría `baseGravable` y qué se suma a `acumulado_exento_mes`. |
| S6 | CC y CE tienen 6 a 10 dígitos, el NIT 9 o 10 sin guion, el pasaporte 5 a 20 caracteres alfanuméricos en mayúscula. El concepto, si viene, admite letras, números, espacio y `. , # / -`, hasta 30. | El enunciado no fija el formato. Esas longitudes cubren cédula, NIT y pasaporte sin aceptar texto libre. | Aflojaría `documentoValido` y las pruebas de `DATOS_INVALIDOS`. |
| S7 | Una transferencia rechazada se guarda y se muestra en el historial. T-3 ya viene así. | Si el rechazo no se persistiera, el cliente no vería por qué falló y el incidente de “tuve que empezar de nuevo” empeora. | `registrar_resultado` dejaría de insertar la fila `RECHAZADA` y el GET no la devolvería. La idempotencia de un rechazo también desaparecería. |
| S8 | Los destinos de T-1, T-2 y T-3, y el número de CC-310, no vienen en el enunciado. Inventé bancos 001/002/003, documentos de ejemplo y el número 0310000310. | Sin ellos no hay filas que enmascarar ni un historial que la pantalla pueda mostrar. | Sustituiría esas columnas en `semilla.ts`. Las reglas de saldo y de tope no dependen de ellas. |
| S9 | La misma `Idempotency-Key` con otro cuerpo es 409, no otro débito ni un 422 silencioso. | El reintento del 26 de octubre repite el mismo cuerpo. Un cuerpo distinto con la misma clave es un error del canal, y hay que verlo. | Se podría responder 422. No debitaría igual, porque el índice único no deja dos filas. |
| S10 | CC-310 puede quedar con acumulado diario por encima de 20.000.000. Es una cuenta de volumen para el GET, generada por script. | El enunciado pide 38.000 aceptadas en el mes, no que esa cuenta cumpla el tope nuevo. | Repartiría los montos para que el día en curso no supere el tope. El GET no cambiaría. |

## Decisiones

### D-01 TypeScript, Fastify, Postgres 16 y React

- **Tema:** stack
- **Contexto:** hay que entregar API, persistencia y una pantalla, con pruebas, en un solo comando local. El enunciado no nombra el lenguaje.
- **Alternativas consideradas:** Java con Spring y la misma base, que encaja con un banco y obliga a más proyecto del que caben 30 minutos de Parte 1. SQLite en un archivo, que arranca sin Docker y no sostiene 50 escritores concurrentes sobre una fila con el mismo candado que producción. Node con TypeScript, Fastify y Postgres 16.
- **Decisión:** Node 22, TypeScript en los tres paquetes, Fastify 5, Postgres 16, React 19 y Vite 6.
- **Por qué:** la regla de negocio se escribe una vez en `shared/` y la usan el servidor y la pantalla. Postgres es el que aguanta el volumen de CC-310 y el `FOR UPDATE` del débito. Fastify deja el contrato HTTP pequeño, sin un framework de página.
- **Consecuencias y trade-offs:** la fórmula del GMF también está en SQL (D-03), así que no todo vive en TypeScript. Hace falta Docker. No hay despliegue.
- **Dónde se ve:** `package.json`, `docker-compose.yml`, `server/src/app.ts`, `client/src/main.tsx`.

### D-02 Un paquete compartido para las reglas que las dos capas deben decir igual

- **Tema:** arquitectura
- **Contexto:** el enunciado pide validación coherente en cliente y servidor, y un resumen del débito antes de enviar.
- **Alternativas consideradas:** duplicar la validación en la pantalla, que es lo que termina divergiendo el día del cambio de tope. Validar solo en el servidor y que el cliente muestre el 422, que cumple la regla pero deja pasar al resumen montos que ya se saben imposibles. Un paquete `@banco/compartido` importado por los dos.
- **Decisión:** `validarSolicitud`, `decidirTransferencia`, el enmascarado y el calendario de Bogota viven en `shared/`. El servidor responde el primer error de esa lista. La pantalla muestra todos.
- **Por qué:** el 51 % de quienes usan el canal tiene más de 55 años y la queja es perder el formulario. Ver el error en el campo, antes del POST, evita un viaje inútil. El POST igual no se fía del cliente.
- **Consecuencias y trade-offs:** el débito de verdad lo calcula la función SQL, no el resumen. Si las dos fórmulas se separan, el resumen miente (R3 en `RIESGOS.md`).
- **Dónde se ve:** `shared/src/validacion.ts`, `shared/src/gmf.ts`, `server/src/app.ts`, `client/src/Pantalla.tsx`.

### D-03 El débito ocurre dentro de una función SQL, en un solo viaje

- **Tema:** arquitectura
- **Contexto:** aceptar, descontar saldo, GMF y tope diario tienen que ser la misma operación. Además, 50 POST concurrentes sobre la misma cuenta deben quedar consistentes y por debajo de 200 ms en el percentil 95.
- **Alternativas consideradas:** varias sentencias en una transacción de TypeScript (leer cuenta, decidir, actualizar, insertar). Funciona y fue el primer corte; cada request hace cuatro viajes y el orden “insertar y luego bloquear” se cruza con el `FOR UPDATE` por la llave foránea. Una función `aplicar_transferencia` que bloquea la cuenta, decide, actualiza e inserta.
- **Decisión:** un solo `SELECT * FROM aplicar_transferencia(...)`. El rechazo también se inserta ahí, ya con su código, porque un `CHECK` inmediato no deja guardar una fila “a medias”.
- **Por qué:** con 50 solicitudes sobre la misma fila, el tiempo lo marca la cola del candado, no el marco HTTP. Un viaje menos importa. La regla queda al lado del dato que protege.
- **Consecuencias y trade-offs:** hay dos copias de la fórmula, la de TypeScript para la vista previa y la de SQL para el dinero. El comentario en `gmf.ts` obliga a cambiar las dos.
- **Dónde se ve:** `server/sql/001_esquema.sql`, `server/src/transferencias.ts`.

### D-04 Tope diario sobre el monto, evaluado antes que el saldo

- **Tema:** diseño
- **Contexto:** S3 y S4. 7.500.000 desde AH-001 llega justo al tope de 20.000.000 y aun así no cabe en el saldo. 7.500.001 se pasa del tope.
- **Alternativas consideradas:** evaluar primero el saldo, y la persona vería “fondos insuficientes” también cuando el problema es el tope. Evaluar el tope sobre monto + GMF, que castiga más a la cuenta no exenta. Evaluar el tope sobre el monto y antes que el saldo.
- **Decisión:** se compara `usado_hoy + monto` con 20.000.000. Solo si pasa, se calcula el GMF y se mira el saldo. Igualdad exacta del tope y del saldo sí se acepta.
- **Por qué:** T-1 y T-2 están expresadas en monto. Un rechazo por tope no debe verse como falta de plata, porque el formulario le pediría a la persona bajar el monto por la razón equivocada.
- **Consecuencias y trade-offs:** una cuenta exenta y una que no lo es comparten el mismo tope de monto, aunque el débito total de la segunda sea mayor.
- **Dónde se ve:** `shared/src/gmf.ts`, la rama de `LIMITE_DIARIO_EXCEDIDO` en `aplicar_transferencia`, pruebas de 7.500.000 y 7.500.001 sobre AH-001.

### D-05 El cupo exento y el uso del día viven en la fila de la cuenta

- **Tema:** datos
- **Contexto:** cada POST no puede hacer `SUM` del mes. En CC-310 eso sería sumar decenas de miles de filas con el candado tomado.
- **Alternativas consideradas:** calcular el usado del día y el acumulado exento con un agregado sobre `transferencias` dentro de la transacción. Correcto y caro justo en el camino caliente. Guardar `acumulado_diario`, `fecha_acumulado_diario`, `acumulado_exento_mes` y `mes_acumulado_exento` en `cuentas`, y ponerlos a cero cuando el día o el mes de Bogota ya no coinciden.
- **Decisión:** los acumuladores van en la cuenta. Solo una aceptada los mueve. Un rechazo por tope o por saldo no los toca. El mes exento se reinicia el día 1; el diario, al cambiar la fecha. Las dos cosas en America/Bogota.
- **Por qué:** el percentil 99 de microempresas es 21.000 movimientos al mes. Sumar eso 50 veces seguidas, con la fila bloqueada, no cabe en 200 ms.
- **Consecuencias y trade-offs:** un `UPDATE` directo a `cuentas` desfasa el cupo (R4). El historial deja de ser la fuente del tope. Lo acepto porque el único escritor previsto es la función.
- **Dónde se ve:** columnas de `cuentas` en `001_esquema.sql` y el `UPDATE` de la función. Pruebas de cambio de día y de mes.

### D-06 La idempotencia se compromete junto con el débito

- **Tema:** diseño
- **Contexto:** el cliente reintenta solo si no hay respuesta en 5 s, hasta dos veces. El 26 de octubre ese reintento creó un segundo 201.
- **Alternativas consideradas:** una tabla o Redis de claves, fuera de la transacción del débito. Responde rápido y puede devolver “ya hecha” cuando el débito aún no se comprometió, o al revés. Exigir `Idempotency-Key`, guardar el hash del cuerpo y la respuesta JSON en la misma fila de la transferencia, con índice único parcial `(cliente_id, clave) WHERE clave IS NOT NULL`.
- **Decisión:** la clave viaja en el POST. Misma clave y mismo cuerpo: se devuelve el JSON guardado, sea 201 o 422 de negocio. Misma clave y otro cuerpo: 409. Diez POST concurrentes con la misma clave dejan un solo débito. Las filas de semilla tienen clave nula y no chocan con el índice.
- **Por qué:** el reintento del incidente es el mismo cuerpo unos segundos después. La clave tiene que ver el débito ya comprometido o no existir todavía. Redis no da esa atomicidad con el saldo.
- **Consecuencias y trade-offs:** sin clave el POST ni siquiera intenta debitar (422, campo `Idempotency-Key`). Un canal que genere una clave nueva por intento recrea el incidente (R1). La pantalla usa una clave por envío y la conserva en “Reintentar el mismo envío”.
- **Dónde se ve:** `aplicar_transferencia`, `ux_transferencias_idempotencia`, `client/src/api.ts`.

### D-07 El historial es una página con cursor, no el mes

- **Tema:** rendimiento
- **Contexto:** v3 hacía `SELECT *` del mes. CC-310 tiene 38.000 filas. El máximo de una microempresa es 41.300 al mes.
- **Alternativas consideradas:** devolver el mes y paginar en el navegador, que es v3. `LIMIT/OFFSET`, que en la página 2.000 sigue recorriendo las anteriores. Cursor `(fecha_hora, secuencia)` con páginas de 20 y tope de 50, índice `(cuenta_origen_id, fecha_hora DESC, secuencia DESC)`.
- **Decisión:** cursor en base64url de `fecha|secuencia`. El índice incluye la cuenta porque la consulta siempre es de una cuenta; el índice solo por `fecha` que sugirió el asesor el 26 de octubre no sirve.
- **Por qué:** el percentil 95 tiene que quedar bajo 200 ms para cualquier cuenta del banco, no solo para C-1001. La página de 20 filas usa el índice y no depende de cuántas haya detrás.
- **Consecuencias y trade-offs:** no se puede saltar a “la página 40” sin recorrer. Para un historial de transferencias, “más antiguas” alcanza. El pool de la API queda en 8, no en 20: medí 50 débitos y, con más conexiones esperando el mismo `FOR UPDATE`, el percentil 95 empeora (D-08). Subir el pool de v3 de 20 a 40 fue justo lo que agravó el 26 de octubre.
- **Dónde se ve:** `listarTransferencias`, `ix_transferencias_cuenta_fecha`, `statement_timeout` de 2 s en `server/src/db.ts`.

### D-08 `synchronous_commit=off` solo en el Postgres local

- **Tema:** rendimiento
- **Contexto:** 50 POST sobre la misma cuenta se serializan en la fila. En este Docker, un `UPDATE` con fsync encendido costaba unos 4,3 ms. Cincuenta de esos, uno detrás de otro, ya pasan de 200 ms antes de sumar HTTP. Con `synchronous_commit=off`, la función sola tarda unos 1,5 ms.
- **Alternativas consideradas:** dejar el fsync encendido y declarar que esta máquina no llega. Subir el pool: lo medí, y con 20 conexiones esperando el mismo candado el POST por HTTP quedó en p95 333 ms, peor que con menos conexiones. Quitar el candado, que rompería el saldo. Apagar el commit síncrono solo en el contenedor local y dejar el pool en 8.
- **Decisión:** `docker-compose.yml` arranca Postgres con `synchronous_commit=off`. El pool de la API es 8 (`POOL_MAX`). Producción deja el commit síncrono encendido y el WAL en un disco que absorba esa cola. No lo apago en el código de la API ni subo el umbral del script.
- **Por qué:** el objetivo es medible aquí. El cuello no era la regla de negocio. Con fsync apagado y pool 8, `npm run rendimiento` dio: GET de la primera página de CC-310, p50 7,9 ms y p95 12,5 ms (el `EXPLAIN ANALYZE` usa `ix_transferencias_cuenta_fecha` y ejecuta en 0,097 ms); 50 POST concurrentes de 10.000 sobre CC-002, 50 respuestas 201, saldo 2.498.000, p50 124,6 ms y p95 138,8 ms.
- **Consecuencias y trade-offs:** un apagado brusco del contenedor puede perder el último instante de débitos ya respondidos (R2). Por eso está en el compose y no como consejo de producción. Si en otra máquina el percentil 95 pasa de 200 ms, el script sale con código 1 y el número se reporta, no se reescribe.
- **Dónde se ve:** `docker-compose.yml`, `server/scripts/rendimiento.ts`.

### D-09 Enmascarar al salir, y no decir si la cuenta ajena existe

- **Tema:** seguridad
- **Contexto:** el número destino y el documento no pueden aparecer completos en la consulta, en los registros ni en el almacenamiento del navegador. Nadie ve cuentas de otros clientes. 401 y 403 van sin detalle interno.
- **Alternativas consideradas:** no guardar el número completo, que impide el ACH. Cifrar la columna y seguir mostrando el valor descifrado en un log mal puesto. Guardar el valor completo en la tabla y enmascarar en la respuesta, en el log y en el navegador.
- **Decisión:** la tabla guarda el dato (el envío real lo necesita). El GET muestra los últimos 4 caracteres. `auditoriaTransferencia` no incluye cuenta destino ni documento. Las respuestas llevan `cache-control: no-store`. Cuenta inexistente y cuenta de otro cliente responden las dos 403 `NO_AUTORIZADO`. Sin token, 401 `NO_AUTENTICADO`.
- **Por qué:** el requisito habla de respuestas, registros y navegador, no de borrar el dato que el banco tiene que enviar. El 403 único evita confirmar ids ajenos.
- **Consecuencias y trade-offs:** un volcado de la base sigue teniendo el número completo. Es deuda aceptada y está en R5. Quien agregue un `console.log(request.body)` la rompe.
- **Dónde se ve:** `presentar` en `transferencias.ts`, `auditoriaTransferencia`, el `onSend` de `app.ts`, pruebas que buscan los números completos en el JSON.

### D-10 La sesión de C-1001 es un token fijo y se cierra en el cliente a los 3 minutos

- **Tema:** seguridad
- **Contexto:** el usuario de prueba ya está autenticado. No se pide un proveedor real. La sesión del banco dura 3 minutos sin interacción y al cerrarse no queda dato en el dispositivo.
- **Alternativas consideradas:** una cookie de login con usuario y clave de mentira, que parece IAM y no lo es. Guardar el formulario en `sessionStorage` para sobrevivir al refresco, que deja la transferencia en el dispositivo. Token `Bearer prueba-c1001` en una constante, estado solo en memoria del componente, cierre a los 3 minutos con aviso a los 30 segundos.
- **Decisión:** la pantalla manda siempre ese token. `prueba-e2040` existe para el script de volumen y no está en la interfaz. Cada tecla o clic reinicia el plazo. Al vencer se tira el estado. “Volver a entrar” no lo recupera.
- **Por qué:** el enunciado permite simular al autenticado y pide documentarlo. El almacenamiento del navegador es justo lo que no puede quedar.
- **Consecuencias y trade-offs:** refrescar la página pierde el formulario. Duele, y es preferible a dejar el documento del titular en disco. El token está en el código: sirve para esta prueba y no para un canal real (R8).
- **Dónde se ve:** `server/src/config.ts` (`TOKENS_LOCALES`), `client/src/api.ts` (`TOKEN_SESION`), `client/src/sesion.ts`, `client/src/Pantalla.tsx`.

### D-11 El reintento usa la misma clave y, si se agota, mira el historial

- **Tema:** diseño
- **Contexto:** el canal reintenta hasta dos veces si no hay respuesta en 5 s. Hay que cumplirlo sin repetir el débito.
- **Alternativas consideradas:** reintentar también los 500 y los 422, que duplicaría rechazos y podría repetir un débito si el 500 ocurrió después de comprometer. Reintentar solo `TimeoutError` y `TypeError`, tres intentos en total (el original más dos), la misma `Idempotency-Key`, `AbortSignal.timeout`. Si los tres se agotan, volver a leer el historial y, si apareció una aceptada nueva con el mismo monto y el mismo banco, mostrarla como resultado.
- **Decisión:** esa segunda. Un 422 de saldo deja el formulario como estaba y no se reintenta. El botón de reintento manual reutiliza la clave.
- **Por qué:** el evento del 26 de octubre es `sin_respuesta_5s`, no un error de validación. Adoptar la fila que sí se grabó evita que la persona arme otro envío creyendo que el primero no existió.
- **Consecuencias y trade-offs:** la adopción por monto y banco puede coincidir con otra transferencia igual hecha en paralelo desde otro dispositivo. En este corte hay una sola sesión. Si eso importara, la adopción tendría que buscar la clave, y la clave no sale en el GET.
- **Dónde se ve:** `enviarTransferencia` en `client/src/api.ts` y el `catch` de red en `Pantalla.tsx`. Prueba de tres intentos con la misma clave.

### D-12 La pantalla es una sola, en español, con resumen y el formulario quieto

- **Tema:** diseño
- **Contexto:** una pantalla para C-1001, resumen antes de enviar, resultado con el débito total o el error en su campo, historial de la cuenta elegida que se actualiza. WCAG 2.2 AA. El 51 % tiene más de 55 años.
- **Alternativas consideradas:** un asistente de varios pasos que desmonte el formulario, que es la queja de las encuestas. Una tabla densa estilo consola. Una página: origen AH-001 o CC-002, datos, botón “Revisar transferencia”, resumen con gravamen y total, confirmar o volver. Texto de 18 px, controles de al menos 44 px, foco visible, errores con `aria-invalid` y un resumen que enlaza al campo.
- **Decisión:** esa página. El resumen muestra la cuenta destino y el documento completos porque la persona tiene que verificarlos antes de soltar el dinero; no se guardan. Al aceptar, esos dos campos se vacían y el historial se recarga. Un rechazo de negocio deja escrito lo demás.
- **Por qué:** el enunciado pide el resumen y asociar el error al campo. Conservar lo escrito responde a la frase de las encuestas. No hay diseño de alta fidelidad porque el enunciado dice que no se espera.
- **Consecuencias y trade-offs:** el contraste de color se calculó aparte (`#1c1917` sobre `#f7f4ef`, blanco sobre `#0f3d32`, `#9f1239` sobre blanco, `#9a3412` sobre `#fff7ed`, foco `#0b5cab`). axe en jsdom no computa contraste, así que esa regla va en `contraste.test.ts` y axe la tiene desactivada. Está dicho en “Qué probé”.
- **Dónde se ve:** `client/src/Pantalla.tsx`, `client/src/estilos.css`.

### D-13 La semilla reconstruye el día de hoy y las 38.000 filas por SQL

- **Tema:** datos
- **Contexto:** T-1, T-2 y T-3 son de “hoy”. Unas horas fijas (08:15, 09:40, 11:05) quedaban en el futuro cuando la prueba corría a media mañana, y el tope diario no las contaba.
- **Alternativas consideradas:** fechas fijas del 16 de diciembre, que caducan al día siguiente. Insertar las 38.000 una por una desde Node. `generate_series` en SQL y marcas relativas a `now()` en Bogota: T-1, T-2 y T-3 quedan 150, 90 y 30 segundos antes de sembrar, recortadas para no salir del día.
- **Decisión:** lo segundo. `npm start` tira el esquema y siembra de nuevo. CC-310 usa `0310000310`, saldo sintético de 500.000.000 y GMF calculado en SQL. El orden del historial, a igual timestamp, es por `secuencia` descendente, así que T-3 sigue arriba de T-2 y T-1.
- **Por qué:** la semilla tiene que cargar en segundos y las pruebas de “hoy” tienen que pasar a cualquier hora.
- **Consecuencias y trade-offs:** no hay datos durables entre arranques. Los destinos de ejemplo son inventados (S8). El acumulado diario de CC-310 puede superar el tope (S10).
- **Dónde se ve:** `server/src/semilla.ts`.

### D-14 Qué dejé fuera a propósito

- **Tema:** proceso
- **Contexto:** el enunciado dice que no se espera más de un corte, ni alta fidelidad, ni nube, ni un IAM real, ni más endpoints o entidades.
- **Alternativas consideradas:** sumar `GET /v1/cuentas`, un login y cifrado de columna “por si acaso”. Cada uno come el tiempo del incidente y de las pruebas de borde.
- **Decisión:** no hay ORM, no hay Redis, no hay offset, no hay índice solo por fecha, no se oculta el historial de los `E-`, no hay cifrado de columna, no hay más entidades que `Cuenta` y `Transferencia`. `GET /salud` es operativo, no de negocio. El pool queda en 8.
- **Por qué:** el 26 de octubre se agravó con remedios que no tocaban la causa (más conexiones, un índice sobre `fecha`, apagar el GET de las microempresas). Repetirlos aquí sería no haber leído el registro.
- **Consecuencias y trade-offs:** un junior que necesite el filtro de fechas tiene que extender este GET, no crear otro. Para eso está `GUIA-EXTENSION.md`.
- **Dónde se ve:** esta entrada, `INCIDENTE.md`, `GUIA-EXTENSION.md`.

## Qué probé y qué no

Probé, con `npm test`:

- Reglas de GMF, exención, tope antes que saldo, cambio de día y de mes, enmascarado y validación, en `shared/`.
- API contra Postgres de prueba: bordes de AH-001 y CC-002 (cupo exacto, 800.125 con GMF 1, saldo exacto en cero, un peso más, tope exacto y tope más un peso, 10.000.000, rechazo que no mueve acumulados), idempotencia concurrente, 50 POST con saldo exacto, 8 envíos de los cuales solo 5 caben, paginación, 401, 403 y cursor inválido.
- Pantalla: envío aceptado que actualiza el historial y vacía cuenta y documento; error de saldo pegado al monto con el resto intacto; sesión cerrada sin el formulario; reintento de la API con la misma clave; axe sobre el formulario y el resumen (WCAG 2.2 AA, salvo contraste).
- Contraste de los pares de color con la fórmula WCAG, porque jsdom no lo calcula y axe no puede verlo.

Probé, con `npm run rendimiento`, el GET de CC-310 y los 50 POST. Resultado en esta máquina: GET p50 7,9 ms y p95 12,5 ms; POST p50 124,6 ms y p95 138,8 ms, 50 aceptadas y saldo 2.498.000. El plan de la página usa `ix_transferencias_cuenta_fecha` (0,097 ms). Con el pool en 20, el mismo POST había quedado en p95 333 ms.

Probé la pantalla en el navegador de la herramienta, contra la API levantada con `npm start`:

- AH-001 mostró saldo 5.250.000, tope restante 7.500.000 y cupo exento restante 800.000. El historial salió T-3, T-2, T-1, con la cuenta destino enmascarada.
- Un envío de 100.000 pasó por el resumen (gravamen 0, total 100.000), respondió 201 y el historial quedó con la fila nueva enmascarada. El saldo pasó a 5.150.000. Cuenta destino y documento se vaciaron. `localStorage` y `sessionStorage` quedaron en cero. El log de auditoría no trae ni la cuenta destino ni el documento.
- Un segundo intento de 7.400.001 mostró el aviso de tope diario y dejó “Confirmar transferencia” deshabilitado, con lo escrito todavía en el formulario.

No sustituye una pasada en Chrome, Edge y Firefox instalados. La pantalla se vio en el Chromium de la herramienta.

No probé:

- Chrome, Edge y Firefox instalados, más allá del Chromium de la herramienta y de lo que axe y Testing Library cubren en jsdom.
- Un corte de ACH ni la compensación de las 23 duplicadas: es el procedimiento de `INCIDENTE.md`, no hay red del banco.
- El cierre de sesión esperando 3 minutos reales. La máquina de estados está probada con el reloj inyectado (`limiteInactividadMs` en la prueba de sesión cerrada).
- Carga de 41.300 filas. La cuenta de volumen es la pedida, 38.000.
- Accesibilidad con lector de pantalla. axe no lo reemplaza.

## Lo que dejé fuera y por qué

Quedó fuera lo que D-14 enumera: nube, IAM, ACH, ORM, Redis, cifrado de columna, más pantallas y el filtro por fechas. Ese filtro está especificado para que otra persona lo agregue, que es lo que la Parte 3 pide, no implementado, porque el tiempo se fue a las reglas de borde y al incidente.

Tampoco separé el GMF en un servicio. Para dos endpoints, un proceso y una función SQL se leen de un tirón en la sustentación. Partirlo ahora escondería la regla.

## Si tuviera más tiempo

1. Implementar el filtro de `GUIA-EXTENSION.md` y dejar el `EXPLAIN` de CC-310 con rango en el script de rendimiento.
2. Medir los 50 POST con `synchronous_commit=on` en un disco de WAL decente y quitar el apagado del compose si el percentil 95 ya cupiera.
3. Pasar la pantalla por teclado en Chrome, Edge y Firefox, y con un lector de pantalla, y anotar lo que axe no ve.
4. Hacer que la adopción tras el timeout busque la clave y no solo monto y banco (D-11).
5. Un ensayo de compensación de un duplicado, con la fila original intacta y el crédito referenciando el id, para poder mostrarlo en la sustentación sin tocar el corte de C-1001.
