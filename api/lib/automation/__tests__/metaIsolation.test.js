import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../executor.js', () => ({
  resumeFromNode: vi.fn(async () => ({ completed: true })),
  resumeClaimedExecution: vi.fn(),
  createExecution: vi.fn(),
  processFlowAsync: vi.fn(),
}))

import { scheduleEntityTypes, processMetaWaitTimeout } from '../../../automation/process-schedules'
import { delayResponseMarker, dueScheduleScopes, executionBelongsToRuntime, scheduleBelongsToRuntime, userInputMarker } from '../delaySchedule.js'
import { metaDedupRecoveryEnabled } from '../metaExecutionDedup.js'
import { dispatchMessageReceivedTrigger } from '../dispatchMessageReceivedTrigger.js'
import { resumeMetaAwaitingInput } from '../metaAwaitingResume.js'
import { createExecution, processFlowAsync } from '../executor.js'

const FLOW = {
  id: '55555555-5555-4555-8555-555555555555',
  is_active: true,
  nodes: [{
    type: 'start',
    data: { triggers: [{ enabled: true, type: 'message.received', config: { channel: 'meta', instanceId: 'inst-1' } }] },
  }],
}

function chain(run) {
  const query = { filters: [], payload: null }
  const builder = {
    select: () => builder,
    eq: (column, value) => { query.filters.push([column, value]); return builder },
    not: () => builder,
    is: () => builder,
    gte: () => builder,
    limit: () => builder,
    update: (payload) => { query.payload = payload; return builder },
    maybeSingle: () => Promise.resolve(run(query, true)),
    single: () => Promise.resolve(run(query, true)),
    then: (ok, fail) => Promise.resolve(run(query, false)).then(ok, fail),
  }
  return builder
}

describe('isolamento dos crons', () => {
  const previous = process.env.CRON_ENABLED
  afterEach(() => {
    if (previous === undefined) delete process.env.CRON_ENABLED
    else process.env.CRON_ENABLED = previous
  })

  it('PROD lê a fila legada e a fila Meta do próprio runtime', () => {
    process.env.CRON_ENABLED = 'true'
    expect(scheduleEntityTypes()).toEqual([
      'delay_resume',
      'delay_response_timeout',
      'meta_delay_resume',
      'meta_delay_response_timeout',
    ])
    expect(dueScheduleScopes()).toEqual([
      {
        entityTypes: ['delay_resume', 'delay_response_timeout'],
        runtimes: ['prod', null],
      },
      {
        entityTypes: ['meta_delay_resume', 'meta_delay_response_timeout'],
        runtimes: ['prod'],
      },
    ])
    expect(scheduleBelongsToRuntime({ entity_type: 'delay_resume', trigger_data: {} })).toBe(true)
    expect(scheduleBelongsToRuntime({ entity_type: 'meta_delay_resume', trigger_data: {} })).toBe(false)
    expect(scheduleBelongsToRuntime({
      entity_type: 'meta_delay_response_timeout',
      trigger_data: { runtime: 'prod' },
    })).toBe(true)
    expect(scheduleBelongsToRuntime({
      entity_type: 'delay_response_timeout',
      trigger_data: { runtime: 'dev' },
    })).toBe(false)
    expect(executionBelongsToRuntime({})).toBe(false)
    expect(executionBelongsToRuntime({ runtime: 'prod' })).toBe(true)
  })

  it('DEV só lê a fila meta e não pega a espera legada', () => {
    delete process.env.CRON_ENABLED
    expect(scheduleEntityTypes()).toEqual(['meta_delay_resume', 'meta_delay_response_timeout'])
    expect(scheduleBelongsToRuntime({ entity_type: 'meta_delay_resume', trigger_data: {} })).toBe(true)
    expect(scheduleBelongsToRuntime({
      entity_type: 'meta_delay_resume',
      trigger_data: { runtime: 'prod' },
    })).toBe(false)
    expect(scheduleBelongsToRuntime({ entity_type: 'delay_resume', trigger_data: {} })).toBe(false)
    expect(executionBelongsToRuntime({})).toBe(true)
    expect(executionBelongsToRuntime({ runtime: 'prod' })).toBe(false)
    expect(delayResponseMarker('uazapi')).toBe('_dev_awaiting_delay_response')
    expect(userInputMarker()).toBe('_dev_awaiting_input')
    process.env.CRON_ENABLED = 'true'
    expect(delayResponseMarker('uazapi')).toBe('_awaiting_delay_response')
    expect(delayResponseMarker('meta')).toBe('_meta_awaiting_delay_response')
    expect(userInputMarker()).toBe('_awaiting_input')
    expect(metaDedupRecoveryEnabled()).toBe(true)
  })

  it('PROD não abre execução Meta ao receber mensagem', async () => {
    process.env.CRON_ENABLED = 'true'
    const supabase = { from() { throw new Error('não consulta') } }
    const result = await dispatchMessageReceivedTrigger({
      companyId: '11111111-1111-4111-8111-111111111111',
      instanceId: '33333333-3333-4333-8333-333333333333',
      messageId: 'wamid.1',
      channel: 'meta',
      text: 'oi',
      direction: 'inbound',
    }, supabase)
    expect(result.createdExecutions).toBe(0)
    expect(processFlowAsync).not.toHaveBeenCalled()
  })

  it('PROD retoma espera Meta do próprio runtime', async () => {
    process.env.CRON_ENABLED = 'true'
    const row = {
      id: 'exec-1',
      flow_id: 'flow-x',
      company_id: '11111111-1111-4111-8111-111111111111',
      current_node_id: 'node-1',
      trigger_data: { channel: 'meta', runtime: 'prod' },
      variables: { _meta_awaiting_input: { node_id: 'node-1' } },
      timeout_at: null,
    }
    const builder = {
      select: () => builder,
      eq: () => builder,
      not: () => builder,
      in: () => builder,
      update: () => builder,
      limit: () => Promise.resolve({ data: [row], error: null }),
      maybeSingle: () => Promise.resolve({
        data: { id: row.flow_id, nodes: [], edges: [], company_id: row.company_id },
        error: null,
      }),
      then: (ok, fail) => Promise.resolve({ error: null }).then(ok, fail),
    }
    const supabase = { from: () => builder }
    await expect(resumeMetaAwaitingInput(supabase, {
      companyId: row.company_id,
      conversationId: 'conv-1',
      instanceId: '33333333-3333-4333-8333-333333333333',
      text: 'oi',
    })).resolves.not.toEqual({ resumed: false, blocked: true })
  })
})

describe('timeout e deduplicação Meta', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('timeout de pergunta conclui sem percorrer nós', async () => {
    const supabase = {
      from(table) {
        if (table === 'automation_executions') {
          return chain((query) => {
            if (query.payload) return { data: { id: 'exec-1' }, error: null }
            return {
              data: {
                id: 'exec-1',
                status: 'paused',
                company_id: 'co',
                variables: { _meta_awaiting_input: { node_id: 'q' } },
              },
              error: null,
            }
          })
        }
        return chain(() => ({ data: null, error: null }))
      },
    }
    const result = await processMetaWaitTimeout({
      id: 'sched',
      execution_id: 'exec-1',
      company_id: 'co',
      entity_id: 'q',
    }, supabase)
    expect(result.skipped).toBe(false)
  })

  it('dois disparos simultâneos geram um percurso', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111'
    const stored = []
    let queue = Promise.resolve()
    createExecution.mockImplementation(() => {
      const run = queue.then(() => {
        if (stored.length > 0) throw Object.assign(new Error('duplicate'), { code: '23505' })
        stored.push({
          id: 'exec-race',
          flow_id: FLOW.id,
          company_id: companyId,
          status: 'running',
          executed_nodes: [],
          locked_at: null,
          trigger_data: { channel: 'meta', message_id: 'wamid.RACE', instance_id: 'inst-1' },
          variables: {},
        })
        return stored[0]
      })
      queue = run.then(() => {}, () => {})
      return run
    })
    processFlowAsync.mockImplementation(async () => {
      stored[0].locked_at = 'locked'
    })
    const supabase = {
      from(table) {
        if (table === 'automation_flows') return chain(() => ({ data: [FLOW], error: null }))
        return chain((_query, single) => (
          single ? { data: stored[0] ?? null, error: null } : { data: stored, error: null }
        ))
      },
    }
    const event = {
      companyId,
      instanceId: 'inst-1',
      messageId: 'wamid.RACE',
      channel: 'meta',
      direction: 'inbound',
      sender_type: 'lead',
      text: 'olá',
    }
    await Promise.all([
      dispatchMessageReceivedTrigger(event, supabase),
      dispatchMessageReceivedTrigger(event, supabase),
    ])
    expect(stored).toHaveLength(1)
    expect(processFlowAsync).toHaveBeenCalledTimes(1)
  })

  it('23505 recupera a execução parada antes do motor e não duplica o que já andou', async () => {
    const rows = [{
      id: 'exec-1',
      flow_id: FLOW.id,
      company_id: '11111111-1111-4111-8111-111111111111',
      status: 'running',
      executed_nodes: [],
      locked_at: null,
      trigger_data: { channel: 'meta', message_id: 'wamid.ONE', instance_id: 'inst-1' },
      variables: {},
    }]
    let lookups = 0
    createExecution.mockRejectedValue(Object.assign(new Error('duplicate'), { code: '23505' }))
    const supabase = {
      from(table) {
        if (table === 'automation_flows') {
          return chain(() => ({ data: [FLOW], error: null }))
        }
        return chain((query, single) => {
          if (!single) return { data: rows, error: null }
          lookups += 1
          if (lookups === 1) return { data: null, error: null }
          return { data: rows[0], error: null }
        })
      },
    }
    const first = await dispatchMessageReceivedTrigger({
      companyId: '11111111-1111-4111-8111-111111111111',
      instanceId: 'inst-1',
      messageId: 'wamid.ONE',
      channel: 'meta',
      direction: 'inbound',
      sender_type: 'lead',
      text: 'olá',
    }, supabase)
    expect(first.existingExecutions).toBe(1)
    expect(processFlowAsync).toHaveBeenCalledTimes(1)

    rows[0].executed_nodes = ['node-1']
    rows[0].locked_at = 'locked'
    await dispatchMessageReceivedTrigger({
      companyId: '11111111-1111-4111-8111-111111111111',
      instanceId: 'inst-1',
      messageId: 'wamid.ONE',
      channel: 'meta',
      direction: 'inbound',
      sender_type: 'lead',
      text: 'olá',
    }, supabase)
    expect(processFlowAsync).toHaveBeenCalledTimes(1)
  })
})
