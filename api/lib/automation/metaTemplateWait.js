// Pausa e consumo atômico da espera de respostas rápidas.
// O marcador fica nas variables já existentes. Não cria tabela nem coluna.

import { scheduleMetaQuestionTimeout } from './delayHandler.js'
import {
  TEMPLATE_OUTBOUND_KEY,
  TEMPLATE_SEND_STARTED_KEY,
  TEMPLATE_WAIT_MARKER,
  timeoutDate,
} from './templateReplyMatch.js'

function fail(code) {
  const error = new Error(code)
  error.code = code
  return error
}

export async function markTemplateSendStarted(supabase, context, nodeId) {
  const variables = {
    ...(context.variables || {}),
    [TEMPLATE_SEND_STARTED_KEY]: context.variables?.[TEMPLATE_SEND_STARTED_KEY] || new Date().toISOString(),
  }
  const { error } = await supabase
    .from('automation_executions')
    .update({ current_node_id: nodeId, variables })
    .eq('id', context.executionId)
    .eq('company_id', context.companyId)
  if (error) throw fail('meta_send_claim_failed')
  context.variables = variables
}

export async function clearTemplateSendFlags(supabase, context) {
  if (!context?.variables?.[TEMPLATE_OUTBOUND_KEY] && !context?.variables?.[TEMPLATE_SEND_STARTED_KEY]) return
  const variables = { ...(context.variables || {}) }
  delete variables[TEMPLATE_OUTBOUND_KEY]
  delete variables[TEMPLATE_SEND_STARTED_KEY]
  const { error } = await supabase
    .from('automation_executions')
    .update({ variables })
    .eq('id', context.executionId)
    .eq('company_id', context.companyId)
  if (error) throw fail('meta_send_claim_failed')
  context.variables = variables
}

export async function pauseForTemplateButtons({
  supabase,
  context,
  node,
  wamid,
  quickReplies,
  conversation,
}) {
  const config = node.data?.config || {}
  const timeoutAt = timeoutDate(config.timeoutValue, config.timeoutUnit)
  await scheduleMetaQuestionTimeout(context, node.id, timeoutAt, supabase)
  const wait = {
    node_id: node.id,
    wamid,
    template_name: config.templateName,
    template_language: config.templateLanguage,
    buttons: quickReplies,
    conversation_id: conversation.id,
    instance_id: conversation.instance_id,
    lead_id: context.leadId || conversation.lead_id || null,
    recipient: conversation.wa_id,
    send_started_at: context.variables?.[TEMPLATE_SEND_STARTED_KEY] || new Date().toISOString(),
  }
  const variables = {
    ...(context.variables || {}),
    [TEMPLATE_WAIT_MARKER]: wait,
  }
  const { data, error } = await supabase
    .from('automation_executions')
    .update({
      status: 'paused',
      paused_at: new Date().toISOString(),
      timeout_at: null,
      resume_at: null,
      current_node_id: node.id,
      variables,
    })
    .eq('id', context.executionId)
    .eq('company_id', context.companyId)
    .eq('status', 'running')
    .select('id')
  if (error || !Array.isArray(data) || data.length !== 1) throw fail('template_wait_not_saved')
  context.variables = variables
  return { paused: true, awaitingTemplateReply: true, wamid }
}

export function variablesAfterTemplateClaim(variables, handle, index) {
  const next = { ...(variables || {}) }
  delete next[TEMPLATE_WAIT_MARKER]
  delete next[TEMPLATE_OUTBOUND_KEY]
  delete next[TEMPLATE_SEND_STARTED_KEY]
  next._meta_template_reply = {
    handle,
    index: Number.isInteger(index) ? index : null,
    at: new Date().toISOString(),
  }
  return next
}

export async function claimTemplateWait(supabase, execution, handle, index) {
  const variables = variablesAfterTemplateClaim(execution.variables, handle, index)
  const { data, error } = await supabase
    .from('automation_executions')
    .update({
      status: 'running',
      paused_at: null,
      resume_at: null,
      timeout_at: null,
      current_node_id: null,
      variables,
    })
    .eq('id', execution.id)
    .eq('company_id', execution.company_id)
    .eq('status', 'paused')
    .select('id')
  if (error || !Array.isArray(data) || data.length !== 1) return null
  return variables
}
