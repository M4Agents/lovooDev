import {
  BACKOFF_SECONDS,
  MAX_RETRY_SECONDS,
  TERMINAL_BACKOFF_SECONDS,
} from './constants.js'

export function backoffSeconds(failureCount, random = Math.random) {
  const step = Math.min(Math.max(Number(failureCount) || 1, 1), BACKOFF_SECONDS.length)
  const base = BACKOFF_SECONDS[step - 1]
  const roll = Number(random())
  const jitter = Number.isFinite(roll) ? Math.floor(Math.min(Math.max(roll, 0), 0.999999) * 15) : 0
  return base + jitter
}

export function retryAfterSeconds(header, nowMs) {
  if (header == null) return null
  const trimmed = String(header).trim()
  if (!trimmed) return null
  if (/^\d+$/.test(trimmed)) return boundRetry(Number(trimmed))
  const parsed = Date.parse(trimmed)
  if (Number.isNaN(parsed)) return null
  return boundRetry(Math.ceil((parsed - nowMs) / 1000))
}

function boundRetry(seconds) {
  if (!Number.isFinite(seconds)) return null
  return Math.min(Math.max(Math.floor(seconds), 0), MAX_RETRY_SECONDS)
}

export function retryDelaySeconds({ code, failureCount, retryAfter, nowMs, random }) {
  if (code === 'http_429') {
    const headerDelay = retryAfterSeconds(retryAfter, nowMs)
    if (headerDelay != null) return headerDelay
  }
  if (code === 'invalid_token' || code === 'instance_not_found') {
    const roll = Number(random())
    const jitter = Number.isFinite(roll) ? Math.floor(Math.min(Math.max(roll, 0), 0.999999) * 15) : 0
    return TERMINAL_BACKOFF_SECONDS + jitter
  }
  return backoffSeconds((failureCount || 0) + 1, random)
}
