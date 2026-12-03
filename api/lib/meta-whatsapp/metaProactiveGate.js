// Opt-out vigente da API Oficial. Ausência de registro não bloqueia.
// marketing_opt_in não é aceite de WhatsApp.

export const META_PROACTIVE_NOT_AUTHORIZED = 'meta_proactive_not_authorized'

export const META_PROACTIVE_MESSAGE =
  'O envio proativo pela API Oficial está bloqueado. Este telefone tem um opt-out vigente na empresa.'

export function assertProactiveMetaAuthorized() {
  const error = new Error(META_PROACTIVE_MESSAGE)
  error.code = META_PROACTIVE_NOT_AUTHORIZED
  throw error
}
