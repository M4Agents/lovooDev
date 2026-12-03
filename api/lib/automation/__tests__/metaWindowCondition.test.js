import { describe, it, expect } from 'vitest'
import { evaluateCondition } from '../conditionEval.js'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER_COMPANY = '22222222-2222-4222-8222-222222222222'
const INSTANCE = '33333333-3333-4333-8333-333333333333'
const OTHER_INSTANCE = '44444444-4444-4444-8444-444444444444'
const CONV = '88888888-8888-4888-8888-888888888888'
const OTHER_CONV = '99999999-9999-4999-8999-999999999999'

function hoursAgo(hours) {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString()
}

function createDb(inbound) {
  const calls = []
  const client = {
    calls,
    from(table) {
      const filters = []
      const builder = {
        select: () => builder,
        eq(column, value) { filters.push([column, value]); return builder },
        is: () => builder,
        not: () => builder,
        order: () => builder,
        limit: () => builder,
        maybeSingle() {
          calls.push({ table, filters: filters.slice() })
          return Promise.resolve(resolve(table, filters))
        },
        then(ok, fail) {
          calls.push({ table, filters: filters.slice() })
          return Promise.resolve(resolve(table, filters)).then(ok, fail)
        },
      }
      return builder
    },
  }

  function get(filters, column) {
    return filters.find(([name]) => name === column)?.[1]
  }

  function ownConversation(filters) {
    return get(filters, 'company_id') === COMPANY
      && get(filters, 'instance_id') === INSTANCE
      && get(filters, 'lead_id') === 42
      && (!get(filters, 'id') || get(filters, 'id') === CONV)
  }

  function resolve(table, filters) {
    if (table === 'chat_messages') {
      return { data: [{ created_at: hoursAgo(1) }], error: null }
    }
    if (table === 'meta_conversations') {
      return { data: ownConversation(filters) ? { id: CONV } : null, error: null }
    }
    if (table === 'meta_messages') {
      const own = get(filters, 'company_id') === COMPANY
        && get(filters, 'instance_id') === INSTANCE
        && get(filters, 'conversation_id') === CONV
      if (!own || inbound.current == null) return { data: null, error: inbound.error || null }
      return { data: { provider_timestamp: inbound.current }, error: null }
    }
    return { data: null, error: null }
  }

  return client
}

function context(extra = {}) {
  return { companyId: COMPANY, leadId: 42, conversationId: CONV, ...extra }
}

function condition(config) {
  return { id: 'cond', data: { config: { instanceId: INSTANCE, ...config } } }
}

async function states(db, ctx = context()) {
  const operators = ['is_open', 'is_closed', 'is_unknown']
  const results = []
  for (const operator of operators) {
    results.push(await evaluateCondition(condition({ type: 'meta_window', operator }), ctx, db))
  }
  return results.map(item => item.result)
}

describe('condição da janela Meta', () => {
  it('abre, fecha e deixa desconhecida em caminhos exclusivos', async () => {
    const inbound = { current: hoursAgo(1) }
    const db = createDb(inbound)
    expect(await states(db)).toEqual([true, false, false])

    inbound.current = hoursAgo(25)
    expect(await states(createDb(inbound))).toEqual([false, true, false])

    inbound.current = null
    expect(await states(createDb(inbound))).toEqual([false, false, true])

    inbound.current = hoursAgo(-1)
    expect(await states(createDb(inbound))).toEqual([false, false, true])
  })

  it('recalcula a janela expirada durante a espera', async () => {
    const inbound = { current: hoursAgo(1) }
    const db = createDb(inbound)
    const open = await evaluateCondition(condition({ type: 'meta_window', operator: 'is_open' }), context(), db)
    expect(open.result).toBe(true)

    inbound.current = hoursAgo(25)
    const later = await evaluateCondition(condition({ type: 'meta_window', operator: 'is_open' }), context(), db)
    const closed = await evaluateCondition(condition({ type: 'meta_window', operator: 'is_closed' }), context(), db)
    expect(later.result).toBe(false)
    expect(closed.result).toBe(true)
  })

  it('reabre a janela quando chega um inbound novo', async () => {
    const inbound = { current: hoursAgo(25) }
    const db = createDb(inbound)
    const expired = await evaluateCondition(condition({ type: 'meta_window', operator: 'is_open' }), context(), db)
    inbound.current = hoursAgo(1)
    const reopened = await evaluateCondition(condition({ type: 'meta_window', operator: 'is_open' }), context(), db)
    expect(expired.result).toBe(false)
    expect(reopened.result).toBe(true)
  })

  it('isola a leitura por empresa, lead e conexão', async () => {
    const inbound = { current: hoursAgo(1) }
    const foreign = [
      context({ companyId: OTHER_COMPANY }),
      context({ leadId: 99 }),
      context({ conversationId: OTHER_CONV }),
      context(),
    ]
    const instanceIds = [INSTANCE, INSTANCE, INSTANCE, OTHER_INSTANCE]
    for (let index = 0; index < foreign.length; index += 1) {
      const db = createDb(inbound)
      const result = await evaluateCondition(
        condition({ type: 'meta_window', operator: 'is_open', instanceId: instanceIds[index] }),
        foreign[index],
        db,
      )
      expect(result.result).toBe(false)
      expect(db.calls.some(call => call.table === 'meta_messages')).toBe(false)
    }

    const db = createDb(inbound)
    const own = await evaluateCondition(condition({ type: 'meta_window', operator: 'is_open' }), context(), db)
    expect(own.result).toBe(true)
    for (const call of db.calls) {
      const value = (column) => call.filters.find(([name]) => name === column)?.[1]
      expect(value('company_id')).toBe(COMPANY)
      expect(value('instance_id')).toBe(INSTANCE)
      if (call.table === 'meta_conversations') expect(value('lead_id')).toBe(42)
      if (call.table === 'meta_messages') expect(value('conversation_id')).toBe(CONV)
    }
  })

  it('preserva a última interação da Uazapi e lê a Meta só quando escolhida', async () => {
    const uazapiDb = createDb({ current: hoursAgo(1) })
    const uazapi = await evaluateCondition(condition({
      type: 'last_interaction',
      operator: 'is_newer_than',
      value: 2,
      unit: 'hours',
      instanceId: undefined,
    }), context({ channel: 'meta' }), uazapiDb)
    expect(uazapi.result).toBe(true)
    expect(uazapiDb.calls.map(call => call.table)).toEqual(['chat_messages'])

    const metaDb = createDb({ current: hoursAgo(30) })
    const meta = await evaluateCondition(condition({
      type: 'last_interaction',
      channel: 'meta',
      operator: 'is_older_than',
      value: 1,
      unit: 'days',
    }), context(), metaDb)
    expect(meta.result).toBe(true)
    expect(metaDb.calls.map(call => call.table)).toEqual(['meta_conversations', 'meta_messages'])
  })

  it('não presume janela quando a conexão não foi escolhida', async () => {
    const db = createDb({ current: hoursAgo(1) })
    const open = await evaluateCondition(
      { id: 'cond', data: { config: { type: 'meta_window', operator: 'is_open' } } },
      context(),
      db,
    )
    const unknown = await evaluateCondition(
      { id: 'cond', data: { config: { type: 'meta_window', operator: 'is_unknown' } } },
      context(),
      db,
    )
    expect(open.result).toBe(false)
    expect(unknown.result).toBe(false)
    expect(db.calls).toHaveLength(0)
  })
})
