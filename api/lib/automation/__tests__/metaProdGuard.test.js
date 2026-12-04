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
  delete process.env.META_AUTOMATION_COMPANY_ID
  delete process.env.META_AUTOMATION_FLOW_ID
})

describe('guarda do executor de PROD', () => {
  it('não percorre nem conclui execução Meta sem as duas variáveis', async () => {
    process.env.CRON_ENABLED = 'true'
    const supabase = { from() { throw new Error('efeito colateral') } }
    const flow = { id: 'flow-1', nodes: [], edges: [] }
    await expect(processFlowAsync(flow, execution, supabase)).resolves.toEqual({ blocked: true })
    await expect(resumeFromNode(execution, flow, 'node-1', supabase, 'oi')).resolves.toEqual({ blocked: true })
    expect(execution.status).toBe('paused')
  })

  it('uma variável só mantém o bloqueio', async () => {
    process.env.CRON_ENABLED = 'true'
    process.env.META_AUTOMATION_COMPANY_ID = execution.company_id
    const supabase = { from() { throw new Error('efeito colateral') } }
    const flow = { id: 'flow-1', nodes: [], edges: [] }
    await expect(processFlowAsync(flow, execution, supabase)).resolves.toEqual({ blocked: true })
  })

  it('autoriza só a empresa e o fluxo indicados', async () => {
    process.env.CRON_ENABLED = 'true'
    process.env.META_AUTOMATION_COMPANY_ID = execution.company_id
    process.env.META_AUTOMATION_FLOW_ID = 'flow-2'
    const supabase = { from() { throw new Error('efeito colateral') } }
    const other = { id: 'flow-2', nodes: [], edges: [] }
    await expect(processFlowAsync({ id: 'flow-1', nodes: [], edges: [] }, execution, supabase)).resolves.toEqual({ blocked: true })
    await expect(processFlowAsync(other, execution, supabase)).resolves.not.toEqual({ blocked: true })
  })

  it('DEV continua sem o bloqueio de PROD', async () => {
    delete process.env.CRON_ENABLED
    let calls = 0
    const supabase = {
      from() {
        calls += 1
        throw new Error('segue o fluxo')
      },
    }
    const result = await processFlowAsync(
      { id: 'flow-1', nodes: [] },
      { ...execution, status: 'running' },
      supabase,
    )
    expect(result).not.toEqual({ blocked: true })
    expect(calls).toBeGreaterThan(0)
  })
})
