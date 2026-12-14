import { describe, expect, it } from 'vitest'
import { describeSyncFreshness, STALE_AFTER_MS, SYNC_FRESHNESS_COLUMNS } from '../freshness.js'
import { handleInstanceSyncFreshness } from '../../../../whatsapp-instance-sync-freshness.js'

const NOW = Date.parse('2026-12-14T20:30:00.000Z')
const COMPANY = '11111111-1111-4111-8111-111111111111'
const INSTANCE = '10000000-0000-4000-8000-000000000001'

function response() {
  return {
    statusCode: 200,
    body: null,
    setHeader() {},
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
    },
    end() {},
  }
}

describe('frescor da verificação', () => {
  it('marca dois ciclos sem sucesso e preserva o motor ainda sem tentativa', () => {
    const fresh = describeSyncFreshness({
      instance_id: INSTANCE,
      last_success_at: new Date(NOW - 9 * 60 * 1000).toISOString(),
    }, NOW)
    expect(fresh.stale).toBe(false)
    expect(fresh.checking).toBe(false)

    const stale = describeSyncFreshness({
      instance_id: INSTANCE,
      last_success_at: new Date(NOW - STALE_AFTER_MS - 1000).toISOString(),
    }, NOW)
    expect(stale.stale).toBe(true)

    const failing = describeSyncFreshness({
      instance_id: INSTANCE,
      last_success_at: null,
      last_attempt_at: new Date(NOW - STALE_AFTER_MS - 1000).toISOString(),
    }, NOW)
    expect(failing.stale).toBe(true)

    const idle = describeSyncFreshness({ instance_id: INSTANCE }, NOW)
    expect(idle).toMatchObject({ checking: false, stale: false, lastSuccessAt: null })

    const checking = describeSyncFreshness({
      instance_id: INSTANCE,
      last_success_at: new Date(NOW - STALE_AFTER_MS - 1000).toISOString(),
      locked_until: new Date(NOW + 5000).toISOString(),
    }, NOW)
    expect(checking.checking).toBe(true)
    expect(checking.stale).toBe(false)
  })

  it('não devolve hash, token ou lock e exige sessão', async () => {
    expect(SYNC_FRESHNESS_COLUMNS).not.toContain('reserved_token_hash')
    expect(SYNC_FRESHNESS_COLUMNS).not.toContain('lock_token')
    expect(SYNC_FRESHNESS_COLUMNS).not.toContain('provider_token')

    const anonymous = response()
    await handleInstanceSyncFreshness({ method: 'GET', headers: {}, query: {} }, anonymous, {
      env: {},
      now: () => NOW,
    })
    expect(anonymous.statusCode).toBe(401)

    const res = response()
    await handleInstanceSyncFreshness({
      method: 'GET',
      headers: { authorization: 'Bearer user-token' },
      query: { company_id: COMPANY },
    }, res, {
      env: { SUPABASE_ANON_KEY: 'anon', SUPABASE_URL: 'http://localhost' },
      now: () => NOW,
      createUserClient: () => ({
        auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
      }),
      createAdmin: () => ({ id: 'admin' }),
      authorize: async () => ({ ok: true, role: 'admin' }),
      readState: async () => ({
        data: [{
          instance_id: INSTANCE,
          company_id: COMPANY,
          last_success_at: new Date(NOW - 60000).toISOString(),
          last_attempt_at: new Date(NOW - 60000).toISOString(),
          locked_until: null,
          reserved_token_hash: 'nao-deve-sair',
          lock_token: 'nao-deve-sair',
        }],
        error: null,
      }),
    })
    expect(res.statusCode).toBe(200)
    expect(JSON.stringify(res.body)).not.toContain('nao-deve-sair')
    expect(res.body.instances[0].instanceId).toBe(INSTANCE)
    expect(res.body.instances[0].stale).toBe(false)
  })

  it('nega outra empresa e falha de leitura sem liberar dados', async () => {
    const denied = response()
    await handleInstanceSyncFreshness({
      method: 'GET',
      headers: { authorization: 'Bearer user-token' },
      query: { company_id: COMPANY },
    }, denied, {
      env: { SUPABASE_ANON_KEY: 'anon', SUPABASE_URL: 'http://localhost' },
      now: () => NOW,
      createUserClient: () => ({
        auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
      }),
      createAdmin: () => ({ id: 'admin' }),
      authorize: async () => ({ ok: false, status: 403, error: 'Permissão insuficiente para esta operação' }),
      readState: async () => { throw new Error('nao deveria ler') },
    })
    expect(denied.statusCode).toBe(403)

    const unavailable = response()
    await handleInstanceSyncFreshness({
      method: 'GET',
      headers: { authorization: 'Bearer user-token' },
      query: { company_id: COMPANY },
    }, unavailable, {
      env: { SUPABASE_ANON_KEY: 'anon', SUPABASE_URL: 'http://localhost' },
      now: () => NOW,
      createUserClient: () => ({
        auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
      }),
      createAdmin: () => ({ id: 'admin' }),
      authorize: async () => ({ ok: true }),
      readState: async () => ({ data: null, error: { message: 'falha' } }),
    })
    expect(unavailable.statusCode).toBe(503)
  })
})
