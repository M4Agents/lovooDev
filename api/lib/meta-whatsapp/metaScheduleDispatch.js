import { META_SEND_ROLES } from './validateMetaCaller.js'
import { loadLastInboundTimestamp, resolveCustomerServiceWindow } from './customerServiceWindow.js'
import { decideMetaProactiveConsent } from './leadWhatsAppConsent.js'
import { decryptMetaToken } from './tokenCrypto.js'
import { downloadAwsBytes } from './awsDownload.js'
import { updateConversationPreview } from './updateConversationPreview.js'
import { nextOccurrence } from './metaScheduleTime.js'
import { SCHEDULE_REASONS, classifySendError } from './metaScheduleReasons.js'
import * as graph from './graphClient.js'
import { analyzeTemplate, buildGraphComponents, validateParameterValues } from './templateEngine.js'
import { resolveTemplateHeaderAsset } from './templateHeaderAsset.js'

function fail(failureCode) {
  return { ok: false, failureCode, reason: SCHEDULE_REASONS[failureCode] }
}

async function senderAllowed(svc, row, conversation) {
  const { data: company } = await svc.from('companies')
    .select('meta_whatsapp_enabled, chat_visibility_by_assigned_to, parent_company_id')
    .eq('id', row.company_id)
    .maybeSingle()
  if (!company?.meta_whatsapp_enabled) return fail('permission_denied')

  const { data: member } = await svc.from('company_users')
    .select('role, is_active')
    .eq('company_id', row.company_id)
    .eq('user_id', row.created_by)
    .maybeSingle()
  let role = member?.is_active ? member.role : null
  if (!role && company.parent_company_id) {
    const { data: parentMember } = await svc.from('company_users')
      .select('role, is_active')
      .eq('company_id', company.parent_company_id)
      .eq('user_id', row.created_by)
      .maybeSingle()
    if (parentMember?.is_active && ['super_admin', 'system_admin'].includes(parentMember.role)) role = parentMember.role
  }
  if (!META_SEND_ROLES.includes(role)) return fail('permission_denied')
  if (role === 'partner') {
    const { data: assignment } = await svc.from('partner_company_assignments')
      .select('id')
      .eq('partner_user_id', row.created_by)
      .eq('company_id', row.company_id)
      .eq('is_active', true)
      .maybeSingle()
    if (!assignment) return fail('permission_denied')
  }
  if (role === 'seller' && company.chat_visibility_by_assigned_to && conversation.assigned_to !== row.created_by) {
    return fail('permission_denied')
  }
  return { ok: true }
}

async function loadWindow(svc, row) {
  const loaded = await loadLastInboundTimestamp(svc, {
    companyId: row.company_id,
    instanceId: row.instance_id,
    conversationId: row.conversation_id,
  })
  if (!loaded.ok) return fail('window_closed')
  const window = resolveCustomerServiceWindow({ lastInboundAt: loaded.lastInboundAt })
  if (window.state !== 'open') return fail('window_closed')
  return { ok: true }
}

async function templateApproved(token, wabaId, row) {
  let cursor
  for (let page = 0; page < 5; page += 1) {
    const listed = await graph.listMessageTemplates(token, wabaId, {
      name: row.template_name,
      ...(cursor ? { after: cursor } : {}),
    })
    const found = (listed.templates || []).find((item) => {
      const language = typeof item.language === 'string' ? item.language : item.language?.code
      return item.name === row.template_name && language === row.template_language
    })
    if (found) return found.status === 'APPROVED' ? found : null
    if (!listed.nextCursor) return false
    cursor = listed.nextCursor
  }
  return false
}

async function prepare(svc, row) {
  const { data: instance } = await svc.from('meta_whatsapp_instances')
    .select('id, status, phone_number_id, waba_id, deleted_at')
    .eq('id', row.instance_id)
    .eq('company_id', row.company_id)
    .maybeSingle()
  if (!instance || instance.deleted_at || instance.status !== 'connected') return fail('instance_disconnected')

  const { data: conversation } = await svc.from('meta_conversations')
    .select('id, wa_id, assigned_to')
    .eq('id', row.conversation_id)
    .eq('company_id', row.company_id)
    .eq('instance_id', row.instance_id)
    .maybeSingle()
  if (!conversation?.wa_id) return fail('permission_denied')

  const allowed = await senderAllowed(svc, row, conversation)
  if (!allowed.ok) return allowed
  if (row.message_kind !== 'template') {
    const window = await loadWindow(svc, row)
    if (!window.ok) return window
  } else {
    const phone = String(conversation.wa_id).replace(/\D/g, '')
    const { data: consents, error } = await svc.from('lead_whatsapp_consents')
      .select('phone_digits, status, granted_at, revoked_at')
      .eq('company_id', row.company_id)
      .eq('phone_digits', phone)
    if (error || !Array.isArray(consents)) return fail('opt_out')
    const decision = decideMetaProactiveConsent({ phone, rows: consents })
    if (!decision.ok) return fail('opt_out')
  }

  const { data: credential } = await svc.from('meta_whatsapp_credentials')
    .select('access_token_enc')
    .eq('instance_id', instance.id)
    .maybeSingle()
  if (!credential?.access_token_enc) return fail('instance_disconnected')
  let token
  try {
    token = decryptMetaToken(credential.access_token_enc)
  } catch {
    return fail('instance_disconnected')
  }
  let template = null
  if (row.message_kind === 'template') {
    try {
      template = await templateApproved(token, instance.waba_id, row)
      if (!template) return fail('template_unavailable')
    } catch (error) {
      const classified = classifySendError(error)
      if (classified.outcome === 'uncertain') throw error
      return fail('template_unavailable')
    }
  }
  return { ok: true, token, phoneNumberId: instance.phone_number_id, to: String(conversation.wa_id).replace(/\D/g, ''), template }
}

async function scheduledTemplateComponents(row, access) {
  const stored = row.template_components
  if (stored == null) return null
  if (Array.isArray(stored)) return stored
  if (typeof stored !== 'object' || !access.template) return fail('template_unavailable')
  const parameterValues = stored.parameter_values && typeof stored.parameter_values === 'object'
    ? stored.parameter_values
    : { body: {} }
  const analysis = analyzeTemplate(access.template)
  if (!analysis.supported) return fail('template_unavailable')
  const valid = validateParameterValues(analysis.parameters, parameterValues, {
    buttons: analysis.buttons,
    parameterFormat: analysis.parameter_format,
    headerMediaFormat: analysis.headerMediaFormat,
  })
  if (!valid.valid) return fail('template_unavailable')
  let headerMedia
  if (analysis.headerMediaFormat) {
    try {
      const asset = await resolveTemplateHeaderAsset({
        supabase: access.svc,
        companyId: row.company_id,
        headerMediaAssetId: stored.header_media_asset_id,
        expectedMediaType: analysis.headerMediaFormat,
      })
      const uploaded = await graph.uploadMedia(
        access.token,
        access.phoneNumberId,
        asset.blob,
        asset.mimeType,
        asset.filename,
      )
      headerMedia = { mediaId: uploaded.mediaId, mediaType: asset.mediaType, filename: asset.filename }
    } catch (error) {
      const classified = classifySendError(error)
      if (classified.outcome === 'uncertain') throw error
      return fail('template_unavailable')
    }
  }
  try {
    const language = typeof access.template.language === 'string'
      ? access.template.language
      : access.template.language?.code
    return buildGraphComponents(access.template.components, analysis.parameter_format, parameterValues, {
      templateIdentity: { name: access.template.name, language },
      ...(headerMedia ? { headerMedia } : {}),
    })
  } catch (error) {
    const classified = classifySendError(error)
    if (classified.outcome === 'uncertain') throw error
    return fail('template_unavailable')
  }
}

async function deliver(row, access) {
  if (row.message_kind === 'text') {
    return graph.sendTextMessage(access.token, access.phoneNumberId, access.to, row.body)
  }
  if (row.message_kind === 'template') {
    const components = await scheduledTemplateComponents(row, access)
    if (components && components.ok === false) return components
    return graph.sendTemplateMessage(access.token, access.phoneNumberId, access.to, {
      name: row.template_name,
      language: { code: row.template_language },
      ...(components ? { components } : {}),
    })
  }
  const { data: asset } = await access.svc.from('company_media_library')
    .select('id, s3_key, mime_type, original_filename, file_type')
    .eq('id', row.media_asset_id)
    .eq('company_id', row.company_id)
    .maybeSingle()
  if (!asset?.s3_key || asset.file_type !== row.message_kind) {
    return fail('media_unavailable')
  }
  const bytes = await downloadAwsBytes({ svc: access.svc, companyId: row.company_id, key: asset.s3_key })
  const uploaded = await graph.uploadMedia(access.token, access.phoneNumberId, bytes, asset.mime_type, asset.original_filename)
  if (row.message_kind === 'audio') {
    return graph.sendAudioMessage(access.token, access.phoneNumberId, access.to, uploaded.mediaId)
  }
  return graph.sendSessionMediaMessage(
    access.token, access.phoneNumberId, access.to, uploaded.mediaId, row.message_kind,
    row.body ? { caption: row.body } : undefined,
  )
}

async function settle(svc, row, outcome, graphId, failureCode, reason) {
  await svc.rpc('settle_meta_scheduled_message', {
    p_id: row.id,
    p_runtime: row.runtime,
    p_outcome: outcome,
    p_graph_message_id: graphId || null,
    p_failure_code: failureCode || null,
    p_failure_reason: reason || null,
  })
}

async function promoteHistory(svc, row, messageId) {
  const sentAt = new Date().toISOString()
  const preview = String(row.body || row.template_name || 'Mídia')
  let historyId = row.history_message_id
  if (!historyId) {
    const { data: existing } = await svc.from('meta_messages').select('id')
      .eq('company_id', row.company_id)
      .eq('instance_id', row.instance_id)
      .eq('conversation_id', row.conversation_id)
      .eq('scheduled_message_id', row.id)
      .maybeSingle()
    historyId = existing?.id
  }
  if (historyId) {
    await svc.from('meta_messages').update({
      meta_message_id: messageId,
      provider_timestamp: sentAt,
    }).eq('id', historyId).eq('company_id', row.company_id).eq('instance_id', row.instance_id).eq('conversation_id', row.conversation_id)
  } else {
    const { data: history } = await svc.from('meta_messages').insert({
      company_id: row.company_id,
      conversation_id: row.conversation_id,
      instance_id: row.instance_id,
      meta_message_id: messageId,
      direction: 'outbound',
      message_type: row.message_kind,
      body: preview,
      provider_timestamp: sentAt,
      scheduled_message_id: row.id,
      ...(row.template_name ? { template_name: row.template_name, template_language: row.template_language } : {}),
    }).select('id').maybeSingle()
    historyId = history?.id || null
    if (historyId) {
      await svc.from('meta_scheduled_messages').update({ history_message_id: historyId })
        .eq('id', row.id).eq('company_id', row.company_id).eq('runtime', row.runtime)
    }
  }
  await svc.from('meta_whatsapp_messages').insert({
    company_id: row.company_id,
    instance_id: row.instance_id,
    meta_message_id: messageId,
    status: 'accepted',
  })
  try {
    await updateConversationPreview({
      supabase: svc,
      companyId: row.company_id,
      instanceId: row.instance_id,
      conversationId: row.conversation_id,
      providerTimestamp: sentAt,
      preview: String(row.body || row.template_name || 'Mídia').slice(0, 100),
    })
  } catch {
    // A confirmação da Graph já foi registrada.
  }
}

async function enqueueNext(svc, row) {
  const next = nextOccurrence(row)
  if (!next) return
  const id = crypto.randomUUID()
  const { error } = await svc.from('meta_scheduled_messages').insert({
    id,
    series_id: row.series_id,
    company_id: row.company_id,
    instance_id: row.instance_id,
    conversation_id: row.conversation_id,
    created_by: row.created_by,
    runtime: row.runtime,
    message_kind: row.message_kind,
    body: row.body,
    media_asset_id: row.media_asset_id,
    template_name: row.template_name,
    template_language: row.template_language,
    template_components: row.template_components,
    timezone: row.timezone,
    scheduled_local_date: next.date,
    scheduled_local_time: next.time,
    scheduled_for: next.scheduledFor.toISOString(),
    occurrence_at: next.scheduledFor.toISOString(),
    recurring_type: row.recurring_type,
    recurring_config: row.recurring_config || {},
    cancel_if_lead_replies: row.cancel_if_lead_replies,
    cancel_scope: row.cancel_scope,
  })
  if (error) return
}

export async function processMetaScheduledRow(svc, row) {
  if (row.cancel_requested && !row.submission_started_at) {
    await settle(svc, row, 'cancelled', null, 'cancelled', SCHEDULE_REASONS.cancelled)
    return 'cancelled'
  }
  const { data: authorized, error: authorizeError } = await svc.rpc('authorize_meta_scheduled_submission', {
    p_id: row.id,
    p_runtime: row.runtime,
  })
  if (authorizeError) {
    await settle(svc, row, 'uncertain', null, 'delivery_unconfirmed', SCHEDULE_REASONS.delivery_unconfirmed)
    return 'uncertain'
  }
  if (authorized === 'blocked') {
    await settle(svc, row, 'cancelled', null, 'cancelled', SCHEDULE_REASONS.cancelled)
    return 'cancelled'
  }
  if (authorized !== 'authorized') return authorized || 'conflict'

  try {
    const ready = await prepare(svc, row)
    if (!ready.ok) {
      await settle(svc, row, 'failed', null, ready.failureCode, ready.reason)
      return 'failed'
    }
    const sent = await deliver(row, { ...ready, svc })
    if (sent && sent.ok === false) {
      await settle(svc, row, 'failed', null, sent.failureCode, sent.reason)
      return 'failed'
    }
    await svc.from('meta_scheduled_messages').update({ graph_message_id: sent.messageId })
      .eq('id', row.id).eq('company_id', row.company_id).eq('runtime', row.runtime).eq('status', 'processing')
    await settle(svc, row, 'sent', sent.messageId, null, null)
    await promoteHistory(svc, row, sent.messageId)
    await enqueueNext(svc, row)
    return 'sent'
  } catch (error) {
    const classified = classifySendError(error)
    await settle(svc, row, classified.outcome, null, classified.failureCode, classified.reason)
    return classified.outcome
  }
}
