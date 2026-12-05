import { describe, it, expect, vi, beforeEach } from 'vitest'

const processFlowAsync = vi.fn()
const createExecution = vi.fn()

vi.mock('../executor.js', () => ({
  createExecution: (...args) => createExecution(...args),
  processFlowAsync: (...args) => processFlowAsync(...args),
}))

import { matchesMessageReceived } from '../triggerEvaluator.js'
import { dispatchMessageReceivedTrigger } from '../dispatchMessageReceivedTrigger.js'

const COMPANY_A = '11111111-1111-4111-8111-111111111111'
const COMPANY_B = '22222222-2222-4222-8222-222222222222'
const META_INSTANCE = '33333333-3333-4333-8333-333333333333'
const OTHER_INSTANCE = '44444444-4444-4444-8444-444444444444'
const META_FLOW = '55555555-5555-4555-8555-555555555555'
const UAZAPI_FLOW = '66666666-6666-4666-8666-666666666666'

function flow(id, companyId, channel, instanceId) {
  return {
    id,
    company_id: companyId,
    is_active: true,
    is_over_plan: false,
    nodes: [{
      id: 'start',
      type: 'start',
      data: {
        triggers: [{
          enabled: true,
          type: 'message.received',
          config: channel ? { channel, instanceId } : { instanceId },
        }],
      },
    }],
    edges: [],
  }
}

const flows = [
  flow(META_FLOW, COMPANY_A, 'meta', META_INSTANCE),
  flow(UAZAPI_FLOW, COMPANY_A, null, 'uazapi-instance'),
  flow('77777777-7777-4777-8777-777777777777', COMPANY_B, 'meta', META_INSTANCE),
]

let executions

function matches(row, filters) {
  return filters.every(([column, value]) => {
    if (column === 'company_id') return row.company_id === value
    if (column === 'flow_id') return row.flow_id === value
    if (column === 'id') return row.id === value
    if (column === 'status') return row.status === value
    if (column === 'trigger_data->>channel') return row.trigger_data?.channel === value
    if (column === 'trigger_data->>message_id') return row.trigger_data?.message_id === value
    if (column === 'trigger_data->>instance_id') return row.trigger_data?.instance_id === value
    return true
  })
}

function chain(run) {
  const query = { filters: [], payload: null }
  const builder = {
    select: () => builder,
    eq: (column, value) => { query.filters.push([column, value]); return builder },
    gte: () => builder,
    limit: () => builder,
    is: () => builder,
    update: (payload) => { query.payload = payload; return builder },
    maybeSingle: () => Promise.resolve(run(query, true)),
    then: (ok, fail) => Promise.resolve(run(query, false)).then(ok, fail),
  }
  return builder
}

function supabaseFor(companyId) {
  return {
    from(table) {
      if (table === 'automation_schedules') {
        throw new Error('agenda não pode ser criada na entrada Meta')
      }
      if (table === 'automation_flows') {
        return chain((query) => {
          const company = query.filters.find(([column]) => column === 'company_id')?.[1] ?? companyId
          return {
            data: flows.filter((item) => item.company_id === company && item.is_active),
            error: null,
          }
        })
      }
      return chain((query, single) => {
        if (query.payload) {
          const row = executions.find((item) => matches(item, query.filters))
          if (row) Object.assign(row, query.payload)
          return { error: null }
        }
        const found = executions.filter((item) => matches(item, query.filters))
        if (single) return { data: found[0] ?? null, error: null }
        return { data: found, error: null }
      })
    },
  }
}

function supabaseWithMetaLead({ conversationLead, ownedLead }) {
  const base = supabaseFor(COMPANY_A)
  return {
    from(table) {
      if (table === 'meta_conversations') {
        return chain(() => ({
          data: conversationLead ? { lead_id: conversationLead } : null,
          error: null,
        }))
      }
      if (table === 'leads') {
        return chain((query) => {
          const id = query.filters.find(([column]) => column === 'id')?.[1]
          const company = query.filters.find(([column]) => column === 'company_id')?.[1]
          const owned = ownedLead
            && Number(id) === Number(ownedLead)
            && company === COMPANY_A
          return { data: owned ? { id: ownedLead } : null, error: null }
        })
      }
      return base.from(table)
    },
  }
}

function metaEvent(overrides = {}) {
  return {
    companyId: COMPANY_A,
    conversationId: '88888888-8888-4888-8888-888888888888',
    instanceId: META_INSTANCE,
    messageId: 'wamid.ONE',
    channel: 'meta',
    text: 'olá',
    direction: 'inbound',
    from_agent: false,
    sender_type: 'lead',
    origin: 'meta',
    is_from_me: false,
    ...overrides,
  }
}

beforeEach(() => {
  executions = []
  processFlowAsync.mockReset()
  processFlowAsync.mockImplementation(async (_flow, execution) => {
    execution.locked_at = 'locked'
  })
  createExecution.mockReset()
  createExecution.mockImplementation(async (item, triggerData, companyId) => {
    const row = {
      id: `exec-${executions.length + 1}`,
      flow_id: item.id,
      company_id: companyId,
      trigger_data: triggerData,
      status: 'running',
    }
    executions.push(row)
    return row
  })
})

describe('gatilho message.received da API Oficial', () => {
  it('casa fluxo Meta da conexão e não casa Uazapi, outra conexão ou canal ausente', () => {
    const inbound = {
      channel: 'meta',
      instance_id: META_INSTANCE,
      direction: 'inbound',
      sender_type: 'lead',
      text: 'olá',
    }
    expect(matchesMessageReceived(
      { config: { channel: 'meta', instanceId: META_INSTANCE } },
      inbound,
    )).toBe(true)
    expect(matchesMessageReceived(
      { config: { instanceId: 'uazapi-instance' } },
      inbound,
    )).toBe(false)
    expect(matchesMessageReceived(
      { config: { channel: 'meta', instanceId: OTHER_INSTANCE } },
      inbound,
    )).toBe(false)
    expect(matchesMessageReceived(
      { config: { channel: 'meta' } },
      inbound,
    )).toBe(false)
    expect(matchesMessageReceived(
      { config: { instanceId: 'uazapi-instance' } },
      { ...inbound, channel: 'whatsapp', instance_id: 'uazapi-instance' },
    )).toBe(true)
    expect(matchesMessageReceived(
      { config: { channel: '', instanceId: 'uazapi-instance' } },
      { ...inbound, channel: 'whatsapp', instance_id: 'uazapi-instance' },
    )).toBe(true)
  })

  it.each(['outbound', 'agent', 'system'])('origem %s não casa', (kind) => {
    const data = {
      channel: 'meta',
      instance_id: META_INSTANCE,
      direction: kind === 'outbound' ? 'outbound' : 'inbound',
      from_agent: kind === 'agent',
      sender_type: kind === 'system' ? 'system' : kind === 'agent' ? 'agent' : 'lead',
      origin: kind === 'system' ? 'system' : 'meta',
      is_from_me: kind !== 'lead',
    }
    expect(matchesMessageReceived(
      { config: { channel: 'meta', instanceId: META_INSTANCE } },
      data,
    )).toBe(false)
  })

  it('cria uma execução concluída do fluxo Meta e não percorre nós nem agenda', async () => {
    const result = await dispatchMessageReceivedTrigger(metaEvent(), supabaseFor(COMPANY_A))

    expect(result.createdExecutions).toBe(1)
    expect(createExecution).toHaveBeenCalledTimes(1)
    expect(createExecution.mock.calls[0][0].id).toBe(META_FLOW)
    expect(processFlowAsync).toHaveBeenCalledTimes(1)
    expect(executions).toHaveLength(1)
    expect(executions[0].status).toBe('running')
    expect(executions[0].company_id).toBe(COMPANY_A)
    expect(executions[0].trigger_data.instance_id).toBe(META_INSTANCE)
  })

  it('não repete a mesma mensagem e processa a mensagem seguinte', async () => {
    const supabase = supabaseFor(COMPANY_A)
    await dispatchMessageReceivedTrigger(metaEvent(), supabase)
    const repeated = await dispatchMessageReceivedTrigger(metaEvent(), supabase)
    const next = await dispatchMessageReceivedTrigger(metaEvent({ messageId: 'wamid.TWO' }), supabase)

    expect(repeated.existingExecutions).toBe(1)
    expect(next.createdExecutions).toBe(1)
    expect(executions.map((row) => row.trigger_data.message_id)).toEqual(['wamid.ONE', 'wamid.TWO'])
    expect(processFlowAsync).toHaveBeenCalledTimes(2)
  })

  it('grava o lead da conversa Meta da mesma empresa', async () => {
    const result = await dispatchMessageReceivedTrigger(
      metaEvent(),
      supabaseWithMetaLead({ conversationLead: 40861, ownedLead: 40861 }),
    )

    expect(result.createdExecutions).toBe(1)
    expect(createExecution.mock.calls[0][1].lead_id).toBe(40861)
    expect(createExecution.mock.calls[0][0].id).toBe(META_FLOW)
  })

  it('não usa lead de outra empresa nem inventa lead', async () => {
    const result = await dispatchMessageReceivedTrigger(
      metaEvent(),
      supabaseWithMetaLead({ conversationLead: 40861, ownedLead: null }),
    )

    expect(result.createdExecutions).toBe(1)
    expect(createExecution.mock.calls[0][1].lead_id).toBeNull()
  })

  it('mantém o lead informado pela Uazapi', async () => {
    const result = await dispatchMessageReceivedTrigger({
      companyId: COMPANY_A,
      leadId: 42,
      instanceId: 'uazapi-instance',
      messageId: 'uaz-1',
      text: 'olá',
      direction: 'inbound',
      sender_type: 'lead',
    }, supabaseFor(COMPANY_A))

    expect(result.createdExecutions).toBe(1)
    expect(createExecution.mock.calls[0][0].id).toBe(UAZAPI_FLOW)
    expect(createExecution.mock.calls[0][1].lead_id).toBe(42)
    expect(processFlowAsync).toHaveBeenCalledTimes(1)
    expect(executions[0].status).toBe('running')
  })

})
