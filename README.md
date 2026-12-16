# Transferencias interbancarias — Banco Cafetero Digital

Corte vertical para el cliente de prueba C-1001: transferir desde una cuenta propia a otro banco y consultar el historial de esa cuenta. API, Postgres y una pantalla. Prueba DS-FS-20261119-ovgp.

## Qué necesitas

- Node.js 22 o superior
- Docker, con el daemon en marcha
- npm (viene con Node)

La base local escucha en el puerto **5433** del host para no chocar con un Postgres que ya use el 5432. Usuario, clave y base son `transferencias`. Esa clave solo existe en el contenedor de desarrollo; no es un secreto de producción.

## Un solo comando para levantarlo

```bash
npm install
npm start
```

Eso hace, en orden:

1. Levanta Postgres 16.
2. Crea el esquema y carga los datos de la sección 4.1, incluidas las 38.000 transferencias de CC-310.
3. Arranca la API en `http://127.0.0.1:3001` y la pantalla en `http://127.0.0.1:5173`.

`npm start` vuelve a migrar y a sembrar. Lo que hayas transferido en una corrida anterior se pierde al arrancar de nuevo.

Abre `http://127.0.0.1:5173`. La pantalla entra como C-1001. No hay login: el canal ya autenticó a la persona y este corte simula esa sesión con el token fijo `prueba-c1001`, guardado en una constante del cliente, en memoria. No se escribe en `localStorage` ni en `sessionStorage`. El token de E-2040 (`prueba-e2040`) solo lo usa el script de rendimiento para leer CC-310; la pantalla no lo ofrece.

La sesión de la pantalla se cierra a los 3 minutos sin teclado ni puntero. Unos 30 segundos antes avisa. Al cerrarse no queda dato de la transferencia. “Volver a entrar” muestra el formulario vacío.

## Cuentas de C-1001

| Cuenta | Tipo | Terminación | Saldo inicial | GMF |
|---|---|---|---|---|
| AH-001 | Ahorros | 5678 | 5.250.000 | Exenta, con 17.200.000 ya acumulados en el mes. Quedan 800.000 sin gravamen. |
| CC-002 | Corriente | 5432 | 3.000.000 | Paga 4 por mil sobre todo el monto. |

Hoy, desde AH-001, ya hay T-1 (7.500.000, aceptada), T-2 (5.000.000, aceptada) y T-3 (9.000.000, rechazada por tope diario). El usado del día es 12.500.000. Quedan 7.500.000 de los 20.000.000. T-3 no suma.

Montos en pesos enteros. El GMF es el 4 por mil, redondeado al peso más cercano y las mitades hacia arriba. Ejemplos que cubren las pruebas: 10.000 desde CC-002 generan 40 de gravamen; 10.125 generan 41; 800.125 desde AH-001, ya pasado el cupo exento en 125, generan 1.

Cada envío debita monto + GMF solo si el saldo alcanza y el monto no pasa el tope diario. Si no, la fila queda `RECHAZADA` y el saldo no se mueve.

## API

Autenticación: `Authorization: Bearer prueba-c1001`. Sin token válido, 401 `{ "codigo": "NO_AUTENTICADO" }`. Cuenta de otro cliente, o cuenta que no existe, 403 `{ "codigo": "NO_AUTORIZADO" }` sin decir si la cuenta está o no.

```bash
curl -s -X POST http://127.0.0.1:3001/v1/transferencias ^
  -H "Authorization: Bearer prueba-c1001" ^
  -H "Content-Type: application/json" ^
  -H "Idempotency-Key: envio-local-0001" ^
  -d "{\"cuentaOrigenId\":\"CC-002\",\"bancoDestino\":\"001\",\"tipoCuentaDestino\":\"AHORROS\",\"numeroCuentaDestino\":\"123456789012\",\"tipoDocumentoTitular\":\"CC\",\"numeroDocumentoTitular\":\"79111314\",\"monto\":10000,\"concepto\":\"Prueba\"}"
```

La misma clave con el mismo cuerpo devuelve la misma respuesta y no debita otra vez. La misma clave con otro cuerpo responde 409. Sin clave, 422.

```bash
curl -s -H "Authorization: Bearer prueba-c1001" ^
  "http://127.0.0.1:3001/v1/transferencias?cuentaOrigenId=AH-001&limite=20"
```

La página trae como mucho 50 filas (20 si omites `limite`), de la más reciente a la más antigua. `paginacion.siguienteCursor` pide la siguiente. La cuenta destino y el documento del titular llegan enmascarados. `GET /salud` responde `{ "estado": "ok" }` y no es un endpoint de negocio.

## Pruebas

Con Docker en marcha:

```bash
npm test
```

Levanta la base si no está, crea `transferencias_prueba`, y corre las pruebas de reglas, de API y de la pantalla (flujos de éxito y de error, sesión y axe para WCAG 2.2 AA).

## Rendimiento

En otra terminal, con `npm start` ya arriba (hace falta la semilla de 38.000 filas):

```bash
npm run rendimiento
```

Mide 100 lecturas de la primera página de CC-310 y 50 POST concurrentes de 10.000 sobre CC-002. Antes de los POST deja esa cuenta en el saldo inicial de 3.000.000. El objetivo es percentil 95 por debajo de 200 ms y saldo final 2.498.000 (50 × 10.040). El script sale con código 1 si no se cumple. Ese script gasta el saldo de prueba de CC-002; `npm start` lo vuelve a sembrar.

## Dónde está cada cosa

| Ruta | Qué es |
|---|---|
| `shared/` | GMF, validación, fechas de Bogota y enmascarado. Lo usan la API y la pantalla. |
| `server/sql/001_esquema.sql` | Tablas, índice del historial y la función que debita. |
| `server/src/` | Fastify, pool y los dos endpoints. |
| `client/src/Pantalla.tsx` | Formulario, resumen, resultado e historial. |
| `DECISIONES.md` | Cada decisión, con alternativas. |
| `INCIDENTE.md` | Causa del 26 de octubre. |
| `RIESGOS.md` | Riesgos, mitigación y cómo comprobarla. |
| `GUIA-EXTENSION.md` | Cómo agregar el filtro por fechas sin rehacer el corte. |

## Zona horaria

El día del tope y el mes del cupo exento se calculan en America/Bogota. El contenedor puede estar en UTC; las fechas de negocio no dependen de eso.
