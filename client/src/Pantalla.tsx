import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import {
  BANCOS_DESTINO,
  MENSAJE_LIMITE,
  MENSAJE_SALDO,
  TOPE_EXENTO_MENSUAL,
  decidirTransferencia,
  fechaEnBogota,
  formatoPesos,
  interpretarMonto,
  mesEnBogota,
  validarSolicitud,
  type SolicitudTransferencia,
} from '@banco/compartido'
import {
  TOKEN_SESION,
  enviarTransferencia,
  obtenerHistorial,
  type CuentaVista,
  type TransferenciaVista,
} from './api'
import { reducirSesion, type FaseSesion } from './sesion'

const CUENTAS = ['AH-001', 'CC-002'] as const
const NOMBRE_BANCO: Record<string, string> = Object.fromEntries(
  BANCOS_DESTINO.map((banco) => [banco.codigo, banco.nombre]),
)
const NOMBRE_TIPO: Record<string, string> = { AHORROS: 'Ahorros', CORRIENTE: 'Corriente' }
const DOCUMENTOS = [
  { codigo: 'CC', nombre: 'Cédula de ciudadanía' },
  { codigo: 'CE', nombre: 'Cédula de extranjería' },
  { codigo: 'NIT', nombre: 'NIT' },
  { codigo: 'PA', nombre: 'Pasaporte' },
] as const

type Formulario = {
  bancoDestino: string
  tipoCuentaDestino: string
  numeroCuentaDestino: string
  tipoDocumentoTitular: string
  numeroDocumentoTitular: string
  monto: string
  concepto: string
}

const FORMULARIO_VACIO: Formulario = {
  bancoDestino: '',
  tipoCuentaDestino: '',
  numeroCuentaDestino: '',
  tipoDocumentoTitular: 'CC',
  numeroDocumentoTitular: '',
  monto: '',
  concepto: '',
}

type Props = {
  fetchImpl?: typeof fetch
  timeoutMs?: number
  limiteInactividadMs?: number
  avisoAntesMs?: number
  faseInicial?: FaseSesion
}

type ResultadoExito = {
  id: string
  monto: number
  gmf: number
  debitoTotal: number
  saldoDisponible: number
}

export function PantallaTransferencias({
  fetchImpl,
  timeoutMs,
  limiteInactividadMs = 180_000,
  avisoAntesMs = 30_000,
  faseInicial = 'activa',
}: Props) {
  const tituloId = useId()
  const resumenErrores = useRef<HTMLDivElement>(null)
  const resumenEnvio = useRef<HTMLElement>(null)
  const resultadoRef = useRef<HTMLElement>(null)
  const claveRef = useRef<string | null>(null)
  const [fase, setFase] = useState<FaseSesion>(faseInicial)
  const [cuentaId, setCuentaId] = useState<(typeof CUENTAS)[number]>('AH-001')
  const [cuentas, setCuentas] = useState<Record<string, CuentaVista>>({})
  const [transferencias, setTransferencias] = useState<TransferenciaVista[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [tieneMas, setTieneMas] = useState(false)
  const [cargando, setCargando] = useState(false)
  const [errorCarga, setErrorCarga] = useState('')
  const [formulario, setFormulario] = useState<Formulario>(FORMULARIO_VACIO)
  const [errores, setErrores] = useState<Record<string, string>>({})
  const [paso, setPaso] = useState<'edicion' | 'resumen'>('edicion')
  const [solicitud, setSolicitud] = useState<SolicitudTransferencia | null>(null)
  const [enviando, setEnviando] = useState(false)
  const [resultado, setResultado] = useState<ResultadoExito | null>(null)
  const [errorGeneral, setErrorGeneral] = useState('')

  async function cargar(id: string, siguiente?: string | null, acumular = false) {
    setCargando(true)
    setErrorCarga('')
    try {
      const pagina = await obtenerHistorial(id, { fetchImpl, cursor: siguiente })
      setCuentas((actual) => ({ ...actual, [id]: pagina.cuenta }))
      setTransferencias((actual) => (acumular ? [...actual, ...pagina.transferencias] : pagina.transferencias))
      setCursor(pagina.paginacion.siguienteCursor)
      setTieneMas(pagina.paginacion.tieneMas)
    } catch (error) {
      if (error instanceof Error && error.message === 'SESION') {
        setFase('cerrada')
        return
      }
      setErrorCarga('No pudimos cargar el historial. Puedes intentar de nuevo sin perder el formulario.')
    } finally {
      setCargando(false)
    }
  }

  useEffect(() => {
    if (fase === 'cerrada') return
    let vigente = true
    void (async () => {
      const paginas = await Promise.all(
        CUENTAS.map(async (id) => {
          try {
            return await obtenerHistorial(id, { fetchImpl })
          } catch {
            return null
          }
        }),
      )
      if (!vigente) return
      const siguientes: Record<string, CuentaVista> = {}
      for (const pagina of paginas) {
        if (pagina) siguientes[pagina.cuenta.cuentaId] = pagina.cuenta
      }
      setCuentas(siguientes)
      const seleccionada = paginas.find((pagina) => pagina?.cuenta.cuentaId === 'AH-001')
      if (seleccionada) {
        setTransferencias(seleccionada.transferencias)
        setCursor(seleccionada.paginacion.siguienteCursor)
        setTieneMas(seleccionada.paginacion.tieneMas)
      } else {
        setErrorCarga('No pudimos cargar las cuentas.')
      }
    })()
    return () => {
      vigente = false
    }
  }, [fase, fetchImpl])

  useEffect(() => {
    if (fase === 'cerrada') return
    let faseActual = fase
    let aviso: ReturnType<typeof setTimeout>
    let cierre: ReturnType<typeof setTimeout>
    const programar = () => {
      clearTimeout(aviso)
      clearTimeout(cierre)
      const esperaAviso = Math.max(limiteInactividadMs - avisoAntesMs, 0)
      aviso = setTimeout(() => {
        faseActual = reducirSesion(faseActual, 'aviso')
        setFase(faseActual)
      }, esperaAviso)
      cierre = setTimeout(() => {
        faseActual = reducirSesion(faseActual, 'vencer')
        setFase(faseActual)
        setFormulario(FORMULARIO_VACIO)
        setSolicitud(null)
        setResultado(null)
        setErrores({})
        setErrorGeneral('')
        claveRef.current = null
      }, limiteInactividadMs)
    }
    const actividad = () => {
      faseActual = reducirSesion(faseActual, 'actividad')
      setFase(faseActual)
      programar()
    }
    programar()
    const eventos = ['pointerdown', 'keydown'] as const
    for (const evento of eventos) window.addEventListener(evento, actividad)
    return () => {
      clearTimeout(aviso)
      clearTimeout(cierre)
      for (const evento of eventos) window.removeEventListener(evento, actividad)
    }
  }, [fase === 'cerrada', limiteInactividadMs, avisoAntesMs])

  useEffect(() => {
    if (Object.keys(errores).length > 0) resumenErrores.current?.focus()
  }, [errores])

  useEffect(() => {
    if (paso === 'resumen') resumenEnvio.current?.focus()
  }, [paso])

  useEffect(() => {
    if (resultado || errorGeneral) resultadoRef.current?.focus()
  }, [resultado, errorGeneral])

  function actualizar(campo: keyof Formulario, valor: string) {
    setFormulario((actual) => ({ ...actual, [campo]: valor }))
    setErrores((actual) => {
      if (!actual[campo]) return actual
      const copia = { ...actual }
      delete copia[campo]
      return copia
    })
  }

  function revisar(evento: FormEvent) {
    evento.preventDefault()
    setResultado(null)
    setErrorGeneral('')
    if (!cuenta) {
      setErrores({ cuentaOrigenId: 'Espera a que cargue el saldo de la cuenta.' })
      return
    }
    const interpretado = interpretarMonto(formulario.monto)
    const validado = validarSolicitud({
      cuentaOrigenId: cuentaId,
      bancoDestino: formulario.bancoDestino,
      tipoCuentaDestino: formulario.tipoCuentaDestino,
      numeroCuentaDestino: formulario.numeroCuentaDestino.trim(),
      tipoDocumentoTitular: formulario.tipoDocumentoTitular,
      numeroDocumentoTitular: formulario.numeroDocumentoTitular,
      monto: interpretado.ok ? interpretado.monto : Number.NaN,
      concepto: formulario.concepto,
    })
    const siguientes: Record<string, string> = {}
    if (!interpretado.ok) siguientes.monto = interpretado.mensaje
    if (!validado.ok) {
      for (const error of validado.errores) {
        if (!siguientes[error.campo]) siguientes[error.campo] = error.mensaje
      }
    }
    if (!validado.ok || !interpretado.ok) {
      setErrores(siguientes)
      setPaso('edicion')
      return
    }
    setErrores({})
    setSolicitud(validado.valor)
    setPaso('resumen')
    claveRef.current = null
  }

  async function confirmar() {
    if (!solicitud || enviando) return
    const clave = claveRef.current ?? crypto.randomUUID()
    claveRef.current = clave
    const idsPrevios = new Set(transferencias.map((fila) => fila.id))
    setEnviando(true)
    setErrorGeneral('')
    try {
      const respuesta = await enviarTransferencia(solicitud, clave, { fetchImpl, timeoutMs })
      if (respuesta.status === 201) {
        claveRef.current = null
        setResultado({
          id: String(respuesta.cuerpo.id),
          monto: Number(respuesta.cuerpo.monto),
          gmf: Number(respuesta.cuerpo.gmf),
          debitoTotal: Number(respuesta.cuerpo.debitoTotal),
          saldoDisponible: Number(respuesta.cuerpo.saldoDisponible),
        })
        limpiarSensibles()
        setPaso('edicion')
        await cargar(cuentaId)
        return
      }
      if (respuesta.status === 422) {
        claveRef.current = null
        const campo = String(respuesta.cuerpo.campo ?? 'monto')
        const mensaje = String(respuesta.cuerpo.mensaje ?? 'No se pudo hacer la transferencia.')
        setErrores({ [campo]: mensaje })
        setPaso('edicion')
        await cargar(cuentaId)
        return
      }
      claveRef.current = null
      setErrorGeneral(mensajeHttp(respuesta.status, respuesta.cuerpo))
    } catch {
      const aparecio = await buscarConfirmada(idsPrevios, solicitud)
      if (aparecio) {
        claveRef.current = null
        setResultado({
          id: aparecio.id,
          monto: aparecio.monto,
          gmf: aparecio.gmf,
          debitoTotal: aparecio.monto + aparecio.gmf,
          saldoDisponible: cuentas[cuentaId]?.saldoDisponible ?? 0,
        })
        limpiarSensibles()
        setPaso('edicion')
        return
      }
      setErrorGeneral(
        'No recibimos respuesta. Revisa el historial antes de enviar otra. Si reintentas, se usa el mismo envío y no se debita dos veces.',
      )
    } finally {
      setEnviando(false)
    }
  }

  async function buscarConfirmada(idsPrevios: Set<string>, enviada: SolicitudTransferencia) {
    try {
      const pagina = await obtenerHistorial(cuentaId, { fetchImpl })
      setCuentas((actual) => ({ ...actual, [cuentaId]: pagina.cuenta }))
      setTransferencias(pagina.transferencias)
      setCursor(pagina.paginacion.siguienteCursor)
      setTieneMas(pagina.paginacion.tieneMas)
      return pagina.transferencias.find(
        (fila) =>
          !idsPrevios.has(fila.id) &&
          fila.estado === 'ACEPTADA' &&
          fila.monto === enviada.monto &&
          fila.bancoDestino === enviada.bancoDestino,
      )
    } catch {
      return undefined
    }
  }

  function limpiarSensibles() {
    setFormulario((actual) => ({
      ...actual,
      numeroCuentaDestino: '',
      numeroDocumentoTitular: '',
    }))
    setSolicitud(null)
  }

  function entrarDeNuevo() {
    setFase(reducirSesion('cerrada', 'entrar'))
    setFormulario(FORMULARIO_VACIO)
    setSolicitud(null)
    setResultado(null)
    setErrores({})
    setErrorGeneral('')
    setPaso('edicion')
    claveRef.current = null
  }

  const cuenta = cuentas[cuentaId]
  const decision =
    solicitud && cuenta
      ? decidirTransferencia(
          {
            saldoDisponible: cuenta.saldoDisponible,
            exentaGmf: cuenta.exentaGmf,
            acumuladoExentoMes: cuenta.exentaGmf
              ? TOPE_EXENTO_MENSUAL - cuenta.cupoExentoRestante
              : 0,
            mesAcumuladoExento: mesEnBogota(),
            acumuladoDiario: cuenta.usadoDiario,
            fechaAcumuladoDiario: fechaEnBogota(),
          },
          solicitud.monto,
        )
      : null

  if (fase === 'cerrada') {
    return (
      <>
        <a className="saltar" href="#contenido">
          Saltar al contenido
        </a>
        <main id="contenido" className="pagina">
          <h1>Sesión cerrada</h1>
          <p>
            Pasaron 3 minutos sin actividad. Por seguridad no conservamos los datos de la transferencia en este
            dispositivo.
          </p>
          <button type="button" onClick={entrarDeNuevo}>
            Volver a entrar
          </button>
        </main>
      </>
    )
  }

  return (
    <>
      <a className="saltar" href="#contenido">
        Saltar al formulario
      </a>
      <header className="barra">
        <p className="marca">Banco Cafetero Digital</p>
        <p>Cliente C-1001</p>
      </header>
      <main id="contenido" className="pagina">
        <h1 id={tituloId}>Transferir a otro banco</h1>
        <p className="ayuda">
          Elige tu cuenta, escribe los datos y revisa el resumen antes de confirmar. Si algo sale mal, el formulario
          conserva lo que escribiste. Los campos con asterisco son obligatorios.
        </p>
        {fase === 'aviso' ? (
          <p role="status" className="aviso">
            Tu sesión se cerrará pronto. Mueve el mouse o el teclado para continuar. Al cerrarse se borra lo que
            hayas escrito.
          </p>
        ) : null}

        <fieldset>
          <legend>Cuenta de origen</legend>
          {CUENTAS.map((id) => {
            const datos = cuentas[id]
            const terminacion = datos?.numeroEnmascarado.slice(-4) ?? id
            const tipo = datos ? NOMBRE_TIPO[datos.tipo] : 'Cuenta'
            return (
              <label key={id} className="opcion">
                <input
                  type="radio"
                  name="cuentaOrigenId"
                  value={id}
                  checked={cuentaId === id}
                  onChange={() => {
                    setCuentaId(id)
                    setPaso('edicion')
                    setSolicitud(null)
                    void cargar(id)
                  }}
                />
                <span>
                  {tipo}, terminada en {terminacion}
                  {datos ? `. Saldo disponible ${formatoPesos(datos.saldoDisponible)}` : '. Cargando saldo.'}
                </span>
              </label>
            )
          })}
        </fieldset>
        {cuenta ? (
          <p>
            {cuenta.exentaGmf
              ? `Hoy puedes transferir hasta ${formatoPesos(cuenta.limiteDiarioRestante)} más. Esta cuenta no paga gravamen sobre los próximos ${formatoPesos(cuenta.cupoExentoRestante)} del mes.`
              : `Hoy puedes transferir hasta ${formatoPesos(cuenta.limiteDiarioRestante)} más. Esta cuenta paga gravamen del 4 por mil.`}
          </p>
        ) : null}

        <form onSubmit={revisar} autoComplete="off" aria-busy={enviando}>
          {Object.keys(errores).length > 0 ? (
            <div ref={resumenErrores} tabIndex={-1} className="errores" role="alert">
              <p>Revisa estos datos:</p>
              <ul>
                {Object.entries(errores).map(([campo, mensaje]) => (
                  <li key={campo}>
                    <a href={`#${campo}`}>{mensaje}</a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="campo">
            <label htmlFor="bancoDestino">Banco destino *</label>
            <select
              id="bancoDestino"
              value={formulario.bancoDestino}
              aria-invalid={Boolean(errores.bancoDestino)}
              aria-describedby={errores.bancoDestino ? 'error-bancoDestino' : undefined}
              onChange={(evento) => actualizar('bancoDestino', evento.target.value)}
            >
              <option value="">Elige un banco</option>
              {BANCOS_DESTINO.map((banco) => (
                <option key={banco.codigo} value={banco.codigo}>
                  {banco.nombre}
                </option>
              ))}
            </select>
            {errores.bancoDestino ? <p id="error-bancoDestino">{errores.bancoDestino}</p> : null}
          </div>

          <fieldset id="tipoCuentaDestino">
            <legend>Tipo de cuenta destino *</legend>
            {(['AHORROS', 'CORRIENTE'] as const).map((tipo) => (
              <label key={tipo} className="opcion">
                <input
                  type="radio"
                  name="tipoCuentaDestino"
                  value={tipo}
                  checked={formulario.tipoCuentaDestino === tipo}
                  onChange={() => actualizar('tipoCuentaDestino', tipo)}
                />
                <span>{tipo === 'AHORROS' ? 'Ahorros' : 'Corriente'}</span>
              </label>
            ))}
            {errores.tipoCuentaDestino ? <p id="error-tipoCuentaDestino">{errores.tipoCuentaDestino}</p> : null}
          </fieldset>

          <div className="campo">
            <label htmlFor="numeroCuentaDestino">Número de la cuenta destino *</label>
            <input
              id="numeroCuentaDestino"
              inputMode="numeric"
              autoComplete="off"
              value={formulario.numeroCuentaDestino}
              aria-invalid={Boolean(errores.numeroCuentaDestino)}
              aria-describedby="ayuda-cuenta"
              onChange={(evento) => actualizar('numeroCuentaDestino', evento.target.value)}
            />
            <p id="ayuda-cuenta">Entre 10 y 16 dígitos, sin espacios.</p>
            {errores.numeroCuentaDestino ? <p>{errores.numeroCuentaDestino}</p> : null}
          </div>

          <div className="campo">
            <label htmlFor="tipoDocumentoTitular">Tipo de documento del titular *</label>
            <select
              id="tipoDocumentoTitular"
              value={formulario.tipoDocumentoTitular}
              onChange={(evento) => actualizar('tipoDocumentoTitular', evento.target.value)}
            >
              {DOCUMENTOS.map((documento) => (
                <option key={documento.codigo} value={documento.codigo}>
                  {documento.nombre}
                </option>
              ))}
            </select>
          </div>

          <div className="campo">
            <label htmlFor="numeroDocumentoTitular">Número de documento del titular *</label>
            <input
              id="numeroDocumentoTitular"
              autoComplete="off"
              inputMode={formulario.tipoDocumentoTitular === 'PA' ? 'text' : 'numeric'}
              value={formulario.numeroDocumentoTitular}
              aria-invalid={Boolean(errores.numeroDocumentoTitular)}
              aria-describedby={errores.numeroDocumentoTitular ? 'error-numeroDocumentoTitular' : undefined}
              onChange={(evento) => actualizar('numeroDocumentoTitular', evento.target.value)}
            />
            {errores.numeroDocumentoTitular ? (
              <p id="error-numeroDocumentoTitular">{errores.numeroDocumentoTitular}</p>
            ) : null}
          </div>

          <div className="campo">
            <label htmlFor="monto">Monto *</label>
            <input
              id="monto"
              inputMode="numeric"
              value={formulario.monto}
              aria-invalid={Boolean(errores.monto)}
              aria-describedby="ayuda-monto"
              onChange={(evento) => actualizar('monto', evento.target.value)}
            />
            <p id="ayuda-monto">Entre 10.000 y 10.000.000 pesos, sin centavos. Ejemplo: 150000 o 150.000.</p>
            {errores.monto ? <p>{errores.monto}</p> : null}
          </div>

          <div className="campo">
            <label htmlFor="concepto">Concepto (opcional)</label>
            <input
              id="concepto"
              maxLength={30}
              value={formulario.concepto}
              aria-invalid={Boolean(errores.concepto)}
              aria-describedby="ayuda-concepto"
              onChange={(evento) => actualizar('concepto', evento.target.value)}
            />
            <p id="ayuda-concepto">Hasta 30 caracteres.</p>
            {errores.concepto ? <p>{errores.concepto}</p> : null}
          </div>

          <button type="submit">Revisar transferencia</button>
        </form>

        {paso === 'resumen' && solicitud && decision ? (
          <section ref={resumenEnvio} tabIndex={-1} aria-labelledby="titulo-resumen" className="resumen">
            <h2 id="titulo-resumen">Resumen antes de enviar</h2>
            {!decision.aceptada ? <p role="alert">{decision.mensaje}</p> : null}
            <dl>
              <div>
                <dt>Desde</dt>
                <dd>
                  {NOMBRE_TIPO[cuenta?.tipo ?? 'AHORROS']}, terminada en {cuenta?.numeroEnmascarado.slice(-4)}
                </dd>
              </div>
              <div>
                <dt>Hacia</dt>
                <dd>
                  {NOMBRE_BANCO[solicitud.bancoDestino]}, {NOMBRE_TIPO[solicitud.tipoCuentaDestino].toLowerCase()}{' '}
                  {solicitud.numeroCuentaDestino}
                </dd>
              </div>
              <div>
                <dt>Titular</dt>
                <dd>
                  {solicitud.tipoDocumentoTitular} {solicitud.numeroDocumentoTitular}
                </dd>
              </div>
              <div>
                <dt>Monto</dt>
                <dd>{formatoPesos(solicitud.monto)}</dd>
              </div>
              <div>
                <dt>Gravamen</dt>
                <dd>{formatoPesos(decision.aceptada ? decision.gmf : 0)}</dd>
              </div>
              <div>
                <dt>Total que sale de tu cuenta</dt>
                <dd>{formatoPesos(decision.aceptada ? decision.debitoTotal : solicitud.monto)}</dd>
              </div>
            </dl>
            <p>El banco confirma el gravamen y el saldo al enviar. Esta vista es una estimación.</p>
            <div className="acciones">
              <button type="button" onClick={() => setPaso('edicion')}>
                Volver a corregir
              </button>
              <button type="button" onClick={() => void confirmar()} disabled={enviando || !decision.aceptada}>
                {enviando ? 'Enviando…' : 'Confirmar transferencia'}
              </button>
            </div>
          </section>
        ) : null}

        {enviando ? (
          <p role="status">Estamos enviando la transferencia. Espera un momento, no la envíes otra vez.</p>
        ) : null}

        {resultado ? (
          <section ref={resultadoRef} tabIndex={-1} role="status" className="resultado">
            <h2>Transferencia aceptada</h2>
            <p>
              Número {resultado.id}. Sale de tu cuenta {formatoPesos(resultado.debitoTotal)}, incluido un gravamen de{' '}
              {formatoPesos(resultado.gmf)}. Saldo disponible {formatoPesos(resultado.saldoDisponible)}.
            </p>
          </section>
        ) : null}
        {errorGeneral ? (
          <section ref={resultadoRef} tabIndex={-1} role="alert" className="resultado">
            <h2>No se completó el envío</h2>
            <p>{errorGeneral}</p>
            <button type="button" onClick={() => void confirmar()} disabled={enviando || !solicitud}>
              Reintentar el mismo envío
            </button>
          </section>
        ) : null}

        <section aria-labelledby="titulo-historial">
          <h2 id="titulo-historial">Historial de la cuenta seleccionada</h2>
          <p>De la más reciente a la más antigua. La cuenta destino y el documento se muestran incompletos.</p>
          {errorCarga ? (
            <p role="alert">
              {errorCarga}{' '}
              <button type="button" onClick={() => void cargar(cuentaId)}>
                Reintentar carga
              </button>
            </p>
          ) : null}
          <table>
            <caption>
              Transferencias de la {NOMBRE_TIPO[cuenta?.tipo ?? 'AHORROS'].toLowerCase()} terminada en{' '}
              {cuenta?.numeroEnmascarado.slice(-4) ?? '----'}
            </caption>
            <thead>
              <tr>
                <th scope="col">Número</th>
                <th scope="col">Fecha</th>
                <th scope="col">Destino</th>
                <th scope="col">Monto</th>
                <th scope="col">Gravamen</th>
                <th scope="col">Estado</th>
              </tr>
            </thead>
            <tbody>
              {transferencias.length === 0 ? (
                <tr>
                  <td colSpan={6}>Esta cuenta no tiene transferencias para mostrar.</td>
                </tr>
              ) : (
                transferencias.map((fila) => (
                  <tr key={fila.id}>
                    <td>{fila.id}</td>
                    <td>{fila.fechaHora.replace('T', ' ').slice(0, 19)}</td>
                    <td>
                      {NOMBRE_BANCO[fila.bancoDestino] ?? fila.bancoDestino}, {fila.cuentaDestino}
                      {fila.concepto ? `. ${fila.concepto}` : ''}
                    </td>
                    <td>{formatoPesos(fila.monto)}</td>
                    <td>{formatoPesos(fila.gmf)}</td>
                    <td>
                      {fila.estado === 'ACEPTADA' ? 'Aceptada' : 'Rechazada'}
                      {fila.codigoRechazo === 'LIMITE_DIARIO_EXCEDIDO' ? `. ${MENSAJE_LIMITE}` : ''}
                      {fila.codigoRechazo === 'SALDO_INSUFICIENTE' ? `. ${MENSAJE_SALDO}` : ''}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          {tieneMas ? (
            <button type="button" onClick={() => void cargar(cuentaId, cursor, true)} disabled={cargando}>
              Cargar transferencias más antiguas
            </button>
          ) : null}
        </section>
      </main>
    </>
  )
}

function mensajeHttp(status: number, cuerpo: Record<string, unknown>): string {
  if (status === 401) return 'La sesión ya no es válida. Vuelve a entrar.'
  if (status === 403) return 'No puedes transferir desde esa cuenta.'
  if (status === 409) {
    return String(
      cuerpo.mensaje ?? 'Ese envío ya se usó con otros datos. Revisa el historial antes de intentar de nuevo.',
    )
  }
  return 'No pudimos completar la transferencia. Revisa el historial antes de intentar otra vez.'
}
