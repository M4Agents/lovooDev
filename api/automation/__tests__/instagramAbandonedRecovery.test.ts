import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { performance } from 'node:perf_hooks'

vi.mock('../../lib/automation/supabaseAdmin.js', () => ({
  getSupabaseAdmin: () => {
    const client = (globalThis as { __igRecoveryClient?: unknown }).__igRecoveryClient
    if (!client) throw new Error('cliente de teste ausente')
    return client
  },
}))

import handler, { markAbandonedExecutionsFailed } from '../process-instagram-triggers'

const NOW = '2026-12-14T13:00:00.000Z'
const OLD = '2026-12-14T12:00:00.000Z'
const RECENT_START = '2026-12-14T12:50:00.000Z'
const EXACT_20 = '2026-12-14T12:40:00.000Z'
const EXACT_10 = '2026-12-14T12:50:00.000Z'
const JUST_UNDER_10 = '2026-12-14T12:49:59.999Z'
const EXPIRED_LOCK = '2026-12-14T12:40:00.000Z'
const OTHER_EXPIRED_LOCK = '2026-12-14T12:30:00.000Z'
const FRESH_LOCK = '2026-12-14T12:55:00.000Z'
const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER_COMPANY = '22222222-2222-4222-8222-222222222222'

type Row = {
  id: string
  company_id: string
  flow_id: string
  status: string
  started_at: string
  locked_at: string | null
  locked_by: string | null
  completed_at: string | null
  error_message: string | null
  trigger_data: { channel?: string, runtime?: string }
}

type Filter = { op: string, column: string, value: unknown }

type DbOptions = {
  failRead?: 'null' | 'expired' | null
  readErrorMessage?: string
  failWrite?: boolean
  failWriteIds?: string[]
  afterFirstSelect?: (rows: Row[]) => void
  afterSelect?: (kind: 'null' | 'expired', rows: Row[]) => void
  onOperation?: () => void
  onBuild?: () => void
  hangUntilAbort?: 'null' | 'expired'
  throwRead?: 'null' | 'expired'
}

function row(partial: Partial<Row> & Pick<Row, 'id'>): Row {
  return {
    company_id: COMPANY,
    flow_id: 'flow-1',
    status: 'running',
    started_at: OLD,
    locked_at: null,
    locked_by: null,
    completed_at: null,
    error_message: null,
    trigger_data: { channel: 'instagram', runtime: 'prod' },
    ...partial,
  }
}

function createDb(initial: Row[], options: DbOptions = {}) {
  const rows = initial.map((item) => ({
    ...item,
    trigger_data: { ...item.trigger_data },
  }))
  const operations: Array<{
    op: string
    filters: Filter[]
    orders: string[]
    columns: string | null
    signal: AbortSignal | null
  }> = []
  const updatedIds: string[] = []
  let selects = 0
  let appliedUpdates = 0

  function current(target: Row, column: string) {
    if (column === 'trigger_data->>channel') return target.trigger_data.channel
    if (column === 'trigger_data->>runtime') return target.trigger_data.runtime
    return (target as Record<string, unknown>)[column]
  }

  function matches(target: Row, filters: Filter[]) {
    return filters.every((filter) => {
      const value = current(target, filter.column)
      if (filter.op === 'eq') return value === filter.value
      if (filter.op === 'is') return value === filter.value
      if (filter.op === 'lte') return value != null && String(value) <= String(filter.value)
      if (filter.op === 'lt') return value != null && String(value) < String(filter.value)
      return false
    })
  }

  function execute(state: {
    op: string
    filters: Filter[]
    orders: string[]
    columns: string | null
    signal: AbortSignal | null
    payload: Partial<Row> | null
    limit: number | null
  }) {
    options.onOperation?.()
    operations.push({
      op: state.op,
      filters: state.filters.map((filter) => ({ ...filter })),
      orders: [...state.orders],
      columns: state.columns,
      signal: state.signal,
    })
    if (state.filters.some((filter) => filter.op === 'or')) {
      return { data: null, error: { message: 'or filter is not used by this recovery' } }
    }

    if (state.op === 'select') {
      selects += 1
      const kind = state.filters.some((filter) => filter.op === 'is' && filter.column === 'locked_at')
        ? 'null'
        : 'expired'
      if (options.throwRead === kind) throw new Error('select threw')
      if (options.failRead === kind) {
        return { data: null, error: { message: options.readErrorMessage ?? `read ${kind} failed` } }
      }

      const found = rows
        .filter((item) => matches(item, state.filters))
        .sort((left, right) => {
          for (const column of state.orders) {
            const compared = String(current(left, column) ?? '').localeCompare(String(current(right, column) ?? ''))
            if (compared !== 0) return compared
          }
          return 0
        })
        .slice(0, state.limit ?? rows.length)
        .map((item) => ({
          id: item.id,
          company_id: item.company_id,
          locked_at: item.locked_at,
          locked_by: item.locked_by,
        }))

      options.afterSelect?.(kind, rows)
      if (selects === 1 && options.afterFirstSelect) options.afterFirstSelect(rows)
      return { data: found, error: null }
    }

    const id = state.filters.find((filter) => filter.op === 'eq' && filter.column === 'id')?.value
    if (options.failWrite || options.failWriteIds?.includes(String(id))) {
      return { data: null, error: { message: 'write failed' } }
    }

    const matched = rows.filter((item) => matches(item, state.filters))
    for (const item of matched) {
      Object.assign(item, state.payload)
      appliedUpdates += 1
      updatedIds.push(item.id)
    }
    return { data: matched.map((item) => ({ id: item.id })), error: null }
  }

  return {
    rows,
    operations,
    updatedIds,
    appliedUpdates: () => appliedUpdates,
    client: {
      from(table: string) {
        options.onBuild?.()
        if (table !== 'automation_executions') throw new Error(`unexpected table ${table}`)
        const state = {
          op: 'select',
          filters: [] as Filter[],
          orders: [] as string[],
          columns: null as string | null,
          signal: null as AbortSignal | null,
          payload: null as Partial<Row> | null,
          limit: null as number | null,
        }
        const builder: Record<string, unknown> = {
          select: (columns?: string) => {
            state.columns = columns ?? null
            return builder
          },
          update: (payload: Partial<Row>) => {
            state.op = 'update'
            state.payload = payload
            return builder
          },
          eq: (column: string, value: unknown) => {
            state.filters.push({ op: 'eq', column, value })
            return builder
          },
          lte: (column: string, value: unknown) => {
            state.filters.push({ op: 'lte', column, value })
            return builder
          },
          lt: (column: string, value: unknown) => {
            state.filters.push({ op: 'lt', column, value })
            return builder
          },
          is: (column: string, value: unknown) => {
            state.filters.push({ op: 'is', column, value })
            return builder
          },
          or: (value: string) => {
            state.filters.push({ op: 'or', column: 'or', value })
            return builder
          },
          order: (column: string) => {
            state.orders.push(column)
            return builder
          },
          limit: (value: number) => {
            state.limit = value
            return builder
          },
          abortSignal: (signal: AbortSignal) => {
            state.signal = signal
            return builder
          },
          then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
            const kind = state.filters.some((filter) => filter.op === 'is' && filter.column === 'locked_at')
              ? 'null'
              : 'expired'
            if (state.op === 'select' && options.hangUntilAbort === kind && state.signal) {
              return new Promise((_resolve, rejectPromise) => {
                state.signal?.addEventListener('abort', () => rejectPromise(new Error('aborted')), { once: true })
              }).then(resolve, reject)
            }
            return Promise.resolve(execute(state)).then(resolve, reject)
          },
        }
        return builder
      },
    },
  }
}

function useClock() {
  let clock = 0
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  return {
    advance(ms: number) {
      clock += ms
    },
  }
}

function chainClient(handlers: {
  onExecutionsSelect?: () => void
  onSchedulesSelect?: () => void
}) {
  return {
    from(table: string) {
      const state = { op: 'select' }
      const builder: Record<string, unknown> = {
        select: () => builder,
        update: () => {
          state.op = 'update'
          return builder
        },
        eq: () => builder,
        lte: () => builder,
        lt: () => builder,
        is: () => builder,
        not: () => builder,
        or: () => builder,
        order: () => builder,
        limit: () => builder,
        abortSignal: () => builder,
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
          if (table === 'automation_executions' && state.op === 'select') handlers.onExecutionsSelect?.()
          if (table === 'automation_schedules' && state.op === 'select') handlers.onSchedulesSelect?.()
          return Promise.resolve({ data: [], error: null }).then(resolve, reject)
        },
      }
      return builder
    },
  }
}

describe('markAbandonedExecutionsFailed', () => {
  beforeEach(() => {
    process.env.CRON_ENABLED = 'true'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    delete process.env.CRON_ENABLED
    delete (globalThis as { __igRecoveryClient?: unknown }).__igRecoveryClient
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('marca failed a execução Instagram sem lock e com mais de 20 minutos', async () => {
    const db = createDb([row({ id: 'null-lock' })])

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows[0]).toMatchObject({
      status: 'failed',
      error_message: 'ig_triggers_stuck_recovery: execution running abandonada',
      completed_at: NOW,
    })
    expect(db.operations.some((operation) => operation.filters.some((filter) => filter.op === 'or'))).toBe(false)
    expect(db.operations.find((operation) => operation.op === 'select')?.columns).toBe('id, company_id, locked_at, locked_by')
  })

  it('marca failed a execução Instagram com lock expirado', async () => {
    const db = createDb([row({ id: 'expired-lock', locked_at: EXPIRED_LOCK, locked_by: 'lk_old' })])

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows[0].status).toBe('failed')
    expect(db.appliedUpdates()).toBe(1)
    const update = db.operations.find((operation) => operation.op === 'update')
    expect(update?.filters).toEqual(expect.arrayContaining([
      { op: 'eq', column: 'locked_at', value: EXPIRED_LOCK },
      { op: 'eq', column: 'locked_by', value: 'lk_old' },
      { op: 'lt', column: 'locked_at', value: EXACT_10 },
    ]))
  })

  it('não altera execução com lock recente', async () => {
    const db = createDb([row({ id: 'fresh-lock', locked_at: FRESH_LOCK, locked_by: 'lk_live' })])

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows[0].status).toBe('running')
    expect(db.appliedUpdates()).toBe(0)
  })

  it('não altera execução com menos de 20 minutos', async () => {
    const db = createDb([row({ id: 'young', started_at: RECENT_START })])

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows[0].status).toBe('running')
  })

  it('não altera execução que recebe lock depois da seleção', async () => {
    const db = createDb([row({ id: 'raced-lock' })], {
      afterFirstSelect: (items) => {
        items[0].locked_at = FRESH_LOCK
        items[0].locked_by = 'lk_live'
      },
    })

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows[0].status).toBe('running')
    expect(db.rows[0].locked_at).toBe(FRESH_LOCK)
  })

  it('não altera outro timestamp expirado nem outro locked_by', async () => {
    const swappedTime = createDb([row({ id: 'swap-time', locked_at: EXPIRED_LOCK, locked_by: 'lk_old' })], {
      afterSelect: (kind, items) => {
        if (kind === 'expired') items[0].locked_at = OTHER_EXPIRED_LOCK
      },
    })
    await markAbandonedExecutionsFailed(swappedTime.client, NOW)
    expect(swappedTime.rows[0].status).toBe('running')
    expect(swappedTime.rows[0].locked_at).toBe(OTHER_EXPIRED_LOCK)

    const swappedHolder = createDb([row({ id: 'swap-holder', locked_at: EXPIRED_LOCK, locked_by: 'lk_old' })], {
      afterSelect: (kind, items) => {
        if (kind === 'expired') items[0].locked_by = 'lk_other'
      },
    })
    await markAbandonedExecutionsFailed(swappedHolder.client, NOW)
    expect(swappedHolder.rows[0].status).toBe('running')
    expect(swappedHolder.rows[0].locked_by).toBe('lk_other')
  })

  it('atualiza lock nulo com locked_by nulo', async () => {
    const db = createDb([row({ id: 'both-null', locked_at: null, locked_by: null })])

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows[0].status).toBe('failed')
    const update = db.operations.find((operation) => operation.op === 'update')
    expect(update?.filters).toEqual(expect.arrayContaining([
      { op: 'is', column: 'locked_at', value: null },
      { op: 'is', column: 'locked_by', value: null },
    ]))
  })

  it('trata o instante exato de 10 e de 20 minutos', async () => {
    const exactLock = createDb([row({ id: 'exact-lock', locked_at: EXACT_10, locked_by: 'lk_edge' })])
    const olderLock = createDb([row({ id: 'older-lock', locked_at: JUST_UNDER_10, locked_by: 'lk_old' })])
    const exactAge = createDb([row({ id: 'exact-age', started_at: EXACT_20 })])
    const youngerAge = createDb([row({ id: 'younger-age', started_at: '2026-12-14T12:40:00.001Z' })])

    await markAbandonedExecutionsFailed(exactLock.client, NOW)
    await markAbandonedExecutionsFailed(olderLock.client, NOW)
    await markAbandonedExecutionsFailed(exactAge.client, NOW)
    await markAbandonedExecutionsFailed(youngerAge.client, NOW)

    expect(exactLock.rows[0].status).toBe('running')
    expect(olderLock.rows[0].status).toBe('failed')
    expect(exactAge.rows[0].status).toBe('failed')
    expect(youngerAge.rows[0].status).toBe('running')
  })

  it('não altera execução cujo status muda depois da seleção', async () => {
    const db = createDb([row({ id: 'raced-status' })], {
      afterFirstSelect: (items) => {
        items[0].status = 'paused'
      },
    })

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows[0].status).toBe('paused')
    expect(db.appliedUpdates()).toBe(0)
  })

  it('não altera execução de WhatsApp nem de outro canal', async () => {
    const db = createDb([
      row({ id: 'whatsapp', trigger_data: { channel: 'whatsapp', runtime: 'prod' } }),
      row({ id: 'meta', trigger_data: { channel: 'meta', runtime: 'prod' } }),
    ])

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows.map((item) => item.status)).toEqual(['running', 'running'])
  })

  it('isola DEV e PROD', async () => {
    const asProd = createDb([
      row({ id: 'prod-row', trigger_data: { channel: 'instagram', runtime: 'prod' } }),
      row({ id: 'dev-row', trigger_data: { channel: 'instagram', runtime: 'dev' } }),
    ])
    await markAbandonedExecutionsFailed(asProd.client, NOW)
    expect(asProd.rows.find((item) => item.id === 'prod-row')?.status).toBe('failed')
    expect(asProd.rows.find((item) => item.id === 'dev-row')?.status).toBe('running')

    delete process.env.CRON_ENABLED
    const asDev = createDb([
      row({ id: 'prod-row', trigger_data: { channel: 'instagram', runtime: 'prod' } }),
      row({ id: 'dev-row', trigger_data: { channel: 'instagram', runtime: 'dev' } }),
    ])
    await markAbandonedExecutionsFailed(asDev.client, NOW)
    expect(asDev.rows.find((item) => item.id === 'prod-row')?.status).toBe('running')
    expect(asDev.rows.find((item) => item.id === 'dev-row')?.status).toBe('failed')
  })

  it('não altera execução sem runtime', async () => {
    const db = createDb([row({
      id: 'legacy',
      trigger_data: { channel: 'instagram' },
    })])

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows[0].status).toBe('running')
  })

  it('isola company_id e não atualiza quando a empresa diverge', async () => {
    const db = createDb([
      row({ id: 'tenant-a', company_id: COMPANY }),
      row({ id: 'tenant-b', company_id: OTHER_COMPANY }),
    ], {
      afterSelect: (_kind, items) => {
        const tenant = items.find((item) => item.id === 'tenant-a')
        if (tenant) tenant.company_id = OTHER_COMPANY
      },
    })

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows.find((item) => item.id === 'tenant-a')?.status).toBe('running')
    expect(db.rows.find((item) => item.id === 'tenant-b')?.status).toBe('failed')
    const updates = db.operations.filter((operation) => operation.op === 'update')
    expect(updates.map((operation) => operation.filters.find((filter) => filter.column === 'company_id')?.value)).toEqual([
      COMPANY,
      OTHER_COMPANY,
    ])
  })

  it('encerra sem erro quando não há candidata', async () => {
    const db = createDb([])

    await expect(markAbandonedExecutionsFailed(db.client, NOW)).resolves.toBeUndefined()
    expect(db.appliedUpdates()).toBe(0)
  })

  it('duas invocações concorrentes atualizam a mesma execução uma vez', async () => {
    const db = createDb([row({ id: 'once' })])

    await Promise.all([
      markAbandonedExecutionsFailed(db.client, NOW),
      markAbandonedExecutionsFailed(db.client, NOW),
    ])

    expect(db.rows[0].status).toBe('failed')
    expect(db.appliedUpdates()).toBe(1)
  })

  it('uma falha de leitura não impede a outra condição nem vaza o erro', async () => {
    const phone = '5511999999999'
    const db = createDb([row({ id: 'expired-still', locked_at: EXPIRED_LOCK })], {
      failRead: 'null',
      readErrorMessage: `contato ${phone}`,
    })

    await expect(markAbandonedExecutionsFailed(db.client, NOW)).resolves.toBeUndefined()

    expect(db.rows[0].status).toBe('failed')
    const logged = vi.mocked(console.warn).mock.calls.flat().join(' ')
    expect(logged).not.toContain(phone)
    expect(logged).not.toContain('expired-still')
  })

  it('uma exceção na primeira leitura não impede a segunda', async () => {
    const db = createDb([row({ id: 'expired-throw', locked_at: EXPIRED_LOCK, locked_by: 'lk_old' })], {
      throwRead: 'null',
    })

    await expect(markAbandonedExecutionsFailed(db.client, NOW)).resolves.toBeUndefined()

    expect(db.rows[0].status).toBe('failed')
  })

  it('uma leitura abortada pelo sinal não impede a segunda condição', async () => {
    vi.useFakeTimers()
    const db = createDb([row({ id: 'expired-abort', locked_at: EXPIRED_LOCK, locked_by: 'lk_old' })], {
      hangUntilAbort: 'null',
    })

    const pending = markAbandonedExecutionsFailed(db.client, NOW)
    await vi.advanceTimersByTimeAsync(1_500)
    await pending

    expect(db.rows[0].status).toBe('failed')
    expect(db.operations.some((operation) => operation.op === 'update')).toBe(true)
  })

  it('uma falha no meio do lote não impede as demais', async () => {
    const db = createDb([
      row({ id: 'first', started_at: '2026-12-14T12:00:00.000Z' }),
      row({ id: 'second', started_at: '2026-12-14T12:01:00.000Z' }),
      row({ id: 'third', started_at: '2026-12-14T12:02:00.000Z' }),
    ], { failWriteIds: ['second'] })

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows.find((item) => item.id === 'first')?.status).toBe('failed')
    expect(db.rows.find((item) => item.id === 'second')?.status).toBe('running')
    expect(db.rows.find((item) => item.id === 'third')?.status).toBe('failed')
  })

  it('ordena por started_at e id', async () => {
    const db = createDb([
      row({ id: 'm-2', started_at: OLD }),
      row({ id: 'm-1', started_at: OLD }),
      row({ id: 'm-0', started_at: '2026-12-14T11:00:00.000Z' }),
    ])

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.updatedIds).toEqual(['m-0', 'm-1', 'm-2'])
    const select = db.operations.find((operation) => operation.op === 'select')
    expect(select?.orders).toEqual(['started_at', 'id'])
  })

  it('limita cada condição a 10 e a invocação a 20 updates', async () => {
    const nullRows = Array.from({ length: 11 }, (_, index) => row({
      id: `n-${String(index).padStart(2, '0')}`,
      started_at: new Date(Date.parse(OLD) + index * 1000).toISOString(),
    }))
    const expiredRows = Array.from({ length: 11 }, (_, index) => row({
      id: `e-${String(index).padStart(2, '0')}`,
      started_at: new Date(Date.parse(OLD) + index * 1000).toISOString(),
      locked_at: EXPIRED_LOCK,
      locked_by: 'lk_old',
    }))
    const db = createDb([...nullRows, ...expiredRows])

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows.filter((item) => item.status === 'failed')).toHaveLength(20)
    expect(db.rows.find((item) => item.id === 'n-10')?.status).toBe('running')
    expect(db.rows.find((item) => item.id === 'e-10')?.status).toBe('running')
    expect(db.operations.filter((operation) => operation.op === 'update')).toHaveLength(20)
    expect(db.operations.filter((operation) => operation.op === 'select')).toHaveLength(2)
  })

  it('não inicia operação nova depois do orçamento e preserva a segunda condição', async () => {
    const clock = useClock()
    const nullRows = Array.from({ length: 6 }, (_, index) => row({
      id: `n-${index}`,
      started_at: new Date(Date.parse(OLD) + index * 1000).toISOString(),
    }))
    const db = createDb([
      ...nullRows,
      row({ id: 'expired', locked_at: EXPIRED_LOCK, locked_by: 'lk_old', started_at: OLD }),
    ], { onOperation: () => clock.advance(400) })

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows.filter((item) => item.id.startsWith('n-') && item.status === 'failed')).toHaveLength(3)
    expect(db.rows.find((item) => item.id === 'expired')?.status).toBe('failed')
  })

  it('não inicia a leitura se o orçamento acaba antes do AbortSignal', async () => {
    const clock = useClock()
    let builds = 0
    const db = createDb([
      row({ id: 'late-null' }),
      row({ id: 'late-expired', locked_at: EXPIRED_LOCK, locked_by: 'lk_old' }),
    ], {
      onBuild: () => {
        builds += 1
        if (builds === 1) clock.advance(1_600)
      },
    })

    await markAbandonedExecutionsFailed(db.client, NOW)

    expect(db.rows.find((item) => item.id === 'late-null')?.status).toBe('running')
    expect(db.rows.find((item) => item.id === 'late-expired')?.status).toBe('failed')
    const selects = db.operations.filter((operation) => operation.op === 'select')
    expect(selects).toHaveLength(1)
    expect(selects[0].filters.some((filter) => filter.op === 'lt' && filter.column === 'locked_at')).toBe(true)
    expect(selects[0].signal instanceof AbortSignal).toBe(true)
  })

  it('uma leitura lenta não inicia updates nem a segunda leitura', async () => {
    const clock = useClock()
    const db = createDb([
      row({ id: 'slow-null' }),
      row({ id: 'slow-expired', locked_at: EXPIRED_LOCK, locked_by: 'lk_old' }),
    ], {
      onOperation: () => clock.advance(4_000),
    })

    await expect(markAbandonedExecutionsFailed(db.client, NOW)).resolves.toBeUndefined()

    expect(db.rows.every((item) => item.status === 'running')).toBe(true)
    expect(db.operations.map((operation) => operation.op)).toEqual(['select'])
  })

  it('anexa AbortSignal só na leitura', async () => {
    const db = createDb([row({ id: 'signaled' })])

    await markAbandonedExecutionsFailed(db.client, NOW)

    const selects = db.operations.filter((operation) => operation.op === 'select')
    const updates = db.operations.filter((operation) => operation.op === 'update')
    expect(selects.length).toBeGreaterThan(0)
    expect(selects.every((operation) => operation.signal instanceof AbortSignal)).toBe(true)
    expect(updates.every((operation) => operation.signal === null)).toBe(true)
  })

  it('o handler segue para os schedules depois do orçamento', async () => {
    const previousSecret = process.env.CRON_SECRET
    process.env.CRON_SECRET = 'teste-local'
    const clock = useClock()
    let schedulesRead = false
    ;(globalThis as { __igRecoveryClient?: unknown }).__igRecoveryClient = chainClient({
      onExecutionsSelect: () => clock.advance(4_000),
      onSchedulesSelect: () => {
        schedulesRead = true
      },
    })
    const response: { statusCode?: number, body?: unknown, status: (code: number) => unknown, json: (body: unknown) => unknown } = {
      status(code: number) {
        this.statusCode = code
        return this
      },
      json(body: unknown) {
        this.body = body
        return this
      },
    }

    await handler(
      { method: 'GET', headers: { authorization: 'Bearer teste-local' } },
      response,
    )

    expect(schedulesRead).toBe(true)
    expect(response.statusCode).toBe(200)
    expect(response.body).toMatchObject({ ok: true, processed: 0 })
    if (previousSecret === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = previousSecret
  })

  it('não usa .or() e revalida os predicados no update', async () => {
    const db = createDb([row({ id: 'checked' })])

    await markAbandonedExecutionsFailed(db.client, NOW)

    const updates = db.operations.filter((operation) => operation.op === 'update')
    expect(updates.length).toBeGreaterThan(0)
    for (const operation of db.operations) {
      expect(operation.filters.some((filter) => filter.op === 'or')).toBe(false)
    }
    const update = updates[0]
    for (const column of ['id', 'company_id', 'status', 'trigger_data->>channel', 'trigger_data->>runtime', 'started_at', 'locked_at', 'locked_by']) {
      expect(update.filters.some((filter) => filter.column === column)).toBe(true)
    }
  })
})
