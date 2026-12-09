import { CHAT_CONVERSATION_ROLES } from '../media/chatUpload/constants.js'
import { authorizeChatUpload } from '../media/chatUpload/authorization.js'
import { validateCompanyCaller } from '../auth/validateCompanyCaller.js'
import { getSupabaseAdmin } from '../automation/supabaseAdmin.js'
import { isRestrictionError, recordRestriction } from '../uazapi/restrictions.js'
import { isPlaceholderName } from '../webhook/contactNameResolver.js'
import { refreshPlaceholderLeadNameAfterSend } from '../webhook/leadNameRefresh.js'
import { logWebhook, runWithWebhookContext } from '../webhook/safeLog.js'
import { UAZAPI_BASE, buildUazapiRequest, formatPhoneForUazapi, providerMessageId } from './sendPayload.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SENDABLE_STATUS = new Set(['draft', 'sending'])
const UAZAPI_TIMEOUT_MS = 30000

const AUTH_CODES = {
  400: 'invalid_request',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  503: 'admin_unavailable',
}

function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value)
}

function fail(status, error) {
  return { status, body: { success: false, error } }
}

async function readMaybeSingle(buildQuery) {
  try {
    const result = await buildQuery().maybeSingle()
    if (!result || typeof result !== 'object' || result.error) return { ok: false }
    return { ok: true, data: result.data ?? null }
  } catch {
    return { ok: false }
  }
}

async function claimSend(svc, message) {
  const { data, error } = await svc
    .from('chat_messages')
    .update({ status: 'sending', updated_at: new Date().toISOString() })
    .eq('id', message.id)
    .eq('company_id', message.company_id)
    .eq('direction', 'outbound')
    .eq('updated_at', message.updated_at)
    .in('status', ['draft', 'sending'])
    .is('uazapi_message_id', null)
    .select('id')
  return !error && Array.isArray(data) && data.length === 1 && data[0]?.id === message.id
}

async function markStatus(svc, messageId, companyId, status, uazapiMessageId) {
  const patch = {
    status,
    updated_at: new Date().toISOString(),
  }
  if (uazapiMessageId) patch.uazapi_message_id = uazapiMessageId
  const { error } = await svc
    .from('chat_messages')
    .update(patch)
    .eq('id', messageId)
    .eq('company_id', companyId)
  return !error
}

function logSend(level, fields) {
  logWebhook(level, {
    eventType: 'messages',
    direction: 'outbound',
    stage: 'handler',
    ...fields,
  })
}

async function loadSendableMessage(svc, messageId, companyId) {
  const message = await readMaybeSingle(() => svc
    .from('chat_messages')
    .select('id, company_id, conversation_id, instance_id, message_type, content, media_url, status, direction, reply_to_message_id, updated_at, uazapi_message_id')
    .eq('id', messageId)
    .eq('company_id', companyId))
  if (!message.ok) return fail(503, 'admin_unavailable')
  const row = message.data
  if (
    !row
    || row.id !== messageId
    || row.company_id !== companyId
    || row.direction !== 'outbound'
    || !SENDABLE_STATUS.has(row.status)
    || row.uazapi_message_id != null
    || typeof row.updated_at !== 'string'
    || !isUuid(row.conversation_id)
  ) {
    return fail(404, 'not_found')
  }
  return { ok: true, message: row }
}

export async function executeWhatsAppSend(req, deps = {}) {
  const body = req?.body ?? {}
  const messageId = body.message_id
  const companyId = body.company_id
  if (!isUuid(messageId) || !isUuid(companyId)) return fail(400, 'invalid_request')

  let svc
  try {
    svc = deps.svc ?? getSupabaseAdmin()
  } catch {
    return fail(503, 'admin_unavailable')
  }

  const validate = deps.validateCompanyCaller ?? validateCompanyCaller
  const authorize = deps.authorize ?? authorizeChatUpload
  const fetchImpl = deps.fetchImpl ?? fetch

  const caller = await validate(req, svc, companyId, { roles: [...CHAT_CONVERSATION_ROLES] })
  if (!caller.ok) {
    const status = caller.status
    logSend(status >= 500 ? 'error' : 'warn', {
      result: 'error',
      httpStatus: status,
      ...(status === 400 ? { errorCategory: 'invalid_request' } : {}),
      ...(status === 503 ? { errorCategory: 'admin_client_unavailable' } : {}),
    })
    return fail(status, AUTH_CODES[status] ?? 'forbidden')
  }
  if (caller.companyId !== companyId || !CHAT_CONVERSATION_ROLES.includes(caller.role)) {
    return fail(403, 'forbidden')
  }

  const loaded = await loadSendableMessage(svc, messageId, companyId)
  if (!loaded.ok) return loaded
  const message = loaded.message

  const conversationAuth = await authorize(req, svc, {
    purpose: 'chat_manual',
    companyId,
    conversationId: message.conversation_id,
  })
  if (!conversationAuth.ok) {
    return fail(conversationAuth.status, AUTH_CODES[conversationAuth.status] ?? 'forbidden')
  }

  const conversation = await readMaybeSingle(() => svc
    .from('chat_conversations')
    .select('id, company_id, contact_phone, contact_name, instance_id, last_instance_id')
    .eq('id', message.conversation_id)
    .eq('company_id', companyId))
  if (!conversation.ok) return fail(503, 'admin_unavailable')
  const linkedId = conversation.data?.instance_id ?? conversation.data?.last_instance_id
  if (
    !conversation.data
    || conversation.data.company_id !== companyId
    || !isUuid(message.instance_id)
    || message.instance_id !== linkedId
  ) {
    return fail(404, 'not_found')
  }

  const instance = await readMaybeSingle(() => svc
    .from('whatsapp_life_instances')
    .select('id, company_id, status, deleted_at')
    .eq('id', message.instance_id)
    .eq('company_id', companyId))
  if (!instance.ok) return fail(503, 'admin_unavailable')
  if (
    !instance.data
    || instance.data.id !== message.instance_id
    || instance.data.company_id !== companyId
    || instance.data.deleted_at != null
    || instance.data.status !== 'connected'
  ) {
    await markStatus(svc, messageId, companyId, 'failed')
    logSend('error', { result: 'error', errorCategory: 'instance_not_found', httpStatus: 422 })
    return fail(422, 'instance_unavailable')
  }

  const claimed = await claimSend(svc, message)
  if (!claimed) return fail(404, 'not_found')

  const credential = await readMaybeSingle(() => svc
    .from('whatsapp_life_instances')
    .select('provider_token')
    .eq('id', message.instance_id)
    .eq('company_id', companyId)
    .is('deleted_at', null))
  if (!credential.ok) return fail(503, 'admin_unavailable')
  if (typeof credential.data?.provider_token !== 'string' || credential.data.provider_token.length === 0) {
    await markStatus(svc, messageId, companyId, 'failed')
    return fail(422, 'instance_unavailable')
  }

  let replyId = null
  if (isUuid(message.reply_to_message_id)) {
    const reply = await readMaybeSingle(() => svc
      .from('chat_messages')
      .select('uazapi_message_id')
      .eq('id', message.reply_to_message_id)
      .eq('company_id', companyId))
    if (!reply.ok) return fail(503, 'admin_unavailable')
    replyId = typeof reply.data?.uazapi_message_id === 'string' ? reply.data.uazapi_message_id : null
  }

  const phone = formatPhoneForUazapi(conversation.data.contact_phone)
  const { endpoint, payload } = buildUazapiRequest(message, phone, replyId)

  let providerResponse
  let providerBody = null
  try {
    providerResponse = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        token: credential.data.provider_token,
      },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(UAZAPI_TIMEOUT_MS),
    })
    if (providerResponse.status >= 300 && providerResponse.status < 400) {
      throw new Error('redirect')
    }
    providerBody = await providerResponse.json()
  } catch {
    await markStatus(svc, messageId, companyId, 'failed')
    logSend('error', { result: 'error', errorCategory: 'provider_request_failed', httpStatus: 502, hasMedia: message.message_type !== 'text' })
    return fail(502, 'provider_request_failed')
  }

  if (!providerResponse.ok || !providerBody || typeof providerBody !== 'object') {
    await markStatus(svc, messageId, companyId, 'failed')
    try {
      if (isRestrictionError(providerBody)) {
        await recordRestriction(svc, {
          companyId,
          instanceId: message.instance_id,
          errorPayload: { error_key: providerBody?.error_key },
        })
      }
    } catch {
      logSend('error', { result: 'error', errorCategory: 'unexpected_error', httpStatus: 502 })
    }
    logSend('error', { result: 'error', errorCategory: 'provider_request_failed', httpStatus: 502, hasMedia: message.message_type !== 'text' })
    return fail(502, 'provider_request_failed')
  }

  const uazapiMessageId = providerMessageId(providerBody)
  const saved = await markStatus(svc, messageId, companyId, 'sent', uazapiMessageId)
  if (!saved) {
    logSend('error', { result: 'error', errorCategory: 'rpc_failure', httpStatus: 500 })
    return fail(500, 'unexpected_error')
  }

  if (isPlaceholderName(conversation.data.contact_name)) {
    try {
      await refreshPlaceholderLeadNameAfterSend({
        companyId,
        phone,
        token: credential.data.provider_token,
        baseUrl: UAZAPI_BASE,
        seenContactName: conversation.data.contact_name,
        messageId,
      })
    } catch {
      logSend('warn', { stage: 'lead', result: 'error', errorCategory: 'unexpected_error' })
    }
  }

  logSend('info', {
    result: 'success',
    httpStatus: 200,
    messageCategory: message.message_type === 'text' ? 'text' : 'media',
    hasMedia: message.message_type !== 'text',
  })
  return {
    status: 200,
    body: {
      success: true,
      message_id: messageId,
      uazapi_message_id: uazapiMessageId,
    },
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')

  if (req.method === 'OPTIONS') {
    res.status(200).end()
    return
  }
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'method_not_allowed' })
    return
  }

  const outcome = await runWithWebhookContext(() => executeWhatsAppSend(req))
  res.status(outcome.status).json(outcome.body)
}
