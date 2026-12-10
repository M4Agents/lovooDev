import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

const context = new AsyncLocalStorage()

const EVENTS = new Set(['messages', 'other', 'unknown'])
const DIRECTIONS = new Set(['inbound', 'outbound', 'unknown'])
const MESSAGE_CATEGORIES = new Set(['text', 'media', 'unknown'])
const STAGES = new Set([
  'request',
  'instance_lookup',
  'media',
  'rpc',
  'lead',
  'automation',
  'delay_response',
  'provider',
  'handler',
])
const RESULTS = new Set(['success', 'filtered', 'error'])
const TOKEN_COMPATIBILITY = new Set(['absent', 'match', 'mismatch', 'unknown_instance'])
const INSTANCE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const WEBHOOK_ERROR_CATEGORIES = new Set([
  'invalid_request',
  'instance_not_found',
  'rpc_failure',
  'admin_client_unavailable',
  'provider_request_failed',
  'unexpected_error',
])

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function createCorrelationId() {
  return randomUUID()
}

export function runWithWebhookContext(fn) {
  return context.run({ correlationId: createCorrelationId(), startedAt: Date.now() }, fn)
}

export function webhookElapsedMs() {
  const startedAt = context.getStore()?.startedAt
  if (typeof startedAt !== 'number') return undefined
  return Date.now() - startedAt
}

function allowedEnum(value, allowed) {
  return typeof value === 'string' && allowed.has(value) ? value : undefined
}

function finiteInteger(value, min, max) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : undefined
}

export function sanitizeWebhookLog(fields) {
  if (fields == null || typeof fields !== 'object' || Array.isArray(fields)) return {}

  const out = {}
  if (typeof fields.correlationId === 'string' && UUID_V4.test(fields.correlationId)) {
    out.correlationId = fields.correlationId
  }
  const eventType = allowedEnum(fields.eventType, EVENTS)
  if (eventType) out.eventType = eventType
  const direction = allowedEnum(fields.direction, DIRECTIONS)
  if (direction) out.direction = direction
  const messageCategory = allowedEnum(fields.messageCategory, MESSAGE_CATEGORIES)
  if (messageCategory) out.messageCategory = messageCategory
  const stage = allowedEnum(fields.stage, STAGES)
  if (stage) out.stage = stage
  const result = allowedEnum(fields.result, RESULTS)
  if (result) out.result = result
  const errorCategory = allowedEnum(fields.errorCategory, WEBHOOK_ERROR_CATEGORIES)
  if (errorCategory) out.errorCategory = errorCategory
  const httpStatus = finiteInteger(fields.httpStatus, 100, 599)
  if (httpStatus !== undefined) out.httpStatus = httpStatus
  const durationMs = finiteInteger(fields.durationMs, 0, 600000)
  if (durationMs !== undefined) out.durationMs = durationMs
  if (typeof fields.hasMedia === 'boolean') out.hasMedia = fields.hasMedia
  if (typeof fields.deduplicated === 'boolean') out.deduplicated = fields.deduplicated
  const tokenCompatibility = allowedEnum(fields.tokenCompatibility, TOKEN_COMPATIBILITY)
  if (tokenCompatibility) out.tokenCompatibility = tokenCompatibility
  if (typeof fields.instanceId === 'string' && INSTANCE_UUID.test(fields.instanceId)) {
    out.instanceId = fields.instanceId
  }
  return out
}

export function normalizeEventType(value) {
  if (value === 'messages') return 'messages'
  if (typeof value === 'string' && value.length > 0) return 'other'
  return 'unknown'
}

export function normalizeDirection(value) {
  return value === 'inbound' || value === 'outbound' ? value : 'unknown'
}

export function classifyKnownWebhookError(value) {
  return WEBHOOK_ERROR_CATEGORIES.has(value) ? value : 'unexpected_error'
}

export function logWebhook(level, fields) {
  try {
    const safe = sanitizeWebhookLog(fields)
    const correlationId = context.getStore()?.correlationId
    if (!safe.correlationId && typeof correlationId === 'string' && UUID_V4.test(correlationId)) {
      safe.correlationId = correlationId
    }
    const line = JSON.stringify(safe)
    if (level === 'error') console.error(line)
    else if (level === 'warn') console.warn(line)
    else console.info(line)
  } catch {
    try {
      console.error('{"errorCategory":"unexpected_error"}')
    } catch {
      // Falha de log não pode interromper o processamento da mensagem.
    }
  }
}

export function silenceWebhookLog() {}
