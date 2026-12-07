import { metaScheduleRuntime } from './metaScheduleRuntime.js'
import { zonedLocalToUtc } from './metaScheduleTime.js'
import { loadAuthorizedConversation, resolveSendScope } from '../../whatsapp/meta/messages/send.js'

const KINDS = new Set(['text', 'image', 'video', 'audio', 'document', 'template'])
const RECURRING = new Set(['none', 'daily', 'weekly', 'monthly'])
const SCOPES = new Set(['next_only', 'all_future'])

function clean(value, max) {
  if (value == null) return null
  const text = String(value)
  return text.length > max ? text.slice(0, max) : text
}

export function readScheduleInput(body) {
  const kind = body?.message_kind
  const timezone = typeof body?.timezone === 'string' ? body.timezone : 'America/Sao_Paulo'
  const date = body?.scheduled_local_date
  const time = typeof body?.scheduled_local_time === 'string' ? body.scheduled_local_time.slice(0, 5) : ''
  const scheduledFor = zonedLocalToUtc(date, time, timezone)
  const recurringType = body?.recurring_type || 'none'
  const cancelScope = body?.cancel_scope || 'next_only'
  const mediaKind = kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'document'
  const textBody = typeof body?.body === 'string' ? body.body.trim() : ''
  if (!KINDS.has(kind) || !RECURRING.has(recurringType) || !SCOPES.has(cancelScope) || !scheduledFor) {
    return { ok: false, error: 'invalid_request', message: 'Informe data, hora e fuso válidos.' }
  }
  if (scheduledFor.getTime() < Date.now() - 60_000) {
    return { ok: false, error: 'invalid_request', message: 'Escolha uma data e hora futuras.' }
  }
  if (kind === 'text' && textBody.length === 0) {
    return { ok: false, error: 'invalid_request', message: 'Digite a mensagem.' }
  }
  if (kind === 'template' && (!body?.template_name || !body?.template_language)) {
    return { ok: false, error: 'invalid_request', message: 'Selecione um template.' }
  }
  if (mediaKind && !body?.media_asset_id) {
    return { ok: false, error: 'invalid_request', message: 'Selecione um arquivo da biblioteca.' }
  }
  return {
    ok: true,
    value: {
      message_kind: kind,
      body: kind === 'template' ? null : clean(textBody, kind === 'text' ? 4096 : 1024),
      media_asset_id: mediaKind ? body.media_asset_id : null,
      template_name: kind === 'template' ? body.template_name : null,
      template_language: kind === 'template' ? body.template_language : null,
      template_components: kind === 'template' ? (body?.template_components ?? null) : null,
      timezone,
      scheduled_local_date: date,
      scheduled_local_time: time,
      scheduled_for: scheduledFor.toISOString(),
      recurring_type: recurringType,
      recurring_config: body?.recurring_config && typeof body.recurring_config === 'object' ? body.recurring_config : {},
      cancel_if_lead_replies: body?.cancel_if_lead_replies === true,
      cancel_scope: cancelScope,
    },
  }
}

async function visibleConversation(svc, auth, conversationId, instanceId) {
  const scope = await resolveSendScope(svc, auth)
  if (!scope.ok) return scope
  return loadAuthorizedConversation(svc, auth, scope.scope, conversationId, instanceId)
}

export async function createMetaSchedule(svc, auth, input) {
  const conversation = await visibleConversation(svc, auth, input.conversationId, input.instanceId)
  if (!conversation.ok) return conversation
  const runtime = metaScheduleRuntime()
  const id = crypto.randomUUID()
  const row = input.value
  const { error } = await svc.from('meta_scheduled_messages').insert({
    id,
    series_id: id,
    company_id: auth.companyId,
    instance_id: input.instanceId,
    conversation_id: conversation.conversation.id,
    created_by: auth.userId,
    runtime,
    ...row,
    occurrence_at: row.scheduled_for,
  })
  if (error) return { ok: false, status: 400, error: 'invalid_request', message: 'Não foi possível criar o agendamento.' }

  const preview = row.body || row.template_name || 'Mídia'
  const { data: history, error: historyError } = await svc.from('meta_messages').insert({
    company_id: auth.companyId,
    conversation_id: conversation.conversation.id,
    instance_id: input.instanceId,
    meta_message_id: `sched.${id}`,
    direction: 'outbound',
    message_type: row.message_kind,
    body: preview,
    provider_timestamp: new Date().toISOString(),
    scheduled_message_id: id,
    ...(row.template_name ? { template_name: row.template_name, template_language: row.template_language } : {}),
  }).select('id').single()
  if (historyError || !history?.id) {
    await svc.rpc('cancel_meta_scheduled_message', {
      p_company_id: auth.companyId,
      p_id: id,
      p_runtime: runtime,
      p_reason: 'Não foi possível mostrar o agendamento no chat.',
    })
    return { ok: false, status: 500, error: 'internal_error' }
  }
  const { error: linkError } = await svc.from('meta_scheduled_messages').update({
    history_message_id: history.id,
  }).eq('id', id).eq('company_id', auth.companyId).eq('runtime', runtime)
  if (linkError) return { ok: false, status: 500, error: 'internal_error' }
  return { ok: true, id }
}

export async function listMetaSchedules(svc, auth, conversationId, instanceId) {
  const conversation = await visibleConversation(svc, auth, conversationId, instanceId)
  if (!conversation.ok) return conversation
  const { data, error } = await svc
    .from('meta_scheduled_messages')
    .select('id, message_kind, body, template_name, template_language, media_asset_id, timezone, scheduled_local_date, scheduled_local_time, scheduled_for, recurring_type, recurring_config, cancel_if_lead_replies, cancel_scope, status, failure_reason, series_id')
    .eq('company_id', auth.companyId)
    .eq('instance_id', inputInstance(instanceId))
    .eq('conversation_id', conversation.conversation.id)
    .eq('runtime', metaScheduleRuntime())
    .order('scheduled_for', { ascending: true })
  if (error) return { ok: false, status: 500, error: 'internal_error' }
  return { ok: true, rows: data || [] }
}

function inputInstance(instanceId) {
  return instanceId
}

export async function reviseMetaSchedule(svc, auth, id, input) {
  const conversation = await visibleConversation(svc, auth, input.conversationId, input.instanceId)
  if (!conversation.ok) return conversation
  const row = input.value
  const { data, error } = await svc.rpc('revise_meta_scheduled_message', {
    p_company_id: auth.companyId,
    p_id: id,
    p_runtime: metaScheduleRuntime(),
    p_message_kind: row.message_kind,
    p_body: row.body,
    p_media_asset_id: row.media_asset_id,
    p_template_name: row.template_name,
    p_template_language: row.template_language,
    p_template_components: row.template_components,
    p_timezone: row.timezone,
    p_scheduled_local_date: row.scheduled_local_date,
    p_scheduled_local_time: row.scheduled_local_time,
    p_scheduled_for: row.scheduled_for,
    p_recurring_type: row.recurring_type,
    p_recurring_config: row.recurring_config,
    p_cancel_if_lead_replies: row.cancel_if_lead_replies,
    p_cancel_scope: row.cancel_scope,
  })
  if (error || data === 'rejected') return { ok: false, status: 400, error: 'invalid_request' }
  if (data !== 'revised') return { ok: false, status: 409, error: 'conflict' }
  return { ok: true }
}

export async function cancelMetaSchedule(svc, auth, id, conversationId, instanceId, reason) {
  const conversation = await visibleConversation(svc, auth, conversationId, instanceId)
  if (!conversation.ok) return conversation
  const { data, error } = await svc.rpc('cancel_meta_scheduled_message', {
    p_company_id: auth.companyId,
    p_id: id,
    p_runtime: metaScheduleRuntime(),
    p_reason: reason || 'Agendamento cancelado.',
  })
  if (error) return { ok: false, status: 500, error: 'internal_error' }
  if (data !== 'cancelled' && data !== 'cancel_requested') return { ok: false, status: 409, error: 'conflict' }
  return { ok: true, result: data }
}

export async function cancelMetaScheduleOnReply(svc, { companyId, instanceId, conversationId }) {
  if (!companyId || !instanceId || !conversationId) return
  await svc.rpc('cancel_meta_scheduled_on_reply', {
    p_company_id: companyId,
    p_instance_id: instanceId,
    p_conversation_id: conversationId,
    p_runtime: metaScheduleRuntime(),
  })
}
