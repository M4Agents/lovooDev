import { describe, it, expect, afterEach } from 'vitest'
import { processFlowAsync, resumeFromNode } from '../executor.js'

const execution = {
  id: 'exec-1',
  company_id: '11111111-1111-4111-8111-111111111111',
  status: 'paused',
  trigger_data: { channel: 'meta' },
  variables: {},
}

afterEach(() => {
  delete process.env.CRON_ENABLED
})

describe('motor Meta sem allowlist', () => {
  it('PROD não devolve bloqueio temporário', async () => {
    process.env.CRON_ENABLED = 'true'
    const supabase = { from() { throw new Error('efeito colateral') } }
    const flow = { id: 'flow-1', nodes: [], edges: [] }
    await expect(processFlowAsync(flow, execution, supabase)).resolves.not.toEqual({ blocked: true })
    await expect(resumeFromNode(execution, flow, 'node-1', supabase, 'oi')).resolves.not.toEqual({ blocked: true })
  })
})
