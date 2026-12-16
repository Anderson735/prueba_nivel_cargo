export type FaseSesion = 'activa' | 'aviso' | 'cerrada'

/** Tres minutos sin interacción. El aviso llega 30 segundos antes. Entrar de nuevo no recupera el formulario. */
export function reducirSesion(fase: FaseSesion, evento: 'actividad' | 'aviso' | 'vencer' | 'entrar'): FaseSesion {
  if (evento === 'entrar') return 'activa'
  if (fase === 'cerrada') return 'cerrada'
  if (evento === 'vencer') return 'cerrada'
  if (evento === 'aviso') return 'aviso'
  return 'activa'
}
