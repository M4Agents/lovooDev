// Correlação pura do clique de resposta rápida com a espera do nó de template.
// Não acessa banco, não registra payload e não escolhe entre execuções.

import { executionBelongsToRuntime } from './delaySchedule.js'

export const TEMPLATE_WAIT_MARKER = '_meta_template_wait'
export const TEMPLATE_OUTBOUND_KEY = 'meta_outbound_wamid'
export const TEMPLATE_SEND_STARTED_KEY = 'meta_template_send_started_at'
const PAYLOAD_PREFIX = 'lovoo:qr:v1:'
const REPLAY_SKEW_MS = 30 * 1000

export function quickRepliesFromButtons(buttons) {
  if (!Array.isArray(buttons)) return []
  const seen = new Set()
  const out = []
  for (const button of buttons) {
    if (!button || button.type !== 'QUICK_REPLY') continue
    if (!Number.isInteger(button.index) || button.index < 0 || button.index > 9) continue
    if (typeof button.text !== 'string') continue
    const text = button.text.trim()
    if (!text || text.length > 25 || seen.has(button.index)) continue
    seen.add(button.index)
    out.push({ index: button.index, text })
  }
  return out.sort((left, right) => left.index - right.index)
}

export function parseQuickReplyPayload(payload) {
  if (typeof payload !== 'string' || !payload.startsWith(PAYLOAD_PREFIX)) return null
  const parts = payload.slice(PAYLOAD_PREFIX.length).split(':')
  if (parts.length < 3) return null
  const indexRaw = parts[parts.length - 1]
  const language = parts[parts.length - 2]
  const name = parts.slice(0, -2).join(':')
  if (!/^\d+$/.test(indexRaw) || !name || !language) return null
  const index = Number(indexRaw)
  if (!Number.isInteger(index) || index < 0 || index > 9) return null
  return { name, language, index }
}

function buttonByIndex(wait, index) {
  return (wait?.buttons || []).find((button) => button.index === index) || null
}

export function decideTemplateRoute(wait, reply) {
  if (!wait || !Array.isArray(wait.buttons)) return { action: 'ignore' }
  if (reply?.kind === 'timeout') return { action: 'route', handle: 'timeout' }

  if (reply?.kind === 'button') {
    if (!reply.contextId || reply.contextId !== wait.wamid) return { action: 'ignore' }
    const payload = typeof reply.payload === 'string' ? reply.payload.trim() : ''
    if (payload) {
      const parsed = parseQuickReplyPayload(payload)
      const button = parsed ? buttonByIndex(wait, parsed.index) : null
      const sameTemplate = parsed
        && parsed.name === wait.template_name
        && parsed.language === wait.template_language
      if (!sameTemplate || !button) return { action: 'route', handle: 'other' }
      return { action: 'route', handle: `button-${button.index}`, index: button.index }
    }
    const sameText = (wait.buttons || []).filter((button) => button.text === reply.text)
    if (sameText.length === 1) {
      return { action: 'route', handle: `button-${sameText[0].index}`, index: sameText[0].index }
    }
    return { action: 'route', handle: 'other' }
  }

  if (reply?.kind === 'text') {
    if (reply.contextId) {
      if (reply.contextId !== wait.wamid) return { action: 'ignore' }
      return { action: 'route', handle: 'other' }
    }
    return { action: 'other-if-unique' }
  }

  return { action: 'ignore' }
}

export function digits(value) {
  return typeof value === 'string' ? value.replace(/\D/g, '') : ''
}

export function leadMatches(executionLead, replyLead) {
  if (executionLead == null || replyLead == null || replyLead === '') return true
  return String(executionLead) === String(replyLead)
}

export function recipientMatches(waitRecipient, from) {
  const left = digits(waitRecipient)
  const right = digits(from)
  if (!left || !right) return false
  return left === right
}

export function rowMatchesTemplateScope(row, scope) {
  if (!row || row.company_id !== scope.companyId) return false
  if (!executionBelongsToRuntime(row.trigger_data)) return false
  const trigger = row.trigger_data || {}
  if (trigger.channel !== 'meta') return false
  if (String(trigger.conversation_id || '') !== String(scope.conversationId || '')) return false
  if (String(trigger.instance_id || '') !== String(scope.instanceId || '')) return false
  if (!leadMatches(row.lead_id ?? trigger.lead_id, scope.leadId)) return false
  const wait = row.variables?.[TEMPLATE_WAIT_MARKER]
  if (!wait) return false
  if (wait.instance_id && wait.instance_id !== scope.instanceId) return false
  if (wait.conversation_id && wait.conversation_id !== scope.conversationId) return false
  if (scope.kind !== 'timeout' && !recipientMatches(wait.recipient, scope.from)) return false
  return true
}

export function acceptsFreeText(wait, reply) {
  if (!wait || reply?.kind !== 'text' || reply.contextId) return false
  if (!reply.replay) return true
  const started = Date.parse(wait.send_started_at || '')
  const at = Date.parse(reply.providerTimestamp || '')
  if (Number.isNaN(started) || Number.isNaN(at)) return false
  return at >= started - REPLAY_SKEW_MS
}

export function templateWaitRoute(node, result) {
  const config = node?.data?.config
  if (
    node?.type !== 'message'
    || config?.provider !== 'meta'
    || config?.messageType !== 'template'
    || config?.awaitButtonReply !== true
  ) {
    return null
  }
  if (typeof result?.sourceHandle === 'string' && result.sourceHandle) {
    return { mode: 'handle', handle: result.sourceHandle }
  }
  return { mode: 'next' }
}

export function timeoutDate(value, unit, now = new Date()) {
  const amount = Number(value)
  const validAmount = Number.isInteger(amount) && amount >= 1 && amount <= 999
  const validUnit = unit === 'minutes' || unit === 'hours' || unit === 'days'
  const safe = validAmount ? amount : 24
  const timeoutUnit = validAmount && validUnit ? unit : 'hours'
  const next = new Date(now.getTime())
  if (timeoutUnit === 'minutes') next.setMinutes(next.getMinutes() + safe)
  else if (timeoutUnit === 'days') next.setDate(next.getDate() + safe)
  else next.setHours(next.getHours() + safe)
  return next
}
