import { retryDelaySeconds } from './backoff.js'
import {
  CONCURRENCY,
  CRON_BATCH_LIMIT,
  HTTP_TIMEOUT_MS,
  MAX_DURATION_BUDGET_MS,
  RESERVATION_TTL_SECONDS,
  STATUS_URL,
  SUB_BATCH_SIZE,
} from './constants.js'
import { isProviderWideCode, classifyProviderResult } from './providerStatus.js'

export function canReserve(startedAt, nowMs) {
  return nowMs - startedAt <= MAX_DURATION_BUDGET_MS - RESERVATION_TTL_SECONDS * 1000
}

export function isUnavailableError(error) {
  const code = String(error?.code || '')
  const message = String(error?.message || '')
  return code === '42883'
    || code === '42P01'
    || code === 'PGRST202'
    || code === 'PGRST205'
    || /does not exist|could not find the function|schema cache/i.test(message)
}

function headerValue(response, name) {
  const headers = response?.headers
  if (!headers) return null
  if (typeof headers.get === 'function') return headers.get(name)
  return headers[name] ?? headers[String(name).toLowerCase()] ?? null
}

function emptyMetrics() {
  return {
    eligible: null,
    reserved: 0,
    checked: 0,
    status_changes: 0,
    failures: 0,
    timeouts: 0,
    discarded: 0,
    expired: 0,
    pending: null,
    lag_seconds: null,
    duration_ms: 0,
  }
}

async function mapPool(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0
  const lanes = Math.min(Math.max(limit, 1), items.length)
  async function lane() {
    while (cursor < items.length) {
      const current = cursor
      cursor += 1
      results[current] = await worker(items[current])
    }
  }
  await Promise.all(Array.from({ length: lanes }, () => lane()))
  return results
}

async function readProvider(row, fetchImpl) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS)
  try {
    const response = await fetchImpl(STATUS_URL, {
      method: 'GET',
      headers: {
        token: row.provider_token,
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
    })
    let body = null
    if (response?.ok) {
      try {
        body = await response.json()
      } catch {
        return { classification: { action: 'retry', code: 'invalid_response' }, retryAfter: null, httpOk: false }
      }
    }
    return {
      classification: classifyProviderResult({
        httpStatus: Number(response?.status) || 0,
        body,
      }),
      retryAfter: headerValue(response, 'retry-after'),
      httpOk: Boolean(response?.ok),
    }
  } catch (error) {
    if (error?.name === 'AbortError') {
      return { classification: { action: 'retry', code: 'timeout' }, retryAfter: null, httpOk: false }
    }
    return { classification: { action: 'retry', code: 'network' }, retryAfter: null, httpOk: false }
  } finally {
    clearTimeout(timer)
  }
}

function firstRow(data) {
  if (Array.isArray(data)) return data[0] || null
  return data || null
}

export async function runCentralSync({
  mode,
  companyId = null,
  fetchImpl,
  reserve,
  apply,
  stats,
  now = () => Date.now(),
  random = Math.random,
  concurrency = CONCURRENCY,
  onChecked,
}) {
  const startedAt = now()
  const metrics = emptyMetrics()
  const results = []
  let providerWideStop = false
  const batchLimit = mode === 'cron' ? CRON_BATCH_LIMIT : CRON_BATCH_LIMIT

  while (metrics.reserved < batchLimit && !providerWideStop) {
    if (!canReserve(startedAt, now())) break
    const slots = Math.min(SUB_BATCH_SIZE, batchLimit - metrics.reserved)
    const reserved = await reserve({
      p_limit: slots,
      p_ttl_seconds: RESERVATION_TTL_SECONDS,
      p_company_id: mode === 'manual' ? companyId : null,
    })
    if (reserved?.error) {
      return {
        unavailable: true,
        updatedCount: metrics.status_changes,
        results,
        metrics,
      }
    }
    const rows = Array.isArray(reserved?.data) ? reserved.data : []
    if (rows.length === 0) break

    const outcomes = await mapPool(rows, concurrency, async (row) => {
      metrics.reserved += 1
      try {
      if (mode === 'manual' && row.company_id !== companyId) {
        const applied = await apply({
          p_instance_id: row.instance_id,
          p_company_id: companyId,
          p_lock_token: row.lock_token,
          p_observed_status: null,
          p_error_code: null,
          p_retry_seconds: 30,
        })
        return { row, applied: firstRow(applied?.data), fetched: false, code: 'company_changed' }
      }
      if (typeof row.provider_token !== 'string' || row.provider_token.length === 0) {
        const applied = await apply({
          p_instance_id: row.instance_id,
          p_company_id: row.company_id,
          p_lock_token: row.lock_token,
          p_observed_status: null,
          p_error_code: 'invalid_token',
          p_retry_seconds: retryDelaySeconds({
            code: 'invalid_token',
            failureCount: 0,
            nowMs: now(),
            random,
          }),
        })
        return { row, applied: firstRow(applied?.data), fetched: false, code: 'invalid_token' }
      }

      const reading = await readProvider(row, fetchImpl)
      metrics.checked += 1
      const code = reading.classification.code || null
      const observed = reading.classification.action === 'status' ? reading.classification.status : null
      const delay = observed
        ? 300
        : retryDelaySeconds({
          code,
          failureCount: row.failure_count || 0,
          retryAfter: reading.retryAfter,
          nowMs: now(),
          random,
        })
      const applied = await apply({
        p_instance_id: row.instance_id,
        p_company_id: row.company_id,
        p_lock_token: row.lock_token,
        p_observed_status: observed,
        p_error_code: code,
        p_retry_seconds: delay,
      })
      if (applied?.error) throw new Error('apply_failed')
      if (reading.httpOk && onChecked) {
        try {
          await onChecked({
            id: row.instance_id,
            company_id: row.company_id,
            instance_name: row.instance_name,
            provider_token: row.provider_token,
            status: row.instance_status,
          })
        } catch {
          metrics.failures += 1
        }
      }
      return { row, applied: firstRow(applied?.data), fetched: true, code, observed }
      } catch {
        try {
          const diagnosed = await apply({
            p_instance_id: row.instance_id,
            p_company_id: row.company_id,
            p_lock_token: row.lock_token,
            p_observed_status: null,
            p_error_code: 'worker_failed',
            p_retry_seconds: retryDelaySeconds({
              code: 'network',
              failureCount: row.failure_count || 0,
              nowMs: now(),
              random,
            }),
          })
          if (diagnosed?.error) {
            return { row, applied: null, fetched: false, code: 'worker_failed' }
          }
          return {
            row,
            applied: firstRow(diagnosed?.data),
            fetched: false,
            code: 'worker_failed',
          }
        } catch {
          return { row, applied: null, fetched: false, code: 'worker_failed' }
        }
      }
    })

    for (const outcome of outcomes) {
      const resultCode = outcome.applied?.result_code || outcome.code
      const changed = outcome.applied?.status_changed === true
      if (changed) metrics.status_changes += 1
      if (resultCode === 'expired_lock') metrics.expired += 1
      else if (['company_changed', 'credential_changed', 'instance_changed', 'deleted', 'provider_mismatch', 'lock_mismatch', 'not_found'].includes(resultCode)) {
        metrics.discarded += 1
      } else if (!changed && resultCode !== 'unchanged') metrics.failures += 1
      if (outcome.code === 'timeout') metrics.timeouts += 1
      results.push({
        instance_name: outcome.row.instance_name,
        success: resultCode === 'applied' || resultCode === 'unchanged',
        old_status: changed ? outcome.row.instance_status : undefined,
        new_status: changed ? outcome.observed : undefined,
        status: resultCode === 'unchanged' && outcome.row.instance_status === 'connected'
          ? 'still_connected'
          : undefined,
        error: resultCode === 'applied' || resultCode === 'unchanged' ? undefined : 'Falha temporária',
      })
    }

    if (mode === 'cron' && outcomes.length > 0 && outcomes.every((item) => isProviderWideCode(item.code))) {
      providerWideStop = true
    }
    if (rows.length < slots) break
  }

  if (stats) {
    try {
      const queue = await stats()
      const row = firstRow(queue?.data)
      if (row) {
        metrics.eligible = row.eligible ?? null
        metrics.pending = row.pending ?? null
        metrics.lag_seconds = row.lag_seconds ?? null
      }
    } catch {
      // A fila segue observável na próxima execução.
    }
  }

  metrics.duration_ms = Math.max(0, now() - startedAt)
  return {
    unavailable: false,
    updatedCount: metrics.status_changes,
    results,
    metrics,
  }
}
