import { describe, it, expect, vi, beforeEach } from 'vitest'

const won = new Set()
const processFlowAsync = vi.fn()
const createExecution = vi.fn()

vi.mock('../../../lib/automation/executor.js', () => ({
  createExecution: (...args) => createExecution(...args),
  processFlowAsync: (...args) => processFlowAsync(...args),
}))

vi.mock('../../../lib/meta-whatsapp/verifyWebhookSignature.js', () => ({
  readRawBody: async (req) => req.rawBody,
  verifyMetaWebhookSignature: () => true,
}))

vi.mock('../../../lib/meta-whatsapp/config.js', () => ({
  getMetaServerConfig: () => ({ appSecret: 'test-secret' }),
  getMetaWebhookConfig: () => ({ verifyToken: 'test-token' }),
}))

vi.mock('../../../lib/meta-whatsapp/tokenCrypto.js', () => ({
  decryptMetaToken: () => 'token',
}))

vi.mock('../../../lib/meta-whatsapp/inboundMediaProcessor.js', () => ({
  downloadAndStoreInboundMedia: vi.fn(),
}))

const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER_COMPANY = '22222222-2222-4222-8222-222222222222'
const INSTANCE = '33333333-3333-4333-8333-333333333333'
const OTHER_INSTANCE = '44444444-4444-4444-8444-444444444444'
const META_FLOW = '55555555-5555-4555-8555-555555555555'
const UAZAPI_FLOW = '66666666-6666-4666-8666-666666666666'

const instances = {
  '106540352242922': { id: INSTANCE, company_id: COMPANY },
  '106540352242923': { id: OTHER_INSTANCE, company_id: OTHER_COMPANY },
}

const flows = [
  {
    id: META_FLOW,
    company_id: COMPANY,
    is_active: true,
    nodes: [{
      type: 'start',
      data: { triggers: [{ enabled: true, type: 'message.received', config: { channel: 'meta', instanceId: INSTANCE } }] },
    }],
  },
  {
    id: UAZAPI_FLOW,
    company_id: COMPANY,
    is_active: true,
    nodes: [{
      type: 'start',
      data: { triggers: [{ enabled: true, type: 'message.received', config: { instanceId: 'uazapi-instance' } }] },
    }],
  },
  {
    id: '77777777-7777-4777-8777-777777777777',
    company_id: OTHER_COMPANY,
    is_active: true,
    nodes: [{
      type: 'start',
      data: { triggers: [{ enabled: true, type: 'message.received', config: { channel: 'meta', instanceId: OTHER_INSTANCE } }] },
    }],
  },
]

let executions

function matches(row, filters) {
  return filters.every(([column, value]) => {
    if (column === 'company_id') return row.company_id === value
    if (column === 'flow_id') return row.flow_id === value
    if (column === 'id') return row.id === value
    if (column === 'status') return row.status === value
    if (column.startsWith('trigger_data->>')) {
      return row.trigger_data?.[column.slice('trigger_data->>'.length)] === value
    }
    return true
  })
}

function chain(run) {
  const query = { filters: [], payload: null }
  const builder = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then') {
        return (ok, fail) => Promise.resolve(run(query, false)).then(ok, fail)
      }
      if (prop === 'maybeSingle') return () => Promise.resolve(run(query, true))
      if (prop === 'eq') {
        return (column, value) => {
          query.filters.push([column, value])
          return builder
        }
      }
      if (prop === 'update' || prop === 'upsert' || prop === 'insert') {
        return (payload) => {
          query.payload = payload
          return builder
        }
      }
      return () => builder
    },
  })
  return builder
}

const svc = {
  from(table) {
    if (table === 'automation_schedules') throw new Error('agenda')
    if (table === 'meta_whatsapp_instances') {
      return chain((query, single) => {
        const phone = query.filters.find(([column]) => column === 'phone_number_id')?.[1]
        return { data: single ? (instances[phone] ?? null) : [], error: null }
      })
    }
    if (table === 'automation_flows') {
      return chain((query) => {
        const company = query.filters.find(([column]) => column === 'company_id')?.[1]
        return { data: flows.filter((item) => item.company_id === company), error: null }
      })
    }
    return chain((query, single) => {
      if (query.payload) {
        const row = executions.find((item) => matches(item, query.filters))
        if (row) Object.assign(row, query.payload)
        return { error: null }
      }
      const found = executions.filter((item) => matches(item, query.filters))
      return single ? { data: found[0] ?? null, error: null } : { data: found, error: null }
    })
  },
  rpc: vi.fn(async (name, args) => {
    if (name !== 'process_meta_inbound_message') return { data: [], error: null }
    const key = `${args.p_instance_id}:${args.p_meta_message_id}`
    if (won.has(key)) return { data: { created: false, conversation_id: 'conv-1' }, error: null }
    won.add(key)
    return { data: { created: true, conversation_id: 'conv-1', message_id: 'msg-1' }, error: null }
  }),
}

vi.mock('../../../lib/automation/supabaseAdmin.js', () => ({
  getSupabaseAdmin: () => svc,
}))

const { default: handler } = await import('../webhook.js')

function payload(wamid, phone = '106540352242922') {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: phone },
          contacts: [{ wa_id: '5511999999999', profile: { name: 'Lead' } }],
          messages: [{
            from: '5511999999999',
            id: wamid,
            timestamp: '1739321024',
            type: 'text',
            text: { body: 'olá' },
          }],
        },
      }],
    }],
  }
}

function post(body) {
  const rawBody = Buffer.from(JSON.stringify(body))
  const res = { statusCode: null, body: null, status(code) { this.statusCode = code; return this }, json(data) { this.body = data; return this }, send(data) { this.body = data; return this } }
  return handler({ method: 'POST', headers: { 'x-hub-signature-256': 'sha256=ok' }, rawBody }, res).then(() => res)
}

beforeEach(() => {
  won.clear()
  executions = []
  processFlowAsync.mockReset()
  createExecution.mockReset()
  let queue = Promise.resolve()
  createExecution.mockImplementation((item, triggerData, companyId) => {
    const run = queue.then(() => {
      const duplicate = executions.some((row) =>
        row.company_id === companyId &&
        row.flow_id === item.id &&
        row.trigger_data?.channel === 'meta' &&
        row.trigger_data?.message_id === triggerData?.message_id &&
        row.trigger_data?.instance_id === triggerData?.instance_id
      )
      if (duplicate) throw Object.assign(new Error('duplicate'), { code: '23505' })
      const row = {
        id: `exec-${executions.length + 1}`,
        flow_id: item.id,
        company_id: companyId,
        trigger_data: triggerData,
        status: 'running',
        executed_nodes: [],
        locked_at: null,
      }
      executions.push(row)
      return row
    })
    queue = run.then(() => {}, () => {})
    return run
  })
})

describe('webhook Meta → gatilho', () => {
  it('mensagem inbound dispara só o fluxo Meta da empresa e da conexão', async () => {
    const res = await post(payload('wamid.ONE'))
    expect(res.statusCode).toBe(200)
    expect(executions.map((row) => row.flow_id)).toEqual([META_FLOW])
    expect(executions[0].status).toBe('running')
    expect(executions[0].trigger_data.channel).toBe('meta')
    expect(processFlowAsync).toHaveBeenCalledTimes(1)
  })

  it('webhook repetido e webhooks simultâneos não duplicam', async () => {
    await post(payload('wamid.ONE'))
    await post(payload('wamid.ONE'))
    won.delete(`${INSTANCE}:wamid.RACE`)
    await Promise.all([
      post(payload('wamid.RACE')),
      post(payload('wamid.RACE')),
    ])
    const ids = executions.map((row) => row.trigger_data.message_id)
    expect(ids.filter((id) => id === 'wamid.ONE')).toHaveLength(1)
    expect(ids.filter((id) => id === 'wamid.RACE')).toHaveLength(1)
  })

  it('mensagens distintas e a outra empresa seguem isoladas', async () => {
    await post(payload('wamid.ONE'))
    await post(payload('wamid.TWO'))
    await post(payload('wamid.OTHER', '106540352242923'))
    expect(executions.map((row) => [row.company_id, row.trigger_data.message_id])).toEqual([
      [COMPANY, 'wamid.ONE'],
      [COMPANY, 'wamid.TWO'],
      [OTHER_COMPANY, 'wamid.OTHER'],
    ])
  })

  it('created=false recupera execução ausente e não repete a já gravada', async () => {
    delete process.env.META_EXECUTION_DEDUP_INDEX
    try {
      await post(payload('wamid.LOST'))
      executions.splice(0, executions.length)
      processFlowAsync.mockClear()
      await post(payload('wamid.LOST'))
      expect(executions).toHaveLength(1)
      expect(processFlowAsync).toHaveBeenCalledTimes(1)
      executions[0].executed_nodes = ['node-1']
      executions[0].locked_at = 'locked'
      processFlowAsync.mockClear()
      await post(payload('wamid.LOST'))
      expect(executions).toHaveLength(1)
      expect(processFlowAsync).not.toHaveBeenCalled()
    } finally {
      delete process.env.META_EXECUTION_DEDUP_INDEX
    }
  })

  it('created=false concorrente gera uma execução e um percurso', async () => {
    delete process.env.META_EXECUTION_DEDUP_INDEX
    won.add(`${INSTANCE}:wamid.CONC`)
    let queue = Promise.resolve()
    createExecution.mockImplementation((item, triggerData, companyId) => {
      const run = queue.then(() => {
        if (executions.some((row) => row.trigger_data.message_id === 'wamid.CONC')) {
          throw Object.assign(new Error('duplicate'), { code: '23505' })
        }
        const row = {
          id: 'exec-conc',
          flow_id: item.id,
          company_id: companyId,
          trigger_data: triggerData,
          status: 'running',
          executed_nodes: [],
          locked_at: null,
        }
        executions.push(row)
        return row
      })
      queue = run.then(() => {}, () => {})
      return run
    })
    processFlowAsync.mockImplementation(async () => {
      const row = executions.find((item) => item.id === 'exec-conc')
      if (row) row.locked_at = 'locked'
    })
    try {
      await Promise.all([post(payload('wamid.CONC')), post(payload('wamid.CONC'))])
      expect(executions.filter((row) => row.trigger_data.message_id === 'wamid.CONC')).toHaveLength(1)
      expect(processFlowAsync).toHaveBeenCalledTimes(1)
    } finally {
      delete process.env.META_EXECUTION_DEDUP_INDEX
    }
  })

  it('status outbound não dispara gatilho', async () => {
    const body = {
      object: 'whatsapp_business_account',
      entry: [{
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: '106540352242922' },
            statuses: [{ id: 'wamid.OUT', status: 'delivered', timestamp: '1739321024' }],
          },
        }],
      }],
    }
    await post(body)
    expect(createExecution).not.toHaveBeenCalled()
  })
})
