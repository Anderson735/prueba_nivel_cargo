import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import { validarSolicitud } from '@banco/compartido'
import { TOKENS_LOCALES } from './config.js'
import type { PoolBd } from './db.js'
import {
  auditoriaTransferencia,
  crearTransferencia,
  decodificarCursor,
  listarTransferencias,
} from './transferencias.js'

const CLAVE_ENVIO = /^[A-Za-z0-9_-]{8,80}$/

type Dependencias = {
  pool: PoolBd
  tokens?: Record<string, string>
  logger?: boolean
}

export async function construirAplicacion({
  pool,
  tokens = TOKENS_LOCALES,
  logger = false,
}: Dependencias): Promise<FastifyInstance> {
  const app = Fastify({
    logger,
    bodyLimit: 16 * 1024,
  })

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('cache-control', 'no-store')
    reply.header('pragma', 'no-cache')
    reply.header('x-content-type-options', 'nosniff')
    reply.header('referrer-policy', 'no-referrer')
    return payload
  })

  app.setErrorHandler((error, request, reply) => {
    const codigo = typeof error === 'object' && error && 'code' in error ? String(error.code) : 'DESCONOCIDO'
    request.log.error({ codigo }, 'error no controlado')
    reply.code(500).send({ codigo: 'ERROR_INTERNO' })
  })

  app.get('/salud', async () => ({ estado: 'ok' }))

  app.post('/v1/transferencias', async (request, reply) => {
    const clienteId = clienteDe(request, tokens)
    if (!clienteId) return reply.code(401).send({ codigo: 'NO_AUTENTICADO' })

    const validado = validarSolicitud(request.body)
    if (!validado.ok) {
      const error = validado.errores[0]
      return reply.code(422).send({ codigo: error?.codigo, mensaje: error?.mensaje, campo: error?.campo })
    }

    const clave = leerClave(request)
    if (!clave) {
      return reply.code(422).send({
        codigo: 'DATOS_INVALIDOS',
        mensaje: 'Falta la clave de envío de la transferencia.',
        campo: 'Idempotency-Key',
      })
    }

    const resultado = await crearTransferencia(pool, clienteId, clave, validado.valor)
    const codigo =
      typeof resultado.cuerpo.codigo === 'string'
        ? resultado.cuerpo.codigo
        : typeof resultado.cuerpo.estado === 'string'
          ? resultado.cuerpo.estado
          : 'DESCONOCIDO'
    request.log.info(
      auditoriaTransferencia(
        validado.valor,
        resultado.status,
        codigo,
        typeof resultado.cuerpo.id === 'string' ? resultado.cuerpo.id : undefined,
      ),
      'transferencia',
    )
    return reply.code(resultado.status).send(resultado.cuerpo)
  })

  app.get('/v1/transferencias', async (request, reply) => {
    const clienteId = clienteDe(request, tokens)
    if (!clienteId) return reply.code(401).send({ codigo: 'NO_AUTENTICADO' })

    const query = request.query
    if (!esConsulta(query)) {
      return reply.code(422).send({
        codigo: 'DATOS_INVALIDOS',
        mensaje: 'La consulta no tiene el formato esperado.',
        campo: 'cuentaOrigenId',
      })
    }

    const cuentaOrigenId = query.cuentaOrigenId
    if (typeof cuentaOrigenId !== 'string' || !/^[A-Z0-9-]{1,20}$/.test(cuentaOrigenId)) {
      return reply.code(422).send({
        codigo: 'DATOS_INVALIDOS',
        mensaje: 'Elige una cuenta de origen.',
        campo: 'cuentaOrigenId',
      })
    }

    const limite = leerLimite(query.limite)
    if (limite === null) {
      return reply.code(422).send({
        codigo: 'DATOS_INVALIDOS',
        mensaje: 'El tamaño de página debe ser un entero entre 1 y 50.',
        campo: 'limite',
      })
    }

    let cursor = null
    if (query.cursor !== undefined) {
      if (typeof query.cursor !== 'string') {
        return reply.code(422).send({
          codigo: 'DATOS_INVALIDOS',
          mensaje: 'El cursor de la página no es válido.',
          campo: 'cursor',
        })
      }
      cursor = decodificarCursor(query.cursor)
      if (!cursor) {
        return reply.code(422).send({
          codigo: 'DATOS_INVALIDOS',
          mensaje: 'El cursor de la página no es válido.',
          campo: 'cursor',
        })
      }
    }

    const resultado = await listarTransferencias(pool, clienteId, cuentaOrigenId, limite, cursor)
    return reply.code(resultado.status).send(resultado.cuerpo)
  })

  return app
}

function clienteDe(request: FastifyRequest, tokens: Record<string, string>): string | null {
  const encabezado = request.headers.authorization
  if (typeof encabezado !== 'string' || !encabezado.startsWith('Bearer ')) return null
  const token = encabezado.slice('Bearer '.length).trim()
  if (!token) return null
  return tokens[token] ?? null
}

function leerClave(request: FastifyRequest): string | null {
  const encabezado = request.headers['idempotency-key']
  if (typeof encabezado !== 'string' || !CLAVE_ENVIO.test(encabezado)) return null
  return encabezado
}

function leerLimite(valor: unknown): number | null {
  if (valor === undefined) return 20
  if (typeof valor !== 'string' || !/^\d+$/.test(valor)) return null
  const numero = Number(valor)
  if (numero < 1 || numero > 50) return null
  return numero
}

function esConsulta(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor)
}
