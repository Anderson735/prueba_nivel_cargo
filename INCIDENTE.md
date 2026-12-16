# Incidente del 26 de octubre de 2026

Canal de transferencias v3, hora de Colombia. El registro tiene 30 líneas. La pregunta es qué las produjo y en qué capa nació el defecto.

## Qué se observa, en orden

1. A las 08:55 se despliega web-canal 4.12.0. El único cambio declarado es textos de ayuda. El despliegue termina bien.
2. A las 09:00 la base está holgada: CPU 31 %, 6 de 20 conexiones, espera de pool 0 ms.
3. A las 09:04 un GET del cliente persona C-1001, cuenta AH-001, responde 200 en 84 ms.
4. A las 09:05 entra el GET de la microempresa E-2040, cuenta CC-310, mes 2026-10. La consulta `SELECT * FROM transferencias WHERE cuenta_id = ? AND mes = ?` devuelve 37.912 filas en 7,9 s. La API responde 200 en 8,9 s.
5. El navegador de E-2040 (Chrome) registra una tarea larga de 4.810 ms y 612 MB de memoria.
6. A las 09:07 el mismo GET, ahora de E-1187 / CC-118, corta por el gateway a los 10 s (504, dos veces).
7. A las 09:08 el pool está lleno: 20/20, espera 4,6 s, CPU 47 %.
8. En ese momento C-5530 hace POST de 350.000. No hay respuesta a los 5 s y el cliente web dispara `reintento_automatico` con motivo `sin_respuesta_5s`. Los dos POST terminan en 201: T-88120 (5,4 s) y T-88121 (1,1 s).
9. El rollback a 4.11.3 (09:31) no detiene el patrón. A las 09:41 C-6402 repite el caso: T-88410 y T-88411, el segundo un segundo después.
10. Subir el pool a 40 (10:02) empeora la base: CPU 88 %, 40/40, espera 7,2 s. E-2040 sigue con tarea larga de 5,2 s y 640 MB. Sigue habiendo 504.
11. A las 11:35 se restringe el GET a clientes `C-`. En cinco minutos la base vuelve a 29 % de CPU y 7 conexiones. Las microempresas quedan sin historial (línea 30).
12. El soporte cierra el día con 214 llamadas y 23 duplicados confirmados. A las 09:40 solo se habían reportado 9: el conteo que vale es el confirmado de las 11:41.

## Hipótesis descartadas

### H1. El despliegue 4.12.0 (textos de ayuda) rompió el canal

El cambio declarado es solo textos. El GET de C-1001 a las 09:04, después del despliegue, responde 200 en 84 ms. El rollback a 4.11.3 queda en estado OK a las 09:31 y aun así a las 09:41 salen T-88410 y T-88411. Si la causa fuera el paquete web, el rollback habría cortado los duplicados. No lo hizo.

### H2. Falta el índice `ix_trf_fecha(fecha)` que sugirió el asesor

La consulta filtra por cuenta y por mes, y devuelve todas las columnas de 37.912 filas. Un índice solo sobre `fecha` no acota la cuenta. Aunque un índice compuesto bajara los 7,9 s de la consulta, la API seguiría entregando el mes entero y el navegador seguiría pintando esas filas: la línea 07 ya muestra 4,8 s y 612 MB en Chrome con la respuesta en la mano, y la línea 25 repite el patrón en Edge después de ampliar el pool. El índice sugerido no explica ni el peso en el cliente ni los dos 201.

### H3. El pool de 20 conexiones es pequeño y con 40 se resuelve

A las 09:00, con 6 conexiones, no hay incidente. El pool se llena cuando las consultas largas ocupan una conexión durante segundos (líneas 05, 06, 11). Al pasarlo a 40, la CPU sube de 47 % a 88 %, la espera de 4,6 s a 7,2 s y los 504 continúan (líneas 23, 24, 26). Ampliar el pool multiplicó el trabajo concurrente sobre la misma consulta pesada. Es un síntoma, no la causa.

### H4. El corte del gateway a los 10 s genera el doble débito

Los 504 caen sobre GET y duran exactamente 10.000 ms (líneas 09, 10, 26). Los duplicados son POST que responden 201, con ids distintos (líneas 14, 15, 21, 22). El reintento que registra el navegador espera 5 s, no 10, y el motivo es `sin_respuesta_5s`. El gateway explica por qué algunas pantallas de historial fallan. No explica por qué el segundo POST se contabiliza como otra transferencia.

### H5. La persona hizo doble clic

El evento de RUM es `reintento_automatico`, no un segundo clic. Los dos 201 quedan a un segundo de distancia y el primero ya había tardado más de 5 s. El mismo patrón se repite con otro cliente después del rollback. Encaja con la política del canal de reintentar solo si no hay respuesta, no con un doble envío manual.

### H6. Una fuga de memoria del navegador, o un fallo de Firefox

C-9011 en Firefox, a las 09:20, mide 120 ms y 48 MB (línea 18). Las tareas largas y los cientos de megabytes aparecen en Chrome y Edge solo en el cliente E-2040, el de las ~38.000 filas (líneas 07 y 25). Una fuga no crea dos filas con id distinto en la base. El costo de pintar el mes completo sí es real, y es consecuencia del contrato del GET, no el origen del débito duplicado.

### H7. El formulario “saca” al usuario y por eso reenvía

La queja de las encuestas (el formulario se pierde a mitad de camino) es anterior y de otro tipo. El registro del 26 de octubre habla de pantallas que se quedan cargando y de débitos duplicados. No hay una línea de validación que descarte el formulario. El despliegue de textos no cambió esa regla. Esta hipótesis no explica T-88120 y T-88121.

## Causa raíz y capa

La cadena empieza en el contrato de v3: `GET /v3/transferencias?cuenta=&mes=` devuelve, en una sola respuesta, todas las transferencias del mes, y el cliente las pinta en una tabla. Para una persona (mediana 9, percentil 99 de 140) eso cabe en 84 ms. Para una microempresa el máximo de diseño es 41.300 movimientos al mes; CC-310 ya iba por 37.912 el día 26. Esa lectura ocupa una conexión del pool durante varios segundos, el pool de 20 se agota y el POST de una persona, que antes no competía con nadie, espera más de 5 s.

Ahí entra el segundo defecto, sin el cual no habría doble débito: el cliente reintenta solo el POST cuando no hay respuesta a los 5 s, y v3 trata cada POST como una operación nueva. El primer POST sí se comprometió (201, T-88120); el reintento creó otro (T-88121). El rollback del texto de ayuda no tocó ni el GET ni la falta de idempotencia, por eso el patrón siguió a las 09:41.

La capa de origen es la API de consulta de v3: el diseño de “todo el mes en una respuesta”. El doble débito se materializa en la pareja cliente–API del POST, porque el reintento automático no es idempotente. La base y el gateway se degradan como consecuencia; no son el defecto que hay que corregir primero. La bandera de las 11:35 lo confirma por eliminación: al dejar el GET solo para clientes `C-`, la carga desaparece y el costo visible pasa a ser otro, las microempresas sin historial.

## Cómo tratar las 23 transferencias duplicadas

No se borran filas. El par que el registro deja ver es siempre el mismo: mismo cliente, misma cuenta, mismo monto, dos 201 separados por cerca de un segundo, ids consecutivos. El primero es la transferencia que el cliente pidió; el segundo es el reintento. En los casos nombrados, el duplicado es el id mayor: T-88121 y T-88411. Las otras 21 se arman igual, cruzando el log de POST 201 con el evento `reintento_automatico` y el conteo confirmado de las 11:41 (no el de las 09:40, que aún iba en 9).

Para cada par:

1. Confirmar que el segundo id no tiene un movimiento de negocio distinto (mismo monto, misma cuenta, misma ventana de un segundo).
2. Si el segundo envío ya salió por ACH hacia el otro banco, pedir la reversa de ese envío. Si todavía no salió, no despacharlo.
3. Acreditar en la cuenta de origen el débito total de esa segunda operación (monto más GMF) con un movimiento de compensación que referencia el id duplicado.
4. Dejar las dos filas. La segunda queda marcada como reversada por compensación, con el id del crédito. Hace falta el rastro para explicar la llamada al cliente.
5. Avisar a la persona el valor devuelto y el id original que sí vale.

No se “arregla” reescribiendo el saldo a mano sin movimiento: el saldo y el historial dejarían de cuadrar, y el GMF del duplicado también hay que devolverlo.

## Qué impide que se repita en este corte

- El GET de v1 no acepta “el mes completo”. Devuelve como mucho 50 filas, 20 por defecto, con cursor por `(fecha_hora, secuencia)` y el índice `(cuenta_origen_id, fecha_hora DESC, secuencia DESC)`. CC-310 se consulta en una página, no en 38.000 filas.
- Cada conexión de la API tiene `statement_timeout` de 2 s. Una consulta que se desborde no retiene el pool hasta el corte de 10 s del gateway.
- El pool de este corte es 8, no 40 ni el de v3 por costumbre. Una página ya no retiene la conexión durante segundos. Medido aparte, más backends esperando el mismo `FOR UPDATE` alargan el percentil 95 del POST (D-08 en `DECISIONES.md`).
- El POST exige `Idempotency-Key`. La misma clave y el mismo cuerpo devuelven la respuesta guardada y no debitan otra vez. La clave vive en la misma transacción que el débito, con índice único `(cliente_id, clave_idempotencia)` y candado `FOR UPDATE` sobre la cuenta.
- El cliente reintenta como máximo dos veces, solo si no hubo respuesta (timeout o fallo de red), y las tres llamadas llevan la misma clave. Un 422 o un 201 no se reintentan. Si los tres intentos agotan el tiempo, la pantalla vuelve a leer el historial y, si ya apareció una aceptada con el mismo monto y el mismo banco, la adopta en lugar de invitar a armar otro envío.
- El historial de microempresas sigue existiendo. La bandera “GET solo para C-” queda descartada: resolvió la CPU y abrió el reclamo de la línea 30.
