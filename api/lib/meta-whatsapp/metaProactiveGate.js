// O envio proativo não tem autorização verificável neste banco.
// marketing_opt_in não é aceite de WhatsApp. Não há contorno.

export const META_PROACTIVE_NOT_AUTHORIZED = 'meta_proactive_not_authorized'

export const META_PROACTIVE_MESSAGE =
  'O envio proativo pela API Oficial está bloqueado. Não há autorização verificável de WhatsApp para este telefone.'

export function assertProactiveMetaAuthorized() {
  const error = new Error(META_PROACTIVE_MESSAGE)
  error.code = META_PROACTIVE_NOT_AUTHORIZED
  throw error
}
