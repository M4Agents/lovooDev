// Envio de template aprovado a partir do nó de mensagem.
// A aprovação, os parâmetros e a conexão são relidos no disparo.
// Texto livre nunca vira template. Falha incerta não é reenviada.

import { listMessageTemplates, sendTemplateMessage, uploadMedia } from '../meta-whatsapp/graphClient.js'
import {
  analyzeTemplate,
  validateParameterValues,
  buildGraphComponents,
  interpolateBody,
} from '../meta-whatsapp/templateEngine.js'
import { buildTemplateButtonsSnapshot } from '../meta-whatsapp/templateButtonsSnapshot.js'
import { resolveTemplateHeaderAsset } from '../meta-whatsapp/templateHeaderAsset.js'
import { updateConversationPreview } from '../meta-whatsapp/updateConversationPreview.js'
import { reconcilePersistedOutboundStatus } from '../meta-whatsapp/outboundStatusTracking.js'
import {
  assertResolvedParameters,
  loadMetaInterpolation,
  resolveMetaText,
} from './metaInterpolation.js'
import * as customerServiceWindow from '../meta-whatsapp/customerServiceWindow.js'
import { assertMetaProactiveConsent } from '../meta-whatsapp/leadWhatsAppConsent.js'
import { quickRepliesFromButtons, TEMPLATE_OUTBOUND_KEY, TEMPLATE_SEND_STARTED_KEY } from './templateReplyMatch.js'

const MAX_PAGES = 3

function fail(code) {
  const error = new Error(code)
  error.code = code
  return error
}

function uncertain(code) {
  return typeof code === 'string' && (
    code.includes('timeout') || code.includes('network') || code.includes('invalid_response') || code === 'send_failed'
  )
}

function resolvePlaceholders(value, interpolation) {
  if (typeof value === 'string') return resolveMetaText(value, interpolation)
  if (Array.isArray(value)) return value.map((item) => resolvePlaceholders(item, interpolation))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolvePlaceholders(item, interpolation)]))
  }
  return value
}

async function findApprovedTemplate(token, wabaId, name, language) {
  let cursor
  let complete = false
  const matches = []
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const listed = await listMessageTemplates(token, wabaId, {
      name,
      status: 'APPROVED',
      limit: 100,
      after: cursor,
    })
    for (const template of listed.templates ?? []) {
      if (template?.name === name && template.status === 'APPROVED' && template.language === language) {
        matches.push(template)
      }
    }
    if (!listed.nextCursor) {
      complete = true
      break
    }
    cursor = listed.nextCursor
  }
  if (!complete || matches.length !== 1) throw fail('template_not_found')
  return matches[0]
}

async function assertTemplatePolicy(supabase, context, instance, conversation, policy) {
  if (policy !== 'open' && policy !== 'closed') return
  const loaded = await customerServiceWindow.loadLastInboundTimestamp(supabase, {
    companyId: context.companyId,
    instanceId: instance.id,
    conversationId: conversation.id,
  })
  if (!loaded?.ok) throw fail('customer_service_window_unproven')
  const window = customerServiceWindow.resolveCustomerServiceWindow({
    lastInboundAt: loaded.lastInboundAt,
  })
  if (window.state === policy) return
  if (window.state === 'closed') throw fail('customer_service_window_closed')
  if (window.state === 'open') throw fail('customer_service_window_open')
  throw fail('customer_service_window_unproven')
}

async function proactiveConsentRequired(supabase, context, instance, conversation, policy) {
  if (policy === 'open') return false
  if (policy === 'closed') return true
  const loaded = await customerServiceWindow.loadLastInboundTimestamp(supabase, {
    companyId: context.companyId,
    instanceId: instance.id,
    conversationId: conversation.id,
  })
  if (!loaded?.ok) return true
  const window = customerServiceWindow.resolveCustomerServiceWindow({ lastInboundAt: loaded.lastInboundAt })
  return window.state !== 'open'
}

async function assertProactiveSend(supabase, context, instance, conversation, to, policy) {
  if (!(await proactiveConsentRequired(supabase, context, instance, conversation, policy))) return
  await assertMetaProactiveConsent(supabase, {
    companyId: context.companyId,
    leadId: context.leadId || conversation.lead_id,
    phone: to,
  })
}

async function claim(supabase, context, nodeId) {
  const prior = context.variables?.meta_sends?.[nodeId]
  if (prior?.state === 'sent') return { duplicate: true, prior }
  if (prior) throw fail('meta_send_already_attempted')
  const variables = {
    ...(context.variables || {}),
    meta_sends: { ...(context.variables?.meta_sends || {}), [nodeId]: { state: 'attempted' } },
  }
  const patch = { variables }
  if (variables[TEMPLATE_SEND_STARTED_KEY]) patch.current_node_id = nodeId
  const { error } = await supabase
    .from('automation_executions')
    .update(patch)
    .eq('id', context.executionId)
    .eq('company_id', context.companyId)
  if (error) throw fail('meta_send_claim_failed')
  context.variables = variables
  return { duplicate: false }
}

export async function sendMetaTemplateNode({ supabase, context, node, instance, conversation, to, token }) {
  const config = node.data?.config || {}
  if (config.messageType !== 'template') throw fail('template_required')
  if (!config.templateName || !config.templateLanguage) throw fail('template_required')
  if (!instance?.waba_id || !instance.phone_number_id) throw fail('instance_not_connected')

  const prior = context.variables?.meta_sends?.[node.id]
  if (prior?.state === 'sent') {
    return {
      sent: true,
      duplicate: true,
      messageId: prior.wamid,
      quickReplies: Array.isArray(prior.quickReplies) ? prior.quickReplies : [],
      conversation,
    }
  }
  if (prior) throw fail('meta_send_already_attempted')
  if (config.awaitButtonReply === true && !context.variables?.[TEMPLATE_SEND_STARTED_KEY]) {
    context.variables = {
      ...(context.variables || {}),
      [TEMPLATE_SEND_STARTED_KEY]: new Date().toISOString(),
    }
  }

  let raw
  try {
    raw = await findApprovedTemplate(token, instance.waba_id, config.templateName, config.templateLanguage)
  } catch (error) {
    if (error.code === 'template_not_found') throw error
    throw fail('template_lookup_failed')
  }

  const analysis = analyzeTemplate(raw)
  if (!analysis.supported) throw fail('template_unsupported')
  const interpolation = await loadMetaInterpolation(supabase, context, context.leadId || conversation.lead_id)
  const configuredValues = config.parameterValues || { body: {} }
  assertResolvedParameters(configuredValues, interpolation)
  const parameterValues = resolvePlaceholders(configuredValues, interpolation)
  const valid = validateParameterValues(analysis.parameters, parameterValues, {
    buttons: analysis.buttons,
    parameterFormat: analysis.parameter_format,
    headerMediaFormat: analysis.headerMediaFormat,
  })
  if (!valid.valid) throw fail('template_params_mismatch')
  const hasMedia = analysis.headerMediaFormat !== null
  if (hasMedia && !config.headerMediaAssetId) throw fail('media_header_required')
  if (!hasMedia && config.headerMediaAssetId) throw fail('media_header_unexpected')
  const buttons = buildTemplateButtonsSnapshot({ analysis, parameterValues })
  await assertTemplatePolicy(supabase, context, instance, conversation, config.templateWindow)
  await assertProactiveSend(supabase, context, instance, conversation, to, config.templateWindow)

  let asset = null
  if (hasMedia) {
    asset = await resolveTemplateHeaderAsset({
      supabase,
      companyId: context.companyId,
      headerMediaAssetId: config.headerMediaAssetId,
      expectedMediaType: analysis.headerMediaFormat,
    })
  }

  const claimed = await claim(supabase, context, node.id)
  if (claimed.duplicate) {
    return {
      sent: true,
      duplicate: true,
      messageId: claimed.prior.wamid,
      quickReplies: Array.isArray(claimed.prior.quickReplies) ? claimed.prior.quickReplies : [],
      conversation,
    }
  }
  await assertTemplatePolicy(supabase, context, instance, conversation, config.templateWindow)
  await assertProactiveSend(supabase, context, instance, conversation, to, config.templateWindow)

  let result
  try {
    let headerMedia
    if (asset) {
      const uploaded = await uploadMedia(token, instance.phone_number_id, asset.blob, asset.mimeType, asset.filename)
      headerMedia = { mediaId: uploaded.mediaId, mediaType: asset.mediaType, filename: asset.filename }
    }
    const components = buildGraphComponents(raw.components, analysis.parameter_format, parameterValues, {
      templateIdentity: { name: raw.name, language: raw.language },
      ...(headerMedia ? { headerMedia } : {}),
    })
    await assertProactiveSend(supabase, context, instance, conversation, to, config.templateWindow)
    result = await sendTemplateMessage(token, instance.phone_number_id, to, {
      name: config.templateName,
      language: { code: config.templateLanguage },
      ...(components.length > 0 ? { components } : {}),
    })
  } catch (error) {
    if (error?.code === 'meta_proactive_not_authorized' || error?.code === 'recipient_unavailable') throw error
    if (uncertain(error?.code)) throw fail('meta_send_uncertain')
    throw fail('meta_send_failed')
  }

  const quickReplies = quickRepliesFromButtons(analysis.buttons)
  const variables = {
    ...(context.variables || {}),
    meta_sends: {
      ...(context.variables?.meta_sends || {}),
      [node.id]: { state: 'sent', wamid: result.messageId, quickReplies },
    },
  }
  if (config.awaitButtonReply === true) variables[TEMPLATE_OUTBOUND_KEY] = result.messageId
  const sentWrite = await supabase
    .from('automation_executions')
    .update({ variables })
    .eq('id', context.executionId)
    .eq('company_id', context.companyId)
  if (sentWrite.error) throw fail('meta_send_uncertain')
  context.variables = variables

  const body = interpolateBody(analysis.bodyText, analysis.parameter_format, parameterValues.body || {})
  const providerTimestamp = new Date().toISOString()
  const tracking = await supabase.from('meta_whatsapp_messages').insert({
    company_id: context.companyId,
    instance_id: instance.id,
    meta_message_id: result.messageId,
    status: 'accepted',
  })
  if (tracking.error) throw fail('send_persistence_failed')
  const chat = await supabase.from('meta_messages').insert({
    company_id: context.companyId,
    conversation_id: conversation.id,
    instance_id: instance.id,
    meta_message_id: result.messageId,
    direction: 'outbound',
    message_type: 'template',
    body: body || null,
    template_name: config.templateName,
    template_language: config.templateLanguage,
    template_buttons: buttons,
    ...(asset ? { media_asset_id: asset.assetId } : {}),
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
      preview: (body || analysis.headerMediaFormat || 'template').slice(0, 100),
    })
  } catch { /* a prévia não reenvia */ }
  try {
    await reconcilePersistedOutboundStatus(supabase, { company_id: context.companyId, id: instance.id }, result.messageId)
  } catch { /* o status chega pelo webhook */ }

  return {
    sent: true,
    messageId: result.messageId,
    conversationId: conversation.id,
    quickReplies,
    conversation,
  }
}
