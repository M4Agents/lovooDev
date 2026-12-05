import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
const processMetaScheduledRow = vi.fn()

vi.mock('../../lib/automation/supabaseAdmin.js', () => ({
  getSupabaseAdmin: () => ({ rpc }),
}))

vi.mock('../../lib/meta-whatsapp/metaScheduleDispatch.js', () => ({
  processMetaScheduledRow: (...args) => processMetaScheduledRow(...args),
}))

describe('cron Meta', () => {
  beforeEach(() => {
    rpc.mockReset()
    processMetaScheduledRow.mockReset()
    process.env.CRON_SECRET = 'segredo-de-teste'
    delete process.env.CRON_ENABLED
  })

  it('recusa chamada sem o segredo e processa somente o runtime dev', async () => {
    const { default: handler } = await import('../process-meta-scheduled-messages.js')
    const denied = { status: vi.fn(() => denied), json: vi.fn() }
    await handler({ headers: {} }, denied)
    expect(denied.status).toHaveBeenCalledWith(401)

    rpc.mockResolvedValue({ data: [{ id: '1' }, { id: '2' }], error: null })
    processMetaScheduledRow.mockResolvedValueOnce('sent').mockRejectedValueOnce(new Error('falha'))
    const res = { status: vi.fn(() => res), json: vi.fn() }
    await handler({ headers: { authorization: 'Bearer segredo-de-teste' } }, res)
    expect(rpc.mock.calls[0][1]).toEqual({ p_runtime: 'dev', p_limit: 20 })
    expect(res.status).toHaveBeenCalledWith(200)
    expect(res.json).toHaveBeenCalledWith({ ok: true, runtime: 'dev', processed: 2, results: ['sent', 'error'] })
  })
})
