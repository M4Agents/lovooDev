import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleSyncWhatsappStatus, isSyncEligible } from '../sync-whatsapp-status.js'

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const PARENT = '33333333-3333-4333-8333-333333333333'
const TOKEN = 'provider-token-should-not-leak'
const OTHER_TOKEN = 'other-company-token-should-not-be-used'
const SERVICE = 'service-role-should-not-leak'
const ANON = 'anon-test-key'

function response() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value },
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body },
    end() {},
  }
}

function request({ authorization, companyId } = {}) {
  return {
    method: 'GET',
    headers: authorization ? { authorization } : {},
    query: companyId ? { company_id: companyId } : {},
  }
}

function db(tables) {
  const calls = []
  return {
    calls,
    from(table) {
      const query = { table, op: 'select', filters: [], payload: null }
      const api = {
        select() { return api },
        update(payload) { query.op = 'update'; query.payload = payload; return api },
        eq(column, value) { query.filters.push({ op: 'eq', column, value }); return api },
        in(column, value) { query.filters.push({ op: 'in', column, value }); return api },
        is(column, value) { query.filters.push({ op: 'is', column, value }); return api },
        not() { return api },
        then(resolve) {
          calls.push({ ...query, filters: [...query.filters] })
          if (query.op === 'update') {
            resolve({ error: null })
            return
          }
          const rows = (tables[table] || []).filter((row) => query.filters.every((filter) => {
            if (filter.op === 'eq') return row[filter.column] === filter.value
            if (filter.op === 'in') return filter.value.includes(row[filter.column])
            if (filter.op === 'is') return filter.value === null ? row[filter.column] == null : false
            return true
          }))
          resolve({ data: rows, error: null })
        },
      }
      return api
    },
  }
}

function member(companyId, role, active = true) {
  return { user_id: USER, company_id: companyId, role, is_active: active }
}

function companies() {
  return [
    { id: COMPANY, parent_company_id: PARENT, company_type: 'client' },
    { id: OTHER, parent_company_id: PARENT, company_type: 'client' },
    { id: PARENT, parent_company_id: null, company_type: 'parent' },
  ]
}

function instance(patch = {}) {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    company_id: COMPANY,
    instance_name: 'Comercial',
    provider_instance_id: 'prov-1',
    provider_token: TOKEN,
    status: 'connected',
    provider_type: 'uazapi',
    deleted_at: null,
    ...patch,
  }
}

function harness({
  env = { CRON_SECRET: 'cron-secret-value', SUPABASE_ANON_KEY: ANON },
  user = { data: { user: { id: USER } }, error: null },
  tables,
  statusBody = { status: { connected: true } },
  statusCode = 200,
} = {}) {
  const client = db(tables || {
    company_users: [member(COMPANY, 'admin')],
    companies: companies(),
    partner_company_assignments: [],
    whatsapp_life_instances: [instance()],
  })
  const fetchCalls = []
  const userKeys = []
  let adminCreated = false
  const deps = {
    env,
    createUserClient(_url, key) {
      userKeys.push(key)
      return { auth: { getUser: async () => user } }
    },
    createAdmin() {
      adminCreated = true
      return client
    },
    fetchImpl: async (url, options) => {
      fetchCalls.push({ url, token: options?.headers?.token })
      if (String(url).endsWith('/instance/status')) {
        return { ok: statusCode >= 200 && statusCode < 300, status: statusCode, json: async () => statusBody }
      }
      return { ok: true, status: 200, json: async () => ({ tier: 'T1', restricted: false }) }
    },
  }
  return {
    deps,
    client,
    fetchCalls,
    userKeys,
    adminCreated: () => adminCreated,
  }
}

async function run(patch) {
  const built = harness(patch)
  const res = response()
  await handleSyncWhatsappStatus(
    request({ authorization: patch?.authorization ?? 'Bearer user-token', companyId: patch?.companyId ?? COMPANY }),
    res,
    built.deps,
  )
  return { res, ...built }
}

describe('GET /api/sync-whatsapp-status', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('recusa chamada sem autenticação e não abre a service role', async () => {
    const built = harness()
    const res = response()
    await handleSyncWhatsappStatus(request({ companyId: COMPANY }), res, built.deps)
    expect(res.statusCode).toBe(401)
    expect(built.adminCreated()).toBe(false)
    expect(built.fetchCalls).toHaveLength(0)
  })

  it('recusa token inválido e sessão expirada sem repetir a mensagem do provedor', async () => {
    for (const message of ['jwt invalid', 'jwt expired']) {
      const { res, adminCreated, fetchCalls, userKeys } = await run({
        user: { data: { user: null }, error: { message } },
      })
      expect(res.statusCode).toBe(401)
      expect(JSON.stringify(res.body)).not.toContain(message)
      expect(adminCreated()).toBe(false)
      expect(fetchCalls).toHaveLength(0)
      expect(userKeys).toEqual([ANON])
    }
  })

  it('não usa a service role quando a chave anônima de validação está ausente', async () => {
    const { res, adminCreated, fetchCalls } = await run({
      env: { CRON_SECRET: 'cron-secret-value' },
    })
    expect(res.statusCode).toBe(503)
    expect(adminCreated()).toBe(false)
    expect(fetchCalls).toHaveLength(0)
  })

  it.each([
    ['sem vínculo', []],
    ['vínculo inativo', [member(COMPANY, 'admin', false)]],
    ['sem permissão', [member(COMPANY, 'viewer')]],
  ])('nega %s antes de consultar o provedor', async (_label, companyUsers) => {
    const { res, fetchCalls, client } = await run({
      tables: {
        company_users: companyUsers,
        companies: companies(),
        partner_company_assignments: [],
        whatsapp_life_instances: [instance()],
      },
    })
    expect(res.statusCode).toBe(403)
    expect(fetchCalls).toHaveLength(0)
    expect(client.calls.some((call) => call.table === 'whatsapp_life_instances')).toBe(false)
  })

  it('sincroniza a própria empresa e recusa outra empresa do mesmo usuário', async () => {
    const tables = {
      company_users: [member(COMPANY, 'admin'), member(OTHER, 'manager')],
      companies: companies(),
      partner_company_assignments: [],
      whatsapp_life_instances: [
        instance(),
        instance({
          id: '55555555-5555-4555-8555-555555555555',
          company_id: OTHER,
          provider_token: OTHER_TOKEN,
          provider_type: 'meta',
        }),
        instance({
          id: '66666666-6666-4666-8666-666666666666',
          deleted_at: '2026-12-14T00:00:00.000Z',
          provider_token: 'deleted-token',
        }),
      ],
    }
    const own = await run({ tables })
    const second = await run({ tables, companyId: OTHER })
    const foreign = await run({
      tables: { ...tables, company_users: [member(COMPANY, 'admin')] },
      companyId: OTHER,
    })
    expect(own.res.statusCode).toBe(200)
    expect(own.fetchCalls.map((call) => call.token)).toEqual([TOKEN, TOKEN])
    expect(second.res.statusCode).toBe(200)
    expect(foreign.res.statusCode).toBe(403)
    expect(foreign.fetchCalls).toHaveLength(0)
  })

  it('mantém a regra de status: só desconecta com connected false explícito', async () => {
    const logs = []
    vi.spyOn(console, 'log').mockImplementation((...args) => logs.push(args.join(' ')))
    vi.spyOn(console, 'error').mockImplementation((...args) => logs.push(args.join(' ')))
    vi.spyOn(console, 'warn').mockImplementation((...args) => logs.push(args.join(' ')))

    const connected = await run({ statusBody: { status: { connected: true }, token: TOKEN } })
    expect(connected.res.body.updated_count).toBe(0)
    expect(connected.client.calls.some((call) => call.payload?.status === 'disconnected')).toBe(false)

    const disconnected = await run({ statusBody: { status: { connected: false } } })
    const statusUpdate = disconnected.client.calls.find((call) => call.payload?.status === 'disconnected')
    expect(disconnected.res.body.updated_count).toBe(1)
    expect(statusUpdate.filters).toEqual(expect.arrayContaining([
      { op: 'eq', column: 'company_id', value: COMPANY },
      { op: 'eq', column: 'provider_type', value: 'uazapi' },
      { op: 'is', column: 'deleted_at', value: null },
    ]))

    const failure = await run({ statusCode: 500, statusBody: { token: TOKEN } })
    expect(failure.res.body.updated_count).toBe(0)
    expect(failure.client.calls.some((call) => call.payload?.status === 'disconnected')).toBe(false)
    expect(JSON.stringify(failure.res.body)).not.toContain(TOKEN)
    expect(logs.join('\n')).not.toContain(TOKEN)
    expect(logs.join('\n')).not.toContain(SERVICE)
  })

  it('cron sem segredo, com segredo inválido ou sem a variável não varre instâncias', async () => {
    const missingHeader = harness()
    const noHeader = response()
    await handleSyncWhatsappStatus(request({ companyId: COMPANY }), noHeader, missingHeader.deps)
    expect(noHeader.statusCode).toBe(401)
    expect(missingHeader.fetchCalls).toHaveLength(0)

    const invalid = await run({
      authorization: 'Bearer segredo-errado',
      user: { data: { user: null }, error: { message: 'jwt invalid' } },
      env: { CRON_SECRET: 'cron-secret-value', CRON_ENABLED: 'true', SUPABASE_ANON_KEY: ANON },
    })
    expect(invalid.res.statusCode).toBe(401)
    expect(invalid.fetchCalls).toHaveLength(0)
    expect(invalid.adminCreated()).toBe(false)

    const absent = await run({
      authorization: 'Bearer cron-secret-value',
      env: { CRON_ENABLED: 'true', SUPABASE_ANON_KEY: ANON },
      user: { data: { user: null }, error: { message: 'jwt invalid' } },
    })
    expect(absent.res.statusCode).toBe(401)
    expect(absent.fetchCalls).toHaveLength(0)
    expect(absent.adminCreated()).toBe(false)
  })

  it('cron autorizado não inicia varredura, com ou sem CRON_ENABLED', async () => {
    for (const enabled of ['true', 'false', undefined]) {
      const env = { CRON_SECRET: 'cron-secret-value', SUPABASE_ANON_KEY: ANON }
      if (enabled !== undefined) env.CRON_ENABLED = enabled
      const built = harness({ env })
      const res = response()
      await handleSyncWhatsappStatus(
        request({ authorization: 'Bearer cron-secret-value', companyId: COMPANY }),
        res,
        built.deps,
      )
      expect(res.statusCode).toBe(200)
      expect(res.body).toEqual({ success: true, mode: 'cron', scan: 'disabled' })
      expect(built.adminCreated()).toBe(false)
      expect(built.fetchCalls).toHaveLength(0)
      expect(JSON.stringify(res.body)).not.toContain('cron-secret-value')
    }
  })

  it('filtra instância de outra empresa, excluída, Meta e sem credencial', () => {
    expect(isSyncEligible(instance(), COMPANY)).toBe(true)
    expect(isSyncEligible(instance({ company_id: OTHER }), COMPANY)).toBe(false)
    expect(isSyncEligible(instance({ deleted_at: '2026-12-14T00:00:00.000Z' }), COMPANY)).toBe(false)
    expect(isSyncEligible(instance({ provider_type: 'meta' }), COMPANY)).toBe(false)
    expect(isSyncEligible(instance({ provider_token: '' }), COMPANY)).toBe(false)
  })
})
