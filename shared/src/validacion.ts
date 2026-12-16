import { MONTO_MAXIMO, MONTO_MINIMO } from './gmf.js'

export const BANCOS_DESTINO = [
  { codigo: '001', nombre: 'Banco Andino' },
  { codigo: '002', nombre: 'Banco del Café' },
  { codigo: '003', nombre: 'Cooperativa del Quindío' },
] as const

export type CodigoBanco = (typeof BANCOS_DESTINO)[number]['codigo']
export type TipoCuenta = 'AHORROS' | 'CORRIENTE'
export type TipoDocumento = 'CC' | 'CE' | 'NIT' | 'PA'

export type SolicitudTransferencia = {
  cuentaOrigenId: string
  bancoDestino: CodigoBanco
  tipoCuentaDestino: TipoCuenta
  numeroCuentaDestino: string
  tipoDocumentoTitular: TipoDocumento
  numeroDocumentoTitular: string
  monto: number
  concepto: string | null
}

export type ErrorCampo = {
  codigo: 'DATOS_INVALIDOS' | 'MONTO_FUERA_DE_RANGO'
  mensaje: string
  campo: string
}

const CONCEPTO = /^[\p{L}\p{N} .,#/-]{1,30}$/u

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor)
}

function documentoValido(tipo: TipoDocumento, numero: string): boolean {
  if (tipo === 'CC' || tipo === 'CE') return /^\d{6,10}$/.test(numero)
  if (tipo === 'NIT') return /^\d{9,10}$/.test(numero)
  return /^[A-Z0-9]{5,20}$/.test(numero)
}

function mensajeDocumento(tipo: TipoDocumento): string {
  if (tipo === 'CC' || tipo === 'CE') return 'El documento debe tener entre 6 y 10 dígitos, sin puntos ni espacios.'
  if (tipo === 'NIT') return 'El NIT debe tener 9 o 10 dígitos, sin el guion.'
  return 'El pasaporte debe tener entre 5 y 20 letras o números, sin espacios.'
}

/**
 * Misma validación para el cliente y el servidor. Devuelve todos los errores
 * para el formulario y el servidor responde el primero, en este orden.
 */
export function validarSolicitud(
  entrada: unknown,
): { ok: true; valor: SolicitudTransferencia } | { ok: false; errores: ErrorCampo[] } {
  if (!esObjeto(entrada)) {
    return {
      ok: false,
      errores: [
        {
          codigo: 'DATOS_INVALIDOS',
          campo: 'cuerpo',
          mensaje: 'La solicitud no tiene el formato esperado.',
        },
      ],
    }
  }

  const errores: ErrorCampo[] = []
  const cuentaOrigenId = entrada.cuentaOrigenId
  if (typeof cuentaOrigenId !== 'string' || !/^[A-Z0-9-]{1,20}$/.test(cuentaOrigenId)) {
    errores.push({
      codigo: 'DATOS_INVALIDOS',
      campo: 'cuentaOrigenId',
      mensaje: 'Elige una cuenta de origen.',
    })
  }

  const bancoDestino = entrada.bancoDestino
  if (bancoDestino !== '001' && bancoDestino !== '002' && bancoDestino !== '003') {
    errores.push({
      codigo: 'DATOS_INVALIDOS',
      campo: 'bancoDestino',
      mensaje: 'Elige el banco destino: Banco Andino, Banco del Café o Cooperativa del Quindío.',
    })
  }

  const tipoCuentaDestino = entrada.tipoCuentaDestino
  if (tipoCuentaDestino !== 'AHORROS' && tipoCuentaDestino !== 'CORRIENTE') {
    errores.push({
      codigo: 'DATOS_INVALIDOS',
      campo: 'tipoCuentaDestino',
      mensaje: 'Elige si la cuenta destino es de ahorros o corriente.',
    })
  }

  const numeroCuentaDestino = entrada.numeroCuentaDestino
  if (typeof numeroCuentaDestino !== 'string' || !/^\d{10,16}$/.test(numeroCuentaDestino)) {
    errores.push({
      codigo: 'DATOS_INVALIDOS',
      campo: 'numeroCuentaDestino',
      mensaje: 'El número de la cuenta destino debe tener entre 10 y 16 dígitos, sin espacios.',
    })
  }

  const tipoDocumentoTitular = entrada.tipoDocumentoTitular
  const tipoDocumentoOk =
    tipoDocumentoTitular === 'CC' ||
    tipoDocumentoTitular === 'CE' ||
    tipoDocumentoTitular === 'NIT' ||
    tipoDocumentoTitular === 'PA'
  if (!tipoDocumentoOk) {
    errores.push({
      codigo: 'DATOS_INVALIDOS',
      campo: 'tipoDocumentoTitular',
      mensaje: 'Elige el tipo de documento del titular: CC, CE, NIT o PA.',
    })
  }

  let numeroDocumento = entrada.numeroDocumentoTitular
  if (typeof numeroDocumento !== 'string' || numeroDocumento.trim() === '') {
    errores.push({
      codigo: 'DATOS_INVALIDOS',
      campo: 'numeroDocumentoTitular',
      mensaje: 'Escribe el número de documento del titular.',
    })
  } else if (tipoDocumentoOk) {
    numeroDocumento = tipoDocumentoTitular === 'PA' ? numeroDocumento.trim().toUpperCase() : numeroDocumento.trim()
    if (!documentoValido(tipoDocumentoTitular, numeroDocumento)) {
      errores.push({
        codigo: 'DATOS_INVALIDOS',
        campo: 'numeroDocumentoTitular',
        mensaje: mensajeDocumento(tipoDocumentoTitular),
      })
    }
  }

  const monto = entrada.monto
  if (typeof monto !== 'number' || !Number.isInteger(monto)) {
    errores.push({
      codigo: 'DATOS_INVALIDOS',
      campo: 'monto',
      mensaje: 'El monto debe ser un número entero de pesos, sin decimales.',
    })
  } else if (monto < MONTO_MINIMO || monto > MONTO_MAXIMO) {
    errores.push({
      codigo: 'MONTO_FUERA_DE_RANGO',
      campo: 'monto',
      mensaje: 'El monto debe ser un número entero entre 10.000 y 10.000.000 pesos.',
    })
  }

  let concepto: string | null = null
  if (entrada.concepto !== undefined && entrada.concepto !== null) {
    if (typeof entrada.concepto !== 'string') {
      errores.push({
        codigo: 'DATOS_INVALIDOS',
        campo: 'concepto',
        mensaje: 'El concepto puede tener hasta 30 caracteres, sin símbolos especiales.',
      })
    } else {
      const recortado = entrada.concepto.trim()
      if (recortado.length === 0) {
        concepto = null
      } else if (!CONCEPTO.test(recortado)) {
        errores.push({
          codigo: 'DATOS_INVALIDOS',
          campo: 'concepto',
          mensaje: 'El concepto puede tener hasta 30 caracteres, sin símbolos especiales.',
        })
      } else {
        concepto = recortado
      }
    }
  }

  if (errores.length > 0) return { ok: false, errores }

  return {
    ok: true,
    valor: {
      cuentaOrigenId: cuentaOrigenId as string,
      bancoDestino: bancoDestino as CodigoBanco,
      tipoCuentaDestino: tipoCuentaDestino as TipoCuenta,
      numeroCuentaDestino: numeroCuentaDestino as string,
      tipoDocumentoTitular: tipoDocumentoTitular as TipoDocumento,
      numeroDocumentoTitular: numeroDocumento as string,
      monto: monto as number,
      concepto,
    },
  }
}

/** Acepta 150000 o 150.000. La coma se rechaza: en Colombia indica centavos. */
export function interpretarMonto(
  texto: string,
): { ok: true; monto: number } | { ok: false; mensaje: string } {
  const limpio = texto.trim().replace(/\s/g, '')
  if (!limpio) {
    return { ok: false, mensaje: 'Escribe el monto en pesos, sin centavos.' }
  }
  if (limpio.includes(',') || /[^\d.]/.test(limpio)) {
    return {
      ok: false,
      mensaje: 'Escribe solo pesos enteros, sin centavos. Puedes usar puntos de miles, por ejemplo 150.000.',
    }
  }
  if (limpio.includes('.')) {
    const partes = limpio.split('.')
    const gruposValidos =
      partes.every((parte) => parte.length > 0) &&
      (partes[0]?.length ?? 0) <= 3 &&
      partes.slice(1).every((parte) => parte.length === 3)
    if (!gruposValidos) {
      return { ok: false, mensaje: 'Revisa los puntos de miles. Ejemplo: 150.000 o 150000.' }
    }
  }
  const monto = Number(limpio.replaceAll('.', ''))
  if (!Number.isSafeInteger(monto)) {
    return { ok: false, mensaje: 'El monto no es un número válido.' }
  }
  return { ok: true, monto }
}
