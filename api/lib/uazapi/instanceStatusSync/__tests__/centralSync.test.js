import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { backoffSeconds, retryAfterSeconds, retryDelaySeconds } from '../backoff.js'
import { canReserve, runCentralSync } from '../engine.js'
import { isEngineEligible } from '../eligibility.js'
import { manualEngineEnabled, syncEngineDecision } from '../gates.js'
import { classifyProviderResult } from '../providerStatus.js'
import { handleSyncWhatsappStatus } from '../../../../sync-whatsapp-status.js'

const COMPANY_A = '11111111-1111-4111-8111-111111111111'
const COMPANY_B = '22222222-2222-4222-8222-222222222222'
const TOKEN_A = 'token-empresa-a'
const TOKEN_B = 'token-empresa-b'

function hashToken(token) {
  return `md5:${token || ''}`
}

function createSyncModel(rows) {
  let now = 1_000_000
  const instances = new Map(rows.map((row) => [row.id, { connected_at: row.connected_at ?? null, ...row }]))
  const states = new Map()
  for (const row of rows) {
    if (row.deleted_at != null) continue
    states.set(row.id, {
      company_id: row.company_id,
      next_check_at: row.next_check_at ?? 0,
      locked_until: null,
      lock_token: null,
      failure_count: row.failure_count || 0,
      reserved_status: null,
      reserved_token_hash: null,
      last_error_code: null,
    })
  }
  const mainWrites = []

  function release(state) {
    state.lock_token = null
    state.locked_until = null
    state.reserved_status = null
    state.reserved_token_hash = null
  }

  function reserve({ p_limit, p_ttl_seconds, p_company_id }) {
    const picked = []
    const companies = []
    const limit = Math.min(Math.max(p_limit, 1), 10)
    const ttl = p_ttl_seconds * 1000
    for (const pass of [1, 2]) {
      while (picked.length < limit) {
        const candidates = [...states.entries()].filter(([id, state]) => {
          const row = instances.get(id)
          if (!row || row.deleted_at != null) return false
          if (row.provider_type !== 'uazapi' || !row.provider_token) return false
          if (!['connected', 'disconnected', 'connecting'].includes(row.status)) return false
          if (state.company_id !== row.company_id) return false
          if (p_company_id && state.company_id !== p_company_id) return false
          if (state.next_check_at > now) return false
          if (state.locked_until != null && state.locked_until > now) return false
          if (pass === 1 && companies.includes(state.company_id)) return false
          return true
        }).sort((left, right) => (
          left[1].next_check_at - right[1].next_check_at
          || left[1].company_id.localeCompare(right[1].company_id)
          || left[0].localeCompare(right[0])
        ))
        if (candidates.length === 0) break
        const [id, state] = candidates[0]
        const row = instances.get(id)
        if (state.lock_token != null && (state.locked_until == null || state.locked_until <= now)) {
          const steps = [30, 60, 120, 240, 900]
          const failures = state.failure_count || 0
          const terminal = state.last_error_code === 'invalid_token' || state.last_error_code === 'instance_not_found'
          state.failure_count = failures + 1
          if (!terminal) state.last_error_code = 'abandoned_reservation'
          state.next_check_at = now + ((terminal ? 900 : steps[Math.min(failures, steps.length - 1)]) * 1000)
          release(state)
          continue
        }
        state.lock_token = `lock-${id}-${picked.length}`
        state.locked_until = now + ttl
        state.reserved_status = row.status
        state.reserved_token_hash = hashToken(row.provider_token)
        if (pass === 1) companies.push(state.company_id)
        picked.push({
          instance_id: id,
          company_id: state.company_id,
          lock_token: state.lock_token,
          instance_status: row.status,
          instance_name: row.instance_name,
          provider_token: row.provider_token,
          failure_count: state.failure_count,
        })
      }
    }
    return { data: picked, error: null }
  }

  function apply(args) {
    const state = states.get(args.p_instance_id)
    const row = instances.get(args.p_instance_id)
    const done = (result_code, status_changed = false) => ({ data: [{ result_code, status_changed }], error: null })
    if (!state) return done('not_found')
    if (state.lock_token !== args.p_lock_token) return done('lock_mismatch')
    if (state.locked_until == null || state.locked_until <= now) {
      release(state)
      state.last_error_code = 'expired_lock'
      state.next_check_at = now + 30_000
      return done('expired_lock')
    }
    if (!row) {
      release(state)
      return done('not_found')
    }
    if (state.company_id !== args.p_company_id || row.company_id !== args.p_company_id) {
      release(state)
      state.next_check_at = now
      return done('company_changed')
    }
    if (row.deleted_at != null) {
      release(state)
      return done('deleted')
    }
    if (row.provider_type !== 'uazapi') {
      release(state)
      return done('provider_mismatch')
    }
    if (state.reserved_token_hash !== hashToken(row.provider_token)) {
      release(state)
      state.next_check_at = now
      return done('credential_changed')
    }
    if (row.status !== state.reserved_status) {
      release(state)
      state.next_check_at = now
      return done('instance_changed')
    }
    let observed = args.p_observed_status
    if (observed && observed !== 'connected' && observed !== 'disconnected') observed = null
    if (!observed) {
      state.failure_count += 1
      state.last_error_code = args.p_error_code
      state.next_check_at = now + (args.p_retry_seconds * 1000)
      release(state)
      return done('retry')
    }
    if (observed === row.status) {
      state.failure_count = 0
      state.last_error_code = null
      state.next_check_at = now + 300_000
      release(state)
      return done('unchanged')
    }
    const previousConnectedAt = row.connected_at
    if (observed === 'connected') row.connected_at = now
    row.status = observed
    mainWrites.push({ id: row.id, status: observed, connected_at: row.connected_at, previousConnectedAt })
    state.failure_count = 0
    state.next_check_at = now + 300_000
    release(state)
    return done('applied', true)
  }

  return {
    instances,
    states,
    mainWrites,
    reserve,
    apply,
    now: () => now,
    setNow(value) { now = value },
    stats: async () => ({ data: [{ eligible: states.size, pending: 0, lag_seconds: 0 }], error: null }),
  }
}

function row(id, companyId, patch = {}) {
  return {
    id,
    company_id: companyId,
    instance_name: id.slice(0, 8),
    status: 'connected',
    provider_type: 'uazapi',
    provider_token: companyId === COMPANY_A ? TOKEN_A : TOKEN_B,
    deleted_at: null,
    connected_at: 10,
    ...patch,
  }
}

function providerFetch(body, status = 200, headers = {}) {
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name] ?? null },
    json: async () => body,
  })
}

describe('travas do motor', () => {
  it('permanece desligado sem a variável, com valor inválido ou sem o cron de produção', () => {
    expect(syncEngineDecision({}).run).toBe(false)
    expect(syncEngineDecision({ UAZAPI_STATUS_SYNC_ENABLED: 'yes', CRON_ENABLED: 'true', CRON_SECRET: 's', VERCEL_ENV: 'production' }).reason).toBe('disabled')
    expect(syncEngineDecision({ UAZAPI_STATUS_SYNC_ENABLED: 'true', CRON_SECRET: 's', VERCEL_ENV: 'production' }).reason).toBe('cron_disabled')
    expect(syncEngineDecision({ UAZAPI_STATUS_SYNC_ENABLED: 'true', CRON_ENABLED: 'true', VERCEL_ENV: 'production' }).reason).toBe('missing_secret')
    expect(syncEngineDecision({ UAZAPI_STATUS_SYNC_ENABLED: 'true', CRON_ENABLED: 'true', CRON_SECRET: 's', VERCEL_ENV: 'preview' }).reason).toBe('environment')
    const production = {
      UAZAPI_STATUS_SYNC_ENABLED: 'true',
      CRON_ENABLED: 'true',
      CRON_SECRET: 's',
      VERCEL_ENV: 'production',
      VERCEL_GIT_REPO_OWNER: 'M4Agents',
      VERCEL_GIT_REPO_SLUG: 'loovocrm',
    }
    expect(syncEngineDecision(production).run).toBe(true)
    expect(syncEngineDecision({ ...production, VERCEL_GIT_REPO_SLUG: 'lovooDev' }).reason).toBe('project')
    expect(syncEngineDecision({ ...production, VERCEL_GIT_REPO_OWNER: 'other' }).reason).toBe('project')
    expect(syncEngineDecision({ ...production, VERCEL_GIT_REPO_SLUG: undefined, VERCEL_GIT_REPO_OWNER: undefined }).reason).toBe('project')
    expect(manualEngineEnabled({})).toBe(false)
    expect(manualEngineEnabled({ UAZAPI_STATUS_SYNC_ENABLED: 'true' })).toBe(true)
  })

  it('não reserva quando o orçamento não cobre o prazo da reserva', () => {
    expect(canReserve(0, 0)).toBe(true)
    expect(canReserve(0, 20_000)).toBe(false)
  })
})

describe('classificação e backoff com mocks', () => {
  it('só aceita connected explícito e não trata falha transitória como desconexão', () => {
    expect(classifyProviderResult({ httpStatus: 200, body: { status: { connected: false } } }).status).toBe('disconnected')
    expect(classifyProviderResult({ httpStatus: 200, body: { status: { connected: true } } }).status).toBe('connected')
    expect(classifyProviderResult({ httpStatus: 200, body: {} }).code).toBe('invalid_response')
    expect(classifyProviderResult({ httpStatus: 500 }).code).toBe('http_500')
    expect(classifyProviderResult({ httpStatus: 429 }).code).toBe('http_429')
    expect(classifyProviderResult({ httpStatus: 401 }).code).toBe('invalid_token')
    expect(classifyProviderResult({ httpStatus: 404 }).code).toBe('instance_not_found')
    expect(classifyProviderResult({ timedOut: true }).code).toBe('timeout')
    expect(classifyProviderResult({ network: true }).code).toBe('network')
  })

  it('avança 30s, 1min, 2min, 4min e 15min, e o Retry-After passa do teto interno', () => {
    expect(backoffSeconds(1, () => 0)).toBe(30)
    expect(backoffSeconds(2, () => 0)).toBe(60)
    expect(backoffSeconds(3, () => 0)).toBe(120)
    expect(backoffSeconds(4, () => 0)).toBe(240)
    expect(backoffSeconds(5, () => 0)).toBe(900)
    expect(backoffSeconds(9, () => 0)).toBe(900)
    expect(retryAfterSeconds('1800', 0)).toBe(1800)
    expect(retryDelaySeconds({
      code: 'http_429',
      failureCount: 4,
      retryAfter: '1800',
      nowMs: 0,
      random: () => 0,
    })).toBe(1800)
    expect(retryDelaySeconds({
      code: 'http_429',
      failureCount: 1,
      retryAfter: String(10 * 24 * 60 * 60),
      nowMs: 0,
      random: () => 0,
    })).toBe(10 * 24 * 60 * 60)
  })
})

describe('modelo em memória do contrato, sem PostgreSQL', () => {
  it('distribui a reserva entre empresas e ignora Meta, excluída, sem token e qr_pending', () => {
    const model = createSyncModel([
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', COMPANY_A, { next_check_at: 1, provider_token: 'a1' }),
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', COMPANY_A, { next_check_at: 2, provider_token: 'a2' }),
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', COMPANY_A, { next_check_at: 3, provider_token: 'a3' }),
      row('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', COMPANY_B, { next_check_at: 4, provider_token: 'b1' }),
      row('cccccccc-cccc-4ccc-8ccc-ccccccccccc1', COMPANY_A, { provider_type: 'meta', provider_token: 'meta' }),
      row('dddddddd-dddd-4ddd-8ddd-ddddddddddd1', COMPANY_A, { deleted_at: '2026-12-14', provider_token: 'gone' }),
      row('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', COMPANY_A, { provider_token: '' }),
      row('ffffffff-ffff-4fff-8fff-fffffffffff1', COMPANY_A, { status: 'qr_pending', provider_token: 'qr' }),
    ])
    const first = model.reserve({ p_limit: 4, p_ttl_seconds: 12, p_company_id: null })
    expect(first.data.map((item) => item.instance_id)).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
    ])
    const second = model.reserve({ p_limit: 4, p_ttl_seconds: 12, p_company_id: null })
    expect(second.data).toEqual([])
    expect(isEngineEligible({ provider_type: 'meta', status: 'connected', provider_token: 'x', deleted_at: null })).toBe(false)
  })
})

describe('motor com reserva simulada', () => {
  it('desconecta e reconecta só com estado explícito, sem reescrever status igual', async () => {
    const connected = createSyncModel([
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', COMPANY_A, { connected_at: 10 }),
    ])
    const same = await runCentralSync({
      mode: 'cron',
      fetchImpl: providerFetch({ status: { connected: true } }),
      reserve: connected.reserve,
      apply: connected.apply,
      stats: connected.stats,
      now: connected.now,
      random: () => 0,
    })
    expect(same.updatedCount).toBe(0)
    expect(connected.mainWrites).toHaveLength(0)
    expect(connected.instances.get('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1').connected_at).toBe(10)

    const disconnecting = createSyncModel([
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', COMPANY_A, { connected_at: 10 }),
    ])
    const down = await runCentralSync({
      mode: 'cron',
      fetchImpl: providerFetch({ status: { connected: false } }),
      reserve: disconnecting.reserve,
      apply: disconnecting.apply,
      now: disconnecting.now,
      random: () => 0,
    })
    expect(down.updatedCount).toBe(1)
    expect(disconnecting.instances.get('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1').status).toBe('disconnected')
    expect(disconnecting.instances.get('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1').connected_at).toBe(10)

    const reconnecting = createSyncModel([
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', COMPANY_A, { status: 'disconnected', connected_at: 10 }),
    ])
    const up = await runCentralSync({
      mode: 'cron',
      fetchImpl: providerFetch({ status: { connected: true } }),
      reserve: reconnecting.reserve,
      apply: reconnecting.apply,
      now: reconnecting.now,
      random: () => 0,
    })
    expect(up.updatedCount).toBe(1)
    expect(reconnecting.instances.get('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1').status).toBe('connected')
    expect(reconnecting.instances.get('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1').connected_at).not.toBe(10)
  })

  it('descarta resposta tardia, troca de empresa, troca de token, QR e exclusão', async () => {
    const scenarios = [
      {
        name: 'expired',
        mutate(model) { model.setNow(model.now() + 60_000) },
        code: 'expired_lock',
      },
      {
        name: 'company',
        mutate(model, id) { model.instances.get(id).company_id = COMPANY_B },
        code: 'company_changed',
      },
      {
        name: 'token',
        mutate(model, id) { model.instances.get(id).provider_token = 'token-novo' },
        code: 'credential_changed',
      },
      {
        name: 'qr',
        mutate(model, id) { model.instances.get(id).status = 'connected' },
        code: 'instance_changed',
        initial: { status: 'disconnected' },
        body: { status: { connected: false } },
      },
      {
        name: 'deleted',
        mutate(model, id) { model.instances.get(id).deleted_at = '2026-12-14' },
        code: 'deleted',
      },
    ]

    for (const scenario of scenarios) {
      const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
      const model = createSyncModel([row(id, COMPANY_A, scenario.initial || {})])
      const outcome = await runCentralSync({
        mode: 'cron',
        fetchImpl: async () => {
          scenario.mutate(model, id)
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            json: async () => scenario.body || { status: { connected: false } },
          }
        },
        reserve: model.reserve,
        apply: model.apply,
        now: model.now,
        random: () => 0,
      })
      expect(model.mainWrites, scenario.name).toHaveLength(0)
      expect(outcome.metrics.expired + outcome.metrics.discarded, scenario.name).toBe(1)
      const kept = scenario.name === 'qr' ? 'connected' : (scenario.initial?.status || 'connected')
      expect(model.instances.get(id).status, scenario.name).toBe(kept)
    }
  })

  it('isola timeout, HTTP 500, resposta inválida e 429 sem parar o outro item do lote', async () => {
    const model = createSyncModel([
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', COMPANY_A, { provider_token: 'a1', failure_count: 0 }),
      row('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', COMPANY_B, { provider_token: 'b1', failure_count: 3 }),
    ])
    let calls = 0
    const outcome = await runCentralSync({
      mode: 'cron',
      fetchImpl: async (_url, options) => {
        calls += 1
        if (options.headers.token === 'a1') {
          return { ok: false, status: 500, headers: { get: () => null }, json: async () => ({}) }
        }
        return {
          ok: false,
          status: 429,
          headers: { get: (name) => (name === 'retry-after' ? '1800' : null) },
          json: async () => ({ token: TOKEN_B }),
        }
      },
      reserve: model.reserve,
      apply: model.apply,
      now: model.now,
      random: () => 0,
    })
    expect(calls).toBe(2)
    expect(outcome.updatedCount).toBe(0)
    expect(model.mainWrites).toHaveLength(0)
    expect(model.states.get('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1').failure_count).toBe(1)
    expect(model.states.get('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1').last_error_code).toBe('http_429')
    expect(model.states.get('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1').next_check_at - model.now()).toBe(1_800_000)
    expect(JSON.stringify(outcome)).not.toContain(TOKEN_B)
  })

  it('para o cron quando o provedor falha para o sublote inteiro e respeita concorrência e orçamento', async () => {
    const ids = ['1', '2', '3', '4', '5', '6'].map((suffix) => `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${suffix}`)
    const model = createSyncModel(ids.map((id, index) => row(id, index % 2 === 0 ? COMPANY_A : COMPANY_B, {
      provider_token: `t-${id}`,
      next_check_at: index,
    })))
    let reserves = 0
    const reserve = (args) => {
      reserves += 1
      return model.reserve(args)
    }
    await runCentralSync({
      mode: 'cron',
      fetchImpl: async () => {
        throw Object.assign(new Error('abort'), { name: 'AbortError' })
      },
      reserve,
      apply: model.apply,
      now: model.now,
      random: () => 0,
    })
    expect(reserves).toBe(1)
    expect(model.mainWrites).toHaveLength(0)

    let inFlight = 0
    let maxInFlight = 0
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const limited = createSyncModel([
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', COMPANY_A, { provider_token: '1' }),
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', COMPANY_A, { provider_token: '2' }),
      row('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', COMPANY_B, { provider_token: '3' }),
      row('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', COMPANY_B, { provider_token: '4' }),
    ])
    const running = runCentralSync({
      mode: 'manual',
      companyId: COMPANY_A,
      concurrency: 2,
      fetchImpl: async () => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await gate
        inFlight -= 1
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ status: { connected: true } }) }
      },
      reserve: (args) => {
        expect(args.p_company_id).toBe(COMPANY_A)
        return limited.reserve(args)
      },
      apply: limited.apply,
      now: limited.now,
      random: () => 0,
    })
    await vi.waitFor(() => expect(maxInFlight).toBe(2))
    release()
    await running
    expect(maxInFlight).toBe(2)

    const clock = { value: 0 }
    let reserveCalls = 0
    const budgeted = createSyncModel(ids.map((id) => row(id, COMPANY_A, { provider_token: id })))
    await runCentralSync({
      mode: 'cron',
      fetchImpl: async () => {
        clock.value = 30_000
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ status: { connected: true } }) }
      },
      reserve: (args) => {
        reserveCalls += 1
        return budgeted.reserve(args)
      },
      apply: budgeted.apply,
      now: () => clock.value,
      random: () => 0,
    })
    expect(reserveCalls).toBe(1)
  })

  it('não consulta o provedor quando a reserva falha e não aceita instância de outra empresa na atualização manual', async () => {
    const fetches = []
    const missing = await runCentralSync({
      mode: 'cron',
      fetchImpl: async (url) => { fetches.push(url); return { ok: true, status: 200, json: async () => ({}) } },
      reserve: async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }),
      apply: async () => ({ data: [], error: null }),
      now: () => 0,
      random: () => 0,
    })
    expect(missing.unavailable).toBe(true)
    expect(fetches).toHaveLength(0)

    const foreignFetches = []
    await runCentralSync({
      mode: 'manual',
      companyId: COMPANY_A,
      fetchImpl: async (_url, options) => {
        foreignFetches.push(options.headers.token)
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ status: { connected: true } }) }
      },
      reserve: async () => ({
        data: [{
          instance_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
          company_id: COMPANY_B,
          lock_token: 'lock',
          instance_status: 'connected',
          provider_token: TOKEN_B,
          failure_count: 0,
        }],
        error: null,
      }),
      apply: async (args) => {
        expect(args.p_company_id).toBe(COMPANY_A)
        expect(args.p_observed_status).toBeNull()
        return { data: [{ result_code: 'company_changed', status_changed: false }], error: null }
      },
      now: () => 0,
      random: () => 0,
    })
    expect(foreignFetches).toHaveLength(0)
  })
})

describe('atualização manual respeita backoff', () => {
  it('espera o intervalo após sucesso, o Retry-After e a reserva da outra aba', () => {
    const model = createSyncModel([
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', COMPANY_A),
    ])
    const first = model.reserve({ p_limit: 1, p_ttl_seconds: 12, p_company_id: COMPANY_A })
    const secondTab = model.reserve({ p_limit: 1, p_ttl_seconds: 12, p_company_id: COMPANY_A })
    expect(first.data).toHaveLength(1)
    expect(secondTab.data).toHaveLength(0)
    model.apply({
      p_instance_id: first.data[0].instance_id,
      p_company_id: COMPANY_A,
      p_lock_token: first.data[0].lock_token,
      p_observed_status: 'connected',
      p_error_code: null,
      p_retry_seconds: 30,
    })
    expect(model.reserve({ p_limit: 1, p_ttl_seconds: 12, p_company_id: COMPANY_A }).data).toHaveLength(0)
    model.setNow(model.now() + 59_000)
    expect(model.reserve({ p_limit: 1, p_ttl_seconds: 12, p_company_id: COMPANY_A }).data).toHaveLength(0)
    model.setNow(model.now() + 300_000)
    const renewed = model.reserve({ p_limit: 1, p_ttl_seconds: 12, p_company_id: COMPANY_A })
    expect(renewed.data).toHaveLength(1)
    model.apply({
      p_instance_id: renewed.data[0].instance_id,
      p_company_id: COMPANY_A,
      p_lock_token: renewed.data[0].lock_token,
      p_observed_status: null,
      p_error_code: 'http_429',
      p_retry_seconds: 864_000,
    })
    model.setNow(model.now() + 120_000)
    expect(model.reserve({ p_limit: 1, p_ttl_seconds: 12, p_company_id: COMPANY_A }).data).toHaveLength(0)
  })
})

describe('gravação de cada resultado sem esperar o lote', () => {
  it('grava o resultado rápido enquanto outra verificação ainda está no HTTP', async () => {
    const model = createSyncModel([
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', COMPANY_A, { provider_token: 'fast' }),
      row('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', COMPANY_B, { provider_token: 'slow' }),
    ])
    let slowFinished = false
    let appliedWhileSlowOpen = false
    let releaseSlow
    const slowGate = new Promise((resolve) => { releaseSlow = resolve })
    const running = runCentralSync({
      mode: 'cron',
      concurrency: 2,
      fetchImpl: async (_url, options) => {
        if (options.headers.token === 'slow') {
          await slowGate
          slowFinished = true
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ status: { connected: false } }),
        }
      },
      reserve: model.reserve,
      apply: async (args) => {
        if (!slowFinished) appliedWhileSlowOpen = true
        return model.apply(args)
      },
      now: model.now,
      random: () => 0,
    })
    await vi.waitFor(() => expect(appliedWhileSlowOpen).toBe(true))
    releaseSlow()
    await running
  })
})

describe('reserva abandonada', () => {
  it('grava worker_failed quando a conclusão da reserva falha', async () => {
    const calls = []
    const outcome = await runCentralSync({
      mode: 'cron',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ status: { connected: true } }),
      }),
      reserve: async () => ({
        data: [{
          instance_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
          company_id: COMPANY_A,
          lock_token: 'lock',
          instance_status: 'connected',
          instance_name: 'Comercial',
          provider_token: TOKEN_A,
          failure_count: 0,
        }],
        error: null,
      }),
      apply: async (args) => {
        calls.push(args.p_error_code)
        if (calls.length === 1) return { data: null, error: { code: '57014' } }
        expect(args.p_observed_status).toBeNull()
        expect(args.p_retry_seconds).toBe(30)
        return { data: [{ result_code: 'retry', status_changed: false }], error: null }
      },
      now: () => 0,
      random: () => 0,
    })
    expect(calls).toEqual([null, 'worker_failed'])
    expect(outcome.updatedCount).toBe(0)
    expect(JSON.stringify(outcome)).not.toContain(TOKEN_A)
  })

  it('não reserva de novo uma trava expirada e aplica backoff', () => {
    const model = createSyncModel([
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', COMPANY_A, { instance_name: 'presa' }),
      row('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', COMPANY_B, { instance_name: 'livre' }),
    ])
    const first = model.reserve({ p_limit: 1, p_ttl_seconds: 12, p_company_id: null })
    expect(first.data).toHaveLength(1)
    const stuckId = first.data[0].instance_id
    model.states.get(stuckId).locked_until = model.now() - 1000
    const next = model.reserve({ p_limit: 1, p_ttl_seconds: 12, p_company_id: null })
    expect(next.data).toHaveLength(1)
    expect(next.data[0].instance_id).not.toBe(stuckId)
    const stuck = model.states.get(stuckId)
    expect(stuck.lock_token).toBeNull()
    expect(stuck.last_error_code).toBe('abandoned_reservation')
    expect(stuck.failure_count).toBe(1)
    expect(stuck.next_check_at).toBe(model.now() + 30_000)
    expect(model.instances.get(stuckId).status).toBe('connected')
  })

  it('preserva invalid_token quando a reserva seguinte expira sem conclusão', () => {
    const model = createSyncModel([
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', COMPANY_A),
    ])
    const state = model.states.get('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1')
    state.last_error_code = 'invalid_token'
    state.failure_count = 4
    state.lock_token = 'lock-antigo'
    state.locked_until = model.now() - 1000
    const next = model.reserve({ p_limit: 1, p_ttl_seconds: 12, p_company_id: null })
    expect(next.data).toHaveLength(0)
    expect(state.last_error_code).toBe('invalid_token')
    expect(state.failure_count).toBe(5)
    expect(state.lock_token).toBeNull()
    expect(state.next_check_at).toBe(model.now() + 900_000)
    expect(model.instances.get('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1').status).toBe('connected')
  })
})

describe('resposta inválida no motor simulado', () => {
  it('não desconecta quando o JSON do provedor não pode ser lido', async () => {
    const model = createSyncModel([
      row('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', COMPANY_A),
    ])
    const outcome = await runCentralSync({
      mode: 'cron',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => { throw new Error('bad json') },
      }),
      reserve: model.reserve,
      apply: model.apply,
      now: model.now,
      random: () => 0,
    })
    expect(outcome.updatedCount).toBe(0)
    expect(model.mainWrites).toHaveLength(0)
    expect(model.states.get('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1').last_error_code).toBe('invalid_response')
  })
})

describe('endpoint com a flag ligada, ainda em mock', () => {
  function response() {
    return {
      statusCode: 0,
      body: null,
      headers: {},
      setHeader() {},
      status(code) { this.statusCode = code; return this },
      json(body) { this.body = body },
      end() {},
    }
  }

  const enabled = {
    UAZAPI_STATUS_SYNC_ENABLED: 'true',
    CRON_ENABLED: 'true',
    CRON_SECRET: 'cron-secret-value',
    VERCEL_ENV: 'production',
    VERCEL_GIT_REPO_OWNER: 'M4Agents',
    VERCEL_GIT_REPO_SLUG: 'loovocrm',
    SUPABASE_ANON_KEY: 'anon-test-key',
  }

  it('não varre em ambiente não autorizado e não depende da tabela nova', async () => {
    let admin = false
    const res = response()
    await handleSyncWhatsappStatus({
      method: 'GET',
      headers: { authorization: 'Bearer cron-secret-value' },
      query: {},
    }, res, {
      env: { ...enabled, VERCEL_ENV: 'preview' },
      createAdmin() { admin = true },
      fetchImpl: async () => { throw new Error('não deveria consultar') },
    })
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ success: true, mode: 'cron', scan: 'disabled', reason: 'environment' })
    expect(admin).toBe(false)
  })

  it('não varre o projeto DEV mesmo quando a Vercel chama o ambiente de production', async () => {
    let admin = false
    const res = response()
    await handleSyncWhatsappStatus({
      method: 'GET',
      headers: { authorization: 'Bearer cron-secret-value' },
      query: {},
    }, res, {
      env: { ...enabled, VERCEL_GIT_REPO_SLUG: 'lovooDev' },
      createAdmin() { admin = true },
      fetchImpl: async () => { throw new Error('não deveria consultar') },
    })
    expect(res.statusCode).toBe(200)
    expect(res.body.reason).toBe('project')
    expect(admin).toBe(false)
  })

  it('completa o cron autorizado sem devolver credencial', async () => {
    const logs = []
    vi.spyOn(console, 'info').mockImplementation((line) => logs.push(String(line)))
    const res = response()
    const rpcCalls = []
    await handleSyncWhatsappStatus({
      method: 'GET',
      headers: { authorization: 'Bearer cron-secret-value' },
      query: { company_id: COMPANY_A },
    }, res, {
      env: enabled,
      createAdmin: () => ({ rpc() { return { data: [], error: null } } }),
      rpc: async (fn, args) => {
        rpcCalls.push({ fn, args })
        if (fn === 'reserve_whatsapp_instance_sync') {
          return {
            data: [{
              instance_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
              company_id: COMPANY_A,
              lock_token: 'lock-1',
              instance_status: 'connected',
              instance_name: 'Comercial',
              provider_token: TOKEN_A,
              failure_count: 0,
            }],
            error: null,
          }
        }
        if (fn === 'apply_whatsapp_instance_sync_result') {
          expect(args.p_observed_status).toBe('disconnected')
          return { data: [{ result_code: 'applied', status_changed: true }], error: null }
        }
        return { data: [{ eligible: 2, pending: 1, lag_seconds: 20 }], error: null }
      },
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ status: { connected: false }, token: TOKEN_A }),
      }),
      now: () => 0,
      random: () => 0,
    })
    expect(res.statusCode).toBe(200)
    expect(res.body.scan).toBe('completed')
    expect(res.body.metrics.status_changes).toBe(1)
    expect(JSON.stringify(res.body)).not.toContain(TOKEN_A)
    expect(logs.join('\n')).not.toContain(TOKEN_A)
    expect(rpcCalls[0].args.p_company_id).toBeNull()
  })
})

describe('contrato da migration, sem executar no banco', () => {
  const sql = readFileSync(
    new URL('../../../../../supabase/migrations/20261214201837_whatsapp_instance_sync_state.sql', import.meta.url),
    'utf8',
  )

  it('exige reserva curta, integridade e revogação de anon e authenticated', () => {
    expect(sql).toContain('FOR UPDATE SKIP LOCKED')
    expect(sql).toContain("SET LOCAL lock_timeout = '3s'")
    expect(sql).toContain("SET LOCAL statement_timeout = '30s'")
    expect(sql).not.toMatch(/p_company_id IS NOT NULL\s+OR s\.next_check_at/)
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY')
    expect(sql).toContain('FORCE ROW LEVEL SECURITY')
    expect(sql).toContain('REVOKE ALL ON TABLE public.whatsapp_instance_sync_state FROM PUBLIC')
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.reserve_whatsapp_instance_sync(integer, integer, uuid) FROM PUBLIC")
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.reserve_whatsapp_instance_sync(integer, integer, uuid) TO service_role')
    expect(sql).toContain('WHERE i.deleted_at IS NULL')
    expect(sql).toContain("i.provider_type = 'uazapi'")
    expect(sql).toContain("i.status IN ('connected', 'disconnected', 'connecting')")
    expect(sql).not.toContain('supabase_realtime')
    expect(sql).not.toContain('phone_number')
    expect(sql).toContain('reserved_token_hash')
    expect(sql).toContain("result_code := 'unchanged'")
    expect(sql).toContain('connected_at = CASE')
    expect(sql).toContain('SET search_path = \'\'')
    expect(sql).toContain("SET lock_timeout = '3s'")
    expect(sql).toContain('reserved_updated_at')
    expect(sql).not.toContain('604800')
    expect(sql).not.toContain('GRANT EXECUTE ON FUNCTION public.sync_whatsapp_instance_state_from_instance()')
  })

  it('recupera reserva expirada na migration corretiva, sem alterar a migration já aplicada', () => {
    const corrective = readFileSync(
      new URL('../../../../../supabase/migrations/20261215134638_whatsapp_sync_abandoned_reservation.sql', import.meta.url),
      'utf8',
    )
    expect(sql).not.toContain('abandoned_reservation')
    expect(corrective).toContain('abandoned_reservation')
    expect(corrective).toContain('CREATE OR REPLACE FUNCTION public.reserve_whatsapp_instance_sync')
    expect(corrective).toContain('REVOKE ALL ON FUNCTION public.reserve_whatsapp_instance_sync(integer, integer, uuid) FROM PUBLIC')
    expect(corrective).toContain('GRANT EXECUTE ON FUNCTION public.reserve_whatsapp_instance_sync(integer, integer, uuid) TO service_role')
    expect(corrective).not.toContain('ALTER TABLE public.whatsapp_life_instances')
    expect(corrective).not.toContain('UPDATE public.whatsapp_life_instances')
    expect(corrective).not.toContain('phone_number')
  })

  it('prepara o cron local sem ligar a flag', () => {
    const vercel = readFileSync(new URL('../../../../../vercel.json', import.meta.url), 'utf8')
    expect(vercel).toContain('"path": "/api/sync-whatsapp-status"')
    expect(vercel).toContain('"schedule": "* * * * *"')
    expect(vercel).toContain('"api/sync-whatsapp-status.js": { "maxDuration": 30 }')
    const chat = readFileSync(new URL('../../../../../src/services/chat/chatApi.ts', import.meta.url), 'utf8')
    expect(chat).not.toContain('sync_all_instances_status')
  })
})
