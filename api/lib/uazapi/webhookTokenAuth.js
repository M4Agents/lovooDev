import { createHash, timingSafeEqual } from 'node:crypto'

// Preparado e desligado. A Uazapi documentada não envia header próprio.
// O token da instância já viaja no payload dos eventos de mensagem.
// Os handlers atuais não importam este módulo.

function digest(value) {
  return createHash('sha256').update(value, 'utf8').digest()
}

export function tokensMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false
  if (provided.length === 0 || expected.length === 0) return false
  return timingSafeEqual(digest(provided), digest(expected))
}

export function authorizeInstanceWebhook({ payload, instance, routeCompanyId } = {}) {
  const companyId = instance?.company_id
  if (typeof companyId !== 'string' || companyId.length === 0) {
    return { ok: false, status: 401, error: 'unauthorized' }
  }
  if (routeCompanyId != null && routeCompanyId !== companyId) {
    return { ok: false, status: 401, error: 'unauthorized' }
  }
  // Eventos que não são mensagem já terminam em HTTP 200 sem persistir.
  // Recusá-los faria a Uazapi repetir e poderia derrubar o webhook.
  if (payload?.EventType !== 'messages') {
    return { ok: true, ignored: true }
  }
  if (!tokensMatch(payload?.token, instance?.provider_token)) {
    return { ok: false, status: 401, error: 'unauthorized' }
  }
  return { ok: true }
}
