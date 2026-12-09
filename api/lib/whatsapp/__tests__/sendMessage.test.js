import { describe, expect, it, vi } from 'vitest'
import { CHAT_CONVERSATION_ROLES } from '../../media/chatUpload/constants.js'
import { executeWhatsAppSend } from '../sendMessage.js'

const USER = 'aaaa0000-0000-4000-8000-000000000001'
const OTHER = 'aaaa0000-0000-4000-8000-000000000009'
const COMPANY = 'bbbb0000-0000-4000-8000-000000000002'
const PARENT = 'cccc0000-0000-4000-8000-000000000003'
const MESSAGE = 'dddd0000-0000-4000-8000-000000000004'
const CONVERSATION = 'eeee0000-0000-4000-8000-000000000005'
const INSTANCE = 'ffff0000-0000-4000-8000-000000000006'
const TOKEN = 'synthetic-provider-token'
const BROWSER_TOKEN = 'browser-supplied-token'

function req(body = {}, authorization = 'Bearer session-token') {
  return { method: 'POST', headers: { authorization }, body }
}

function message(overrides = {}) {
  return {
    id: MESSAGE,
    company_id: COMPANY,
    conversation_id: CONVERSATION,
    instance_id: INSTANCE,
    message_type: 'text',
    content: 'ola',
    media_url: null,
    status: 'sending',
    direction: 'outbound',
    reply_to_message_id: null,
    updated_at: '2026-12-09T14:00:00.000Z',
    uazapi_message_id: null,
    ...overrides,
  }
}

function conversation(overrides = {}) {
  return {
    id: CONVERSATION,
    company_id: COMPANY,
    contact_phone: '11999999999',
    contact_name: 'Maria',
    instance_id: INSTANCE,
    last_instance_id: null,
    assigned_to: USER,
    ...overrides,
  }
}

function createSvc({ user = { id: USER }, authError = null, queues = {}, claimRows = [{ id: MESSAGE }] } = {}) {
  const calls = []
  const pending = Object.fromEntries(Object.entries(queues).map(([table, rows]) => [table, [...rows]]))
  let claimed = false
  function take(seen) {
    if (seen.table === 'chat_messages' && seen.op === 'update' && !claimed) {
      claimed = true
      calls.push(seen)
      return { data: claimRows, error: null }
    }
    calls.push(seen)
    let entry = pending[seen.table]?.shift()
      ?? { data: null, error: seen.op === 'update' ? null : { message: 'unscripted' } }
    if (seen.in && entry.data && !seen.in[1].includes(entry.data[seen.in[0]])) {
      entry = { data: null, error: null }
    }
    return entry
  }
  const svc = {
    calls,
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: authError ? null : user },
        error: authError,
      }),
    },
    from(table) {
      const seen = { table, cols: null, op: 'select', filters: [], in: null }
      const builder = {
        select(cols) { seen.cols = cols; return builder },
        update() { seen.op = 'update'; return builder },
        eq(key, value) { seen.filters.push([key, value]); return builder },
        in(key, values) { seen.in = [key, values]; return builder },
        is() { return builder },
        not() { return builder },
        maybeSingle() { return Promise.resolve(take(seen)) },
        then(resolve, reject) { return Promise.resolve(take(seen)).then(resolve, reject) },
      }
      return builder
    },
  }
  return svc
}

function tokenReads(svc) {
  return svc.calls.filter((call) => String(call.cols).includes('provider_token'))
}

function directMembership(role) {
  return {
    company_users: [{ data: { role }, error: null }, { data: { role }, error: null }],
    chat_messages: [{ data: message(), error: null }],
    chat_conversations: [{ data: conversation(), error: null }, { data: conversation(), error: null }],
    companies: [{ data: { id: COMPANY, chat_visibility_by_assigned_to: false }, error: null }],
    whatsapp_life_instances: [
      { data: { id: INSTANCE, company_id: COMPANY, deleted_at: null, assigned_user_id: OTHER, available_to_all: false }, error: null },
      { data: { id: INSTANCE, company_id: COMPANY, deleted_at: null, status: 'connected' }, error: null },
      { data: { provider_token: TOKEN }, error: null },
    ],
  }
}

async function send(svc, body = {}, fetchImpl = vi.fn()) {
  return executeWhatsAppSend(req({ message_id: MESSAGE, company_id: COMPANY, ...body }), { svc, fetchImpl })
}

describe('envio autenticado de WhatsApp', () => {
  it('nega sessão ausente, JWT inválido e JWT expirado sem buscar token', async () => {
    const missing = createSvc()
    const invalid = createSvc({ authError: { message: 'invalid' } })
    const expired = createSvc({ authError: { message: 'jwt expired' } })
    const fetchImpl = vi.fn()

    const body = { message_id: MESSAGE, company_id: COMPANY }
    expect((await executeWhatsAppSend(req(body, ''), { svc: missing, fetchImpl })).body.error).toBe('unauthenticated')
    expect((await executeWhatsAppSend(req(body), { svc: invalid, fetchImpl })).body.error).toBe('unauthenticated')
    expect((await executeWhatsAppSend(req(body), { svc: expired, fetchImpl })).status).toBe(401)
    expect(tokenReads(missing)).toHaveLength(0)
    expect(tokenReads(invalid)).toHaveLength(0)
    expect(tokenReads(expired)).toHaveLength(0)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('ignora user_id e role enviados no body', async () => {
    const svc = createSvc({ queues: directMembership('seller') })
    svc.calls.length = 0
    const queues = directMembership('seller')
    queues.companies = [{ data: { id: COMPANY, chat_visibility_by_assigned_to: true }, error: null }]
    queues.chat_conversations = [
      { data: conversation({ assigned_to: OTHER }), error: null },
      { data: conversation({ assigned_to: OTHER }), error: null },
    ]
    const denied = createSvc({ queues })
    const fetchImpl = vi.fn()
    const result = await send(denied, { user_id: OTHER, role: 'super_admin' }, fetchImpl)

    expect(result.status).toBe(404)
    expect(result.body.error).toBe('not_found')
    expect(tokenReads(denied)).toHaveLength(0)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(denied.calls.some((call) => call.filters.some(([, value]) => value === OTHER && call.table === 'company_users'))).toBe(false)
  })

  it.each(CHAT_CONVERSATION_ROLES.filter((role) => role !== 'partner'))(
    'autoriza %s pela membership ativa e não por template',
    async (role) => {
      const fetchImpl = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ messageid: 'wamid.synthetic', token: TOKEN, number: '5511999999999' }),
      })
      const svc = createSvc({ queues: directMembership(role) })
      const result = await send(svc, {}, fetchImpl)

      expect(result.status).toBe(200)
      expect(result.body).toEqual({ success: true, message_id: MESSAGE, uazapi_message_id: 'wamid.synthetic' })
      expect(JSON.stringify(result.body)).not.toContain(TOKEN)
      expect(fetchImpl.mock.calls[0][0]).toBe('https://lovoo.uazapi.com/send/text')
      expect(fetchImpl.mock.calls[0][1].headers.token).toBe(TOKEN)
      expect(svc.calls.every((call) => call.table !== 'permission_templates')).toBe(true)
    },
  )

  it('nega role desconhecida e membership inativa', async () => {
    const unknown = createSvc({ queues: { company_users: [{ data: { role: 'owner' }, error: null }] } })
    const inactive = createSvc({
      queues: {
        company_users: [{ data: null, error: null }, { data: null, error: null }],
        companies: [{ data: null, error: null }],
      },
    })
    const fetchImpl = vi.fn()

    expect((await send(unknown, {}, fetchImpl)).status).toBe(403)
    expect((await send(inactive, {}, fetchImpl)).status).toBe(403)
    expect(inactive.calls.some((call) => call.filters.some(([key, value]) => key === 'is_active' && value === true))).toBe(true)
    expect(tokenReads(unknown)).toHaveLength(0)
    expect(tokenReads(inactive)).toHaveLength(0)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('aplica assignment de partner e trilha parent', async () => {
    const partnerDenied = createSvc({
      queues: {
        company_users: [{ data: { role: 'partner' }, error: null }],
        partner_company_assignments: [{ data: null, error: null }],
      },
    })
    const partnerAllowed = createSvc({
      queues: {
        ...directMembership('partner'),
        partner_company_assignments: [
          { data: { id: 'assign-1' }, error: null },
          { data: { id: 'assign-1' }, error: null },
        ],
      },
    })
    const parentDenied = createSvc({
      queues: {
        company_users: [
          { data: null, error: null },
          { data: null, error: null },
          { data: { role: 'admin', company_id: PARENT, companies: { company_type: 'parent' } }, error: null },
        ],
        companies: [{ data: { parent_company_id: PARENT }, error: null }],
      },
    })
    const parentAllowed = createSvc({
      queues: {
        company_users: [
          { data: null, error: null },
          { data: null, error: null },
          { data: { role: 'system_admin', company_id: PARENT, companies: { company_type: 'parent' } }, error: null },
          { data: null, error: null },
          { data: null, error: null },
          { data: { role: 'system_admin', company_id: PARENT, companies: { company_type: 'parent' } }, error: null },
        ],
        companies: [
          { data: { parent_company_id: PARENT }, error: null },
          { data: { id: COMPANY }, error: null },
          { data: { parent_company_id: PARENT }, error: null },
          { data: { id: COMPANY }, error: null },
          { data: { id: COMPANY, chat_visibility_by_assigned_to: false }, error: null },
        ],
        chat_messages: [{ data: message(), error: null }],
        chat_conversations: [{ data: conversation(), error: null }, { data: conversation(), error: null }],
        whatsapp_life_instances: directMembership('system_admin').whatsapp_life_instances,
      },
    })
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ messageid: 'wamid.synthetic' }) })

    expect((await send(partnerDenied, {}, fetchImpl)).status).toBe(403)
    expect((await send(partnerAllowed, {}, fetchImpl)).status).toBe(200)
    expect((await send(parentDenied, {}, fetchImpl)).status).toBe(403)
    expect((await send(parentAllowed, {}, fetchImpl)).status).toBe(200)
    expect(tokenReads(partnerDenied)).toHaveLength(0)
    expect(tokenReads(parentDenied)).toHaveLength(0)
  })

  it('bloqueia instância inexistente, de outra empresa ou excluída antes do provedor', async () => {
    function instanceCase(statusRow) {
      const queues = directMembership('admin')
      queues.whatsapp_life_instances = [
        { data: { id: INSTANCE, company_id: COMPANY, deleted_at: null, assigned_user_id: null, available_to_all: true }, error: null },
        statusRow,
        { data: { provider_token: TOKEN }, error: null },
      ]
      return createSvc({ queues })
    }
    const fetchImpl = vi.fn()
    const missing = instanceCase({ data: null, error: null })
    const deleted = instanceCase({ data: { id: INSTANCE, company_id: COMPANY, deleted_at: '2026-12-09', status: 'connected' }, error: null })

    expect((await send(missing, {}, fetchImpl)).body.error).toBe('instance_unavailable')
    expect((await send(deleted, {}, fetchImpl)).body.error).toBe('instance_unavailable')
    expect(tokenReads(missing)).toHaveLength(0)
    expect(tokenReads(deleted)).toHaveLength(0)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('preserva a regra de chat manual para instância atribuída e available_to_all', async () => {
    const queues = directMembership('seller')
    queues.companies = [{ data: { id: COMPANY, chat_visibility_by_assigned_to: true }, error: null }]
    queues.chat_conversations = [
      { data: conversation({ assigned_to: USER }), error: null },
      { data: conversation({ assigned_to: USER }), error: null },
    ]
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ messageid: 'wamid.synthetic' }) })
    const result = await send(createSvc({ queues }), {}, fetchImpl)

    expect(result.status).toBe(200)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('envia mídia e resposta sem aceitar URL, header ou token do navegador', async () => {
    const queues = directMembership('manager')
    queues.chat_messages = [
      { data: message({ message_type: 'image', media_url: 'https://cdn.example/file.png', reply_to_message_id: MESSAGE }), error: null },
      { data: { uazapi_message_id: 'wamid.original' }, error: null },
    ]
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ error_key: 'WHATSAPP_REACHOUT_TIMELOCK', token: TOKEN, message: TOKEN }),
    })
    const svc = createSvc({ queues })
    const result = await send(svc, {
      provider_token: BROWSER_TOKEN,
      url: 'http://127.0.0.1/admin',
      headers: { token: BROWSER_TOKEN },
    }, fetchImpl)

    expect(result.status).toBe(502)
    expect(result.body).toEqual({ success: false, error: 'provider_request_failed' })
    expect(fetchImpl.mock.calls[0][0]).toBe('https://lovoo.uazapi.com/send/media')
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({
      'Content-Type': 'application/json',
      token: TOKEN,
    })
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).replyid).toBe('wamid.original')
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })

  it('traduz timeout e falha administrativa sem propagar o erro externo', async () => {
    const timeoutSvc = createSvc({ queues: directMembership('admin') })
    const timeout = await send(timeoutSvc, {}, vi.fn().mockRejectedValue(new Error(`timeout ${TOKEN}`)))
    const admin = createSvc({
      queues: { company_users: [{ data: null, error: { message: TOKEN } }] },
    })
    const unavailable = await send(admin, {}, vi.fn())

    expect(timeout.body).toEqual({ success: false, error: 'provider_request_failed' })
    expect(unavailable.body).toEqual({ success: false, error: 'admin_unavailable' })
    expect(JSON.stringify(timeout)).not.toContain(TOKEN)
    expect(JSON.stringify(unavailable)).not.toContain(TOKEN)
  })

  it('recusa mensagem inbound, já enviada ou de outra empresa sem consultar a credencial', async () => {
    const fetchImpl = vi.fn()
    const inbound = createSvc({
      queues: {
        company_users: [{ data: { role: 'admin' }, error: null }, { data: { role: 'admin' }, error: null }],
        chat_messages: [{ data: message({ direction: 'inbound' }), error: null }],
      },
    })
    const sent = createSvc({
      queues: {
        company_users: [{ data: { role: 'admin' }, error: null }, { data: { role: 'admin' }, error: null }],
        chat_messages: [{ data: message({ status: 'sent', uazapi_message_id: 'wamid.already' }), error: null }],
      },
    })
    const otherCompany = createSvc({
      queues: {
        company_users: [{ data: { role: 'admin' }, error: null }, { data: { role: 'admin' }, error: null }],
        chat_messages: [{ data: null, error: null }],
      },
    })

    expect((await send(inbound, {}, fetchImpl)).body.error).toBe('not_found')
    expect((await send(sent, {}, fetchImpl)).body.error).toBe('not_found')
    expect((await send(otherCompany, {}, fetchImpl)).body.error).toBe('not_found')
    expect(tokenReads(inbound)).toHaveLength(0)
    expect(tokenReads(sent)).toHaveLength(0)
    expect(tokenReads(otherCompany)).toHaveLength(0)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('não chama o provedor quando outra chamada já reservou a mensagem', async () => {
    const fetchImpl = vi.fn()
    const svc = createSvc({ queues: directMembership('admin'), claimRows: [] })
    const result = await send(svc, {}, fetchImpl)

    expect(result).toEqual({ status: 404, body: { success: false, error: 'not_found' } })
    expect(tokenReads(svc)).toHaveLength(0)
    expect(fetchImpl).not.toHaveBeenCalled()
    const claim = svc.calls.find((call) => call.table === 'chat_messages' && call.op === 'update')
    expect(claim.filters).toContainEqual(['updated_at', '2026-12-09T14:00:00.000Z'])
  })

  it('não segue redirect e descarta identificador externo inseguro', async () => {
    const redirected = vi.fn().mockResolvedValue({ status: 302, ok: false, json: async () => ({ token: TOKEN }) })
    const redirectResult = await send(createSvc({ queues: directMembership('admin') }), {}, redirected)
    expect(redirected.mock.calls[0][1].redirect).toBe('manual')
    expect(redirectResult.body.error).toBe('provider_request_failed')
    expect(JSON.stringify(redirectResult)).not.toContain(TOKEN)

    const unsafe = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ messageid: { token: TOKEN }, number: '5511999999999' }),
    })
    const saved = await send(createSvc({ queues: directMembership('seller') }), {}, unsafe)
    expect(saved.body).toEqual({ success: true, message_id: MESSAGE, uazapi_message_id: null })
    expect(unsafe.mock.calls[0][0]).toBe('https://lovoo.uazapi.com/send/text')
    expect(JSON.stringify(saved)).not.toContain(TOKEN)
  })

  it('não repete o envio quando a persistência falha depois da aceitação', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ messageid: 'wamid.synthetic', token: TOKEN }),
    })
    const svc = createSvc({ queues: directMembership('manager') })
    const originalFrom = svc.from.bind(svc)
    let updates = 0
    svc.from = (table) => {
      const builder = originalFrom(table)
      if (table !== 'chat_messages') return builder
      const update = builder.update.bind(builder)
      builder.update = () => {
        updates += 1
        const next = update()
        if (updates === 2) {
          next.then = (resolve, reject) => Promise.resolve({ data: null, error: { message: TOKEN } }).then(resolve, reject)
        }
        return next
      }
      return builder
    }

    const result = await send(svc, {}, fetchImpl)
    expect(result.body).toEqual({ success: false, error: 'unexpected_error' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })
})
