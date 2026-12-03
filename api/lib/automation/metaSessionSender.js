// Envio de sessão da API Oficial a partir do nó de mensagem.
// Reusa a janela, o Graph e a persistência já homologados no chat.
// Não envia pela Uazapi e não repete um envio já tentado.

import { decryptMetaToken } from '../meta-whatsapp/tokenCrypto.js'
import {
  sendTextMessage,
  sendAudioMessage,
  sendSessionMediaMessage,
  uploadMedia,
} from '../meta-whatsapp/graphClient.js'
import * as customerServiceWindow from '../meta-whatsapp/customerServiceWindow.js'
import { updateConversationPreview } from '../meta-whatsapp/updateConversationPreview.js'
import { reconcilePersistedOutboundStatus } from '../meta-whatsapp/outboundStatusTracking.js'
import { assertResolvedText, loadMetaInterpolation, resolveMetaText } from './metaInterpolation.js'
import { assertMetaProactiveConsent } from '../meta-whatsapp/leadWhatsAppConsent.js'
import { ensureMetaOutboundConversation, normalizeLeadPhone } from '../meta-whatsapp/ensureMetaOutboundConversation.js'

const AUDIO_MAX = 4 * 1024 * 1024
const LIMITS = { image: 5 * 1024 * 1024, video: 16 * 1024 * 1024, document: 30 * 1024 * 1024, audio: AUDIO_MAX }
const MEDIA_TYPES = new Set(['image', 'video', 'document'])

function fail(code) {
  const error = new Error(code)
  error.code = code
  return error
}

function uncertainCode(code) {
  return typeof code === 'string' && (
    code.includes('timeout') || code.includes('network') || code.includes('invalid_response')
  )
}

function publicHttps(value) {
  let parsed
  try { parsed = new URL(value) } catch { return null }
  if (parsed.protocol !== 'https:') return null
  const host = parsed.hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.local') || host === '169.254.169.254') return null
  return parsed.toString()
}

async function claimAttempt(supabase, context, nodeId) {
  const prior = context.variables?.meta_sends?.[nodeId]
  if (prior?.state === 'sent') return { duplicate: true, prior }
  if (prior) throw fail('meta_send_already_attempted')

  const metaSends = { ...(context.variables?.meta_sends || {}), [nodeId]: { state: 'attempted' } }
  const variables = { ...(context.variables || {}), meta_sends: metaSends }
  const { error } = await supabase
    .from('automation_executions')
    .update({ variables })
    .eq('id', context.executionId)
    .eq('company_id', context.companyId)
  if (error) throw fail('meta_send_claim_failed')
  context.variables = variables
  return { duplicate: false }
}

async function markSent(supabase, context, nodeId, wamid) {
  const metaSends = {
    ...(context.variables?.meta_sends || {}),
    [nodeId]: { state: 'sent', wamid },
  }
  const variables = { ...(context.variables || {}), meta_sends: metaSends }
  await supabase
    .from('automation_executions')
    .update({ variables })
    .eq('id', context.executionId)
    .eq('company_id', context.companyId)
  context.variables = variables
}

async function assertWindow(supabase, companyId, instanceId, conversationId) {
  const loaded = await customerServiceWindow.loadLastInboundTimestamp(supabase, {
    companyId,
    instanceId,
    conversationId,
  })
  if (!loaded?.ok) throw fail('customer_service_window_unproven')
  const window = customerServiceWindow.resolveCustomerServiceWindow({
    lastInboundAt: loaded.lastInboundAt,
  })
  if (window.state !== 'open') {
    throw fail(window.state === 'closed'
      ? 'customer_service_window_closed'
      : 'customer_service_window_unproven')
  }
}

async function loadBytes(url, maxBytes) {
  const safe = publicHttps(url)
  if (!safe) throw fail('media_url_invalid')
  const response = await fetch(safe)
  if (!response.ok) throw fail('media_fetch_failed')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length === 0 || bytes.length > maxBytes) throw fail('media_size_invalid')
  return bytes
}

function digits(waId) {
  const to = String(waId || '').replace(/^\+/, '')
  return /^[0-9]+$/.test(to) ? to : null
}

async function conversationOnInstance(supabase, companyId, instanceId, scope) {
  let query = supabase
    .from('meta_conversations')
    .select('id, wa_id, instance_id, company_id, lead_id')
    .eq('company_id', companyId)
    .eq('instance_id', instanceId)
  if (scope.conversationId) {
    query = query.eq('id', scope.conversationId)
  } else {
    query = query.eq('lead_id', Number(scope.leadId)).order('updated_at', { ascending: false }).limit(1)
  }
  const { data } = await query.maybeSingle()
  return data ?? null
}

async function leadInCompany(supabase, companyId, leadId) {
  const { data } = await supabase
    .from('leads')
    .select('id, phone, phone_normalized')
    .eq('id', Number(leadId))
    .eq('company_id', companyId)
    .maybeSingle()
  return data?.id ? data : null
}

async function resolveScopedLead(supabase, context) {
  const direct = context.leadId || context.triggerData?.lead_id || context.triggerData?.leadId || null
  if (direct) {
    const lead = await leadInCompany(supabase, context.companyId, direct)
    if (!lead) throw fail('recipient_unavailable')
    return lead
  }
  if (!context.opportunityId) return null
  const { data: opportunity } = await supabase
    .from('opportunities')
    .select('lead_id')
    .eq('id', context.opportunityId)
    .eq('company_id', context.companyId)
    .maybeSingle()
  if (!opportunity?.lead_id) return null
  return leadInCompany(supabase, context.companyId, opportunity.lead_id)
}

async function resolveMedia(supabase, companyId, config, kind) {
  if (config.libraryFileId) {
    const { data } = await supabase
      .from('company_media_library')
      .select('id, mime_type, file_type, original_filename, preview_url')
      .eq('id', config.libraryFileId)
      .eq('company_id', companyId)
      .maybeSingle()
    if (!data?.preview_url) throw fail('media_not_found')
    return {
      url: data.preview_url,
      mime: data.mime_type,
      filename: data.original_filename || 'arquivo',
      assetId: data.id,
      kind: MEDIA_TYPES.has(data.file_type) ? data.file_type : kind,
    }
  }
  const url = config.fileUrl || config.audioUrl || config.url
  return { url, mime: config.mimeType || null, filename: config.filename || 'arquivo', assetId: null, kind }
}

export async function sendMetaSessionNode(node, context, supabase) {
  const config = node.data?.config || {}
  if (config.provider !== 'meta') throw fail('meta_provider_required')

  const prior = context.variables?.meta_sends?.[node.id]
  if (prior?.state === 'sent') return { sent: true, duplicate: true, messageId: prior.wamid }
  if (prior) throw fail('meta_send_already_attempted')

  const instanceId = config.instanceId || context.instanceId
  if (!instanceId) throw fail('meta_connection_required')

  const { data: instance } = await supabase
    .from('meta_whatsapp_instances')
    .select('id, company_id, phone_number_id, waba_id, status')
    .eq('id', instanceId)
    .eq('company_id', context.companyId)
    .is('deleted_at', null)
    .maybeSingle()
  if (!instance || instance.status !== 'connected') throw fail('instance_not_connected')

  let conversation = null
  if (context.conversationId) {
    conversation = await conversationOnInstance(supabase, context.companyId, instance.id, {
      conversationId: context.conversationId,
    })
  }
  if (!conversation) {
    const lead = await resolveScopedLead(supabase, context)
    if (!lead) throw fail('recipient_unavailable')
    context.leadId = context.leadId || lead.id
    context._resolvedLeadId = context._resolvedLeadId || lead.id
    conversation = await conversationOnInstance(supabase, context.companyId, instance.id, {
      leadId: lead.id,
    })
    if (!conversation) {
      const template = (config.messageType || 'text') === 'template'
      const policy = config.templateWindow
      if (template && (policy === 'open' || policy === 'closed')) {
        throw fail('customer_service_window_unproven')
      }
      if (template) {
        await assertMetaProactiveConsent(supabase, {
          companyId: context.companyId,
          leadId: lead.id,
          phone: normalizeLeadPhone(lead.phone, lead.phone_normalized),
        })
        conversation = await ensureMetaOutboundConversation(supabase, {
          companyId: context.companyId,
          instanceId: instance.id,
          leadId: lead.id,
        })
      } else {
        throw fail('conversation_not_found')
      }
    }
  }
  const to = digits(conversation.wa_id)
  if (!to) throw fail('recipient_unavailable')

  const { data: credential } = await supabase
    .from('meta_whatsapp_credentials')
    .select('access_token_enc')
    .eq('instance_id', instance.id)
    .maybeSingle()
  if (!credential?.access_token_enc) throw fail('credential_unavailable')

  let token
  try { token = decryptMetaToken(credential.access_token_enc) }
  catch { throw fail('credential_unavailable') }

  if ((config.messageType || 'text') === 'template') {
    const { sendMetaTemplateNode } = await import('./metaTemplateSender.js')
    return sendMetaTemplateNode({ supabase, context, node, instance, conversation, to, token })
  }

  const interpolation = await loadMetaInterpolation(supabase, context, context.leadId || conversation.lead_id)
  const rawText = config.message || config.caption || config.question || ''
  assertResolvedText(rawText, interpolation, 'texto')
  const text = resolveMetaText(rawText, interpolation).trim()
  const messageType = config.messageType || 'text'
  if ((messageType === 'text' || messageType === 'user_input') && !text) throw fail('empty_message')

  await assertWindow(supabase, context.companyId, instance.id, conversation.id)
  await claimAttempt(supabase, context, node.id)

  let wamid
  let persistedType = 'text'
  let assetId = null
  try {
    if (messageType === 'text' || messageType === 'user_input') {
      wamid = (await sendTextMessage(token, instance.phone_number_id, to, text)).messageId
    } else {
      const kind = messageType === 'audio' ? 'audio' : (config.fileType || 'document')
      const media = await resolveMedia(supabase, context.companyId, config, kind)
      const bytes = await loadBytes(media.url, LIMITS[media.kind] || LIMITS.document)
      const mime = media.mime || (media.kind === 'audio' ? 'audio/mp4' : 'application/octet-stream')
      const uploaded = await uploadMedia(token, instance.phone_number_id, bytes, mime, media.filename)
      if (media.kind === 'audio') {
        wamid = (await sendAudioMessage(token, instance.phone_number_id, to, uploaded.mediaId)).messageId
        persistedType = 'audio'
      } else if (MEDIA_TYPES.has(media.kind)) {
        wamid = (await sendSessionMediaMessage(
          token, instance.phone_number_id, to, uploaded.mediaId, media.kind,
          { caption: text || undefined, filename: media.kind === 'document' ? media.filename : undefined },
        )).messageId
        persistedType = media.kind
      } else {
        throw fail('unsupported_media')
      }
      assetId = media.assetId
    }
  } catch (error) {
    if (error.code === 'empty_message' || error.code === 'media_url_invalid' || error.code === 'media_not_found' || error.code === 'unsupported_media' || error.code === 'media_size_invalid' || error.code === 'media_fetch_failed') throw error
    if (uncertainCode(error?.code) || error?.code === 'send_failed') throw fail('meta_send_uncertain')
    throw fail('meta_send_failed')
  }

  const providerTimestamp = new Date().toISOString()
  const tracking = await supabase.from('meta_whatsapp_messages').insert({
    company_id: context.companyId,
    instance_id: instance.id,
    meta_message_id: wamid,
    status: 'accepted',
  })
  if (tracking.error) throw fail('send_persistence_failed')

  const chat = await supabase.from('meta_messages').insert({
    company_id: context.companyId,
    conversation_id: conversation.id,
    instance_id: instance.id,
    meta_message_id: wamid,
    direction: 'outbound',
    message_type: persistedType,
    body: text || null,
    ...(assetId ? { media_asset_id: assetId } : {}),
    provider_timestamp: providerTimestamp,
  })
  if (chat.error) throw fail('send_persistence_failed')

  try {
    await updateConversationPreview({
      supabase,
      companyId: context.companyId,
      instanceId: instance.id,
      conversationId: conversation.id,
      providerTimestamp,
      preview: (text || persistedType).slice(0, 100),
    })
  } catch { /* a prévia não reenvia */ }

  try {
    await reconcilePersistedOutboundStatus(supabase, { company_id: context.companyId, id: instance.id }, wamid)
  } catch { /* o status chega pelo webhook */ }

  await markSent(supabase, context, node.id, wamid)
  return { sent: true, messageId: wamid, conversationId: conversation.id }
}
