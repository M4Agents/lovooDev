export const STALE_AFTER_MS = 10 * 60 * 1000
export const SYNC_FRESHNESS_COLUMNS = 'instance_id, company_id, last_success_at, last_attempt_at, locked_until'

function millis(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function describeSyncFreshness(row, nowMs) {
  const successAt = millis(row?.last_success_at)
  const attemptAt = millis(row?.last_attempt_at)
  const lockedUntil = millis(row?.locked_until)
  const checking = lockedUntil != null && lockedUntil > nowMs
  const successAge = successAt == null ? null : nowMs - successAt
  const attemptAge = attemptAt == null ? null : nowMs - attemptAt
  const stale = !checking && (
    (successAge != null && successAge > STALE_AFTER_MS)
    || (successAge == null && attemptAge != null && attemptAge > STALE_AFTER_MS)
  )
  return {
    instanceId: row?.instance_id,
    lastSuccessAt: successAt == null ? null : new Date(successAt).toISOString(),
    checking,
    stale,
  }
}
