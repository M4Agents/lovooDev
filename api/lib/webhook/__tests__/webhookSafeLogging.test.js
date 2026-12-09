import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../automation/supabaseAdmin.js', () => ({
  getSupabaseAdmin: vi.fn(),
}))
vi.mock('../../automation/executor.js', () => ({
  resumeFromNode: vi.fn().mockResolvedValue({}),
  resumeClaimedExecution: vi.fn().mockResolvedValue({}),
}))
vi.mock('../../automation/dispatchLeadCreatedTrigger.js', () => ({
  dispatchLeadCreatedTrigger: vi.fn().mockResolvedValue({}),
}))
vi.mock('../../automation/dispatchMessageReceivedTrigger.js', () => ({
  dispatchMessageReceivedTrigger: vi.fn().mockResolvedValue({}),
}))
vi.mock('../../leads/handleLeadReentry.js', () => ({
  handleLeadReentry: vi.fn().mockResolvedValue({}),
}))
vi.mock('../../automation/executionLock.js', () => ({
  acquireLock: vi.fn().mockResolvedValue({ acquired: true, lockId: 'lock' }),
  releaseLock: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(),
}))

import handler from '../../../uazapi-webhook-final.js'
import { getSupabaseAdmin } from '../../automation/supabaseAdmin.js'
import { createClient } from '@supabase/supabase-js'

const SECRET = 'synthetic-token-ALPHA'
const AUTHORIZATION = 'Bearer synthetic-authorization-BETA'
const API_KEY = 'synthetic-apikey-GAMMA'
const PHONE = '5511900001111'
const NAME = 'Nome Sintetico Delta'
const CONTENT = 'conteudo secreto epsilon'
const MEDIA = 'https://media.example/secret-zeta'
const PROVIDER_ID = 'provider-message-id-eta'
const COMPANY_ID = 'co-uuid-test'
const INSTANCE_ID = 'inst-uuid-test'

function makeChain(result = { data: null, error: null }) {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    neq: vi.fn(() => chain),
    is: vi.fn(() => chain),
    in: vi.fn(() => chain),
    not: vi.fn(() => chain),
    or: vi.fn(() => chain),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    update: vi.fn(() => chain),
    delete: vi.fn(() => chain),
    insert: vi.fn(() => chain),
    upsert: vi.fn(() => chain),
    single: vi.fn().mockResolvedValue(result),
    maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve, reject) => Promise.resolve({ data: null, error: null }).then(resolve, reject),
  }
  return chain
}

function makeAdminMock(rpcOverrides = {}) {
  return {
    rpc: vi.fn((name) => {
      if (name in rpcOverrides) {
        const value = rpcOverrides[name]
        if (value && value.__error) return Promise.resolve({ data: null, error: value.__error })
        return Promise.resolve({ data: value, error: null })
      }
      const defaults = {
        create_lead_from_whatsapp_safe: { success: true, lead_id: 42, created: false },
        handle_inbound_for_contact_cycle: null,
        process_webhook_message_safe: {
          success: true,
          message_id: 'saved-msg-id',
          contact_id: 'contact-id',
          conversation_id: 'conv-id',
        },
      }
      if (name in defaults) return Promise.resolve({ data: defaults[name], error: null })
      return Promise.resolve({ data: null, error: null })
    }),
    from: vi.fn(() => makeChain({ data: null, error: null })),
  }
}

function makeAnonMock() {
  return {
    rpc: vi.fn((name) => {
      const defaults = {
        get_instance_for_webhook: {
          found: true,
          instance_id: INSTANCE_ID,
          company_id: COMPANY_ID,
          company_name: 'Empresa Sintetica',
        },
        auto_cancel_scheduled_messages_on_reply: { cancelled_count: 0 },
        find_paused_awaiting_input_execution: { found: false },
      }
      return Promise.resolve({ data: defaults[name] ?? null, error: null })
    }),
    from: vi.fn(() => makeChain({ data: null, error: null })),
  }
}

function payload(messageOverrides = {}) {
  return {
    EventType: 'messages',
    instanceName: 'instance-1',
    owner: PHONE,
    token: SECRET,
    apikey: API_KEY,
    authorization: AUTHORIZATION,
    message: {
      id: PROVIDER_ID,
      fromMe: false,
      wasSentByApi: false,
      deviceSent: false,
      isGroup: false,
      messageType: 'conversation',
      text: CONTENT,
      sender_pn: `${PHONE}@s.whatsapp.net`,
      senderName: NAME,
      mediaUrl: MEDIA,
      nested: { token: SECRET, body: { content: CONTENT } },
      ...messageOverrides,
    },
  }
}

function makeRes() {
  const res = {
    _status: null,
    _body: null,
    setHeader: vi.fn(),
    status: vi.fn(),
    json: vi.fn(function json(body) { this._body = body; return this }),
    end: vi.fn(),
  }
  res.status.mockImplementation((code) => { res._status = code; return res })
  return res
}

const lines = []

beforeEach(() => {
  vi.clearAllMocks()
  lines.length = 0
  process.env.VITE_SUPABASE_URL = 'https://test.supabase.co'
  process.env.VITE_SUPABASE_ANON_KEY = 'anon-key-test'
  process.env.APP_URL = 'https://test.app'
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, text: async () => SECRET }))
  vi.spyOn(console, 'info').mockImplementation((line) => lines.push(String(line)))
  vi.spyOn(console, 'warn').mockImplementation((line) => lines.push(String(line)))
  vi.spyOn(console, 'error').mockImplementation((line) => lines.push(String(line)))
  vi.spyOn(console, 'log').mockImplementation((line) => lines.push(String(line)))
  createClient.mockReturnValue(makeAnonMock())
  getSupabaseAdmin.mockReturnValue(makeAdminMock())
})

function loggedText() {
  return lines.join('\n')
}

function assertNoSecrets() {
  const text = loggedText()
  for (const secret of [SECRET, AUTHORIZATION, API_KEY, PHONE, NAME, CONTENT, MEDIA, PROVIDER_ID]) {
    expect(text).not.toContain(secret)
  }
  for (const line of lines) {
    const parsed = JSON.parse(line)
    expect(parsed.req).toBeUndefined()
    expect(parsed.res).toBeUndefined()
    expect(parsed.body).toBeUndefined()
    expect(parsed.stack).toBeUndefined()
    expect(parsed.message).toBeUndefined()
  }
}

describe('SEC-01D.1 — logs dos webhooks', () => {
  it('handler principal preserva HTTP, cliente administrativo e omite o payload', async () => {
    const admin = makeAdminMock()
    getSupabaseAdmin.mockReturnValue(admin)
    const res = makeRes()
    const req = {
      method: 'POST',
      headers: { authorization: AUTHORIZATION, 'user-agent': 'ua secreto' },
      body: payload(),
    }

    await handler(req, res)

    expect(res._status).toBe(200)
    expect(res._body).toEqual({
      success: true,
      message_id: 'saved-msg-id',
      message: 'Mensagem processada!',
    })
    expect(admin.rpc.mock.calls.some(([name]) => name === 'process_webhook_message_safe')).toBe(true)
    assertNoSecrets()
    const rpcLog = lines.map((line) => JSON.parse(line)).find((item) => item.stage === 'rpc')
    expect(rpcLog).toMatchObject({
      direction: 'inbound',
      messageCategory: 'text',
      hasMedia: false,
      result: 'success',
    })
    expect(rpcLog.correlationId).toMatch(/^[0-9a-f-]{36}$/i)
    expect(rpcLog.correlationId).not.toBe(PROVIDER_ID)
  })

  it('outbound permanece outbound sem registrar o conteúdo', async () => {
    const res = makeRes()
    await handler({
      method: 'POST',
      headers: { authorization: AUTHORIZATION },
      body: payload({ fromMe: true, wasSentByApi: false, deviceSent: true }),
    }, res)

    expect(res._status).toBe(200)
    expect(res._body.success).toBe(true)
    assertNoSecrets()
    const rpcLog = lines.map((line) => JSON.parse(line)).find((item) => item.stage === 'rpc')
    expect(rpcLog.direction).toBe('outbound')
  })

  it('invalid_request fica identificável sem o objeto da RPC', async () => {
    const admin = makeAdminMock({
      process_webhook_message_safe: {
        success: false,
        error: 'invalid_request',
        token: SECRET,
        body: CONTENT,
      },
    })
    getSupabaseAdmin.mockReturnValue(admin)
    const res = makeRes()
    await handler({ method: 'POST', headers: {}, body: payload() }, res)

    expect(res._status).toBe(200)
    expect(res._body).toEqual({ success: false, error: 'invalid_request' })
    assertNoSecrets()
    expect(lines.map((line) => JSON.parse(line)).some((item) => item.errorCategory === 'invalid_request')).toBe(true)
  })

  it('falha do cliente administrativo usa categoria fixa e preserva a resposta', async () => {
    const failure = new Error('admin unavailable')
    failure.stack = `stack ${SECRET}`
    getSupabaseAdmin.mockImplementation(() => { throw failure })
    const res = makeRes()
    await handler({ method: 'POST', headers: {}, body: payload() }, res)

    expect(res._status).toBe(200)
    expect(res._body).toEqual({ success: false, error: 'admin unavailable' })
    assertNoSecrets()
    expect(lines.map((line) => JSON.parse(line)).some((item) => item.errorCategory === 'admin_client_unavailable')).toBe(true)
  })

  it('handler legado não registra o payload e preserva a resposta', async () => {
    const { default: legacy } = await import('../../../webhook/uazapi/[company_id].js')
    const admin = makeAdminMock()
    getSupabaseAdmin.mockReturnValue(admin)
    const res = makeRes()
    await legacy({
      method: 'POST',
      headers: { authorization: AUTHORIZATION, apikey: API_KEY },
      body: payload(),
    }, res)

    expect(res._status).toBe(200)
    expect(res._body.success).toBe(true)
    expect(res._body.message_id).toBe('saved-msg-id')
    expect(res._body.version).toBe('v2.0-cache-bust')
    expect(admin.rpc.mock.calls.some(([name]) => name === 'process_webhook_message_safe')).toBe(true)
    assertNoSecrets()
  })
})
