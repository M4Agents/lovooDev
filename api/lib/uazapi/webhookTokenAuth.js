import { createHash, timingSafeEqual } from 'node:crypto'

// Desligado por padrão. A Uazapi envia o token da instância no payload.
// UAZAPI_WEBHOOK_AUTH_PILOT lista provider_instance_id separados por vírgula.
// Lista vazia não autentica e não altera o recebimento atual.

function digest(value) {
  return createHash('sha256').update(value, 'utf8').digest()
}

export function tokensMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false
  if (provided.length === 0 || expected.length === 0) return false
  return timingSafeEqual(digest(provided), digest(expected))
}

export function isPilotInstance(instanceName, env = process.env) {
  if (typeof instanceName !== 'string' || instanceName.trim() === '') return false
  const raw = env?.UAZAPI_WEBHOOK_AUTH_PILOT
  if (typeof raw !== 'string' || raw.trim() === '') return false
  return raw.split(',').map((item) => item.trim()).filter(Boolean).includes(instanceName.trim())
}

const INSTANCE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function webhookObserveEnabled(env = process.env) {
  return env?.UAZAPI_WEBHOOK_AUTH_OBSERVE === '1'
}

function messageDirection(message) {
  if (!message || typeof message !== 'object') return 'unknown'
  return message.fromMe ? 'outbound' : 'inbound'
}

export async function observeWebhookToken({
  payload,
  findInstance,
  readToken,
  env = process.env,
} = {}) {
  if (!webhookObserveEnabled(env) || payload?.EventType !== 'messages') {
    return { observed: false }
  }
  try {
    const found = typeof findInstance === 'function'
      ? await findInstance(payload.instanceName)
      : null
    const direction = messageDirection(payload?.message)
    const instanceId = typeof found?.id === 'string' && INSTANCE_UUID.test(found.id)
      ? found.id
      : undefined
    if (!found) {
      return { observed: true, tokenCompatibility: 'unknown_instance', direction }
    }
    const base = { observed: true, direction, ...(instanceId ? { instanceId } : {}) }
    if (typeof payload?.token !== 'string' || payload.token.length === 0) {
      return { ...base, tokenCompatibility: 'absent' }
    }
    const providerToken = typeof readToken === 'function' ? await readToken(found) : ''
    return {
      ...base,
      tokenCompatibility: tokensMatch(payload.token, providerToken) ? 'match' : 'mismatch',
    }
  } catch {
    return { observed: false }
  }
}

export function observationLogFields(observation) {
  if (!observation?.observed) return null
  const fields = {
    stage: 'request',
    result: observation.tokenCompatibility === 'match' ? 'success' : 'filtered',
    direction: observation.direction,
    tokenCompatibility: observation.tokenCompatibility,
  }
  if (observation.instanceId) fields.instanceId = observation.instanceId
  return fields
}

export async function gatePilotWebhook({
  payload,
  routeCompanyId,
  findInstance,
  readToken,
  env = process.env,
} = {}) {
  if (payload?.EventType !== 'messages') return { proceed: true }
  if (!isPilotInstance(payload?.instanceName, env)) return { proceed: true }
  const found = typeof findInstance === 'function'
    ? await findInstance(payload.instanceName)
    : null
  const providerToken = found && typeof readToken === 'function'
    ? await readToken(found)
    : ''
  const decision = authorizeInstanceWebhook({
    payload,
    instance: found ? { company_id: found.company_id, provider_token: providerToken } : {},
    routeCompanyId,
  })
  if (!decision.ok) return { proceed: false, status: 401, error: 'unauthorized' }
  return { proceed: true }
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
