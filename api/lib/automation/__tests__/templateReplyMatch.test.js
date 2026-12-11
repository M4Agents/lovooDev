import { describe, expect, it, vi } from 'vitest'
import {
  acceptsFreeText,
  decideTemplateRoute,
  parseQuickReplyPayload,
  quickRepliesFromButtons,
  rowMatchesTemplateScope,
  templateWaitRoute,
  timeoutDate,
} from '../templateReplyMatch.js'
import { claimTemplateWait, variablesAfterTemplateClaim } from '../metaTemplateWait.js'
import { resumeMetaAwaitingInput } from '../metaAwaitingResume.js'

vi.mock('../executor.js', () => ({
  resumeFromNode: vi.fn(async () => ({ completed: true })),
  resumeClaimedExecution: vi.fn(async () => ({ completed: true })),
}))

const COMPANY = '11111111-1111-4111-8111-111111111111'
const INSTANCE = '33333333-3333-4333-8333-333333333333'
const CONVERSATION = '88888888-8888-4888-8888-888888888888'
const WAMID = 'wamid.TEMPLATE'
const FROM = '5511999999999'

function wait(buttons = [
  { index: 0, text: 'Tenho interesse' },
  { index: 1, text: 'Quero falar com consultor' },
  { index: 2, text: 'Não tenho interesse' },
]) {
  return {
    wamid: WAMID,
    template_name: 'proposta',
    template_language: 'pt_BR',
    buttons,
    recipient: FROM,
    instance_id: INSTANCE,
    conversation_id: CONVERSATION,
    send_started_at: '2026-12-11T12:00:00.000Z',
  }
}

function execution(marker, extra = {}) {
  return {
    id: extra.id || 'exec-1',
    flow_id: 'flow-1',
    company_id: COMPANY,
    status: 'paused',
    current_node_id: 'node-1',
    lead_id: 10,
    trigger_data: {
      channel: 'meta',
      runtime: 'dev',
      conversation_id: CONVERSATION,
      instance_id: INSTANCE,
      lead_id: 10,
    },
    variables: { _meta_template_wait: marker },
    timeout_at: null,
    ...extra,
  }
}

function scope(extra = {}) {
  return {
    companyId: COMPANY,
    conversationId: CONVERSATION,
    instanceId: INSTANCE,
    kind: 'button',
    from: FROM,
    leadId: 10,
    ...extra,
  }
}

describe('correlação da resposta rápida', () => {
  it('identifica o índice pelo payload e não pelo texto', () => {
    const parsed = parseQuickReplyPayload('lovoo:qr:v1:proposta:pt_BR:1')
    expect(parsed).toEqual({ name: 'proposta', language: 'pt_BR', index: 1 })
    expect(decideTemplateRoute(wait(), {
      kind: 'button',
      contextId: WAMID,
      payload: 'lovoo:qr:v1:proposta:pt_BR:1',
      text: 'Não tenho interesse',
    })).toEqual({ action: 'route', handle: 'button-1', index: 1 })
  })

  it('texto digitado igual ao botão não segue a saída do clique', () => {
    expect(decideTemplateRoute(wait(), {
      kind: 'text',
      contextId: WAMID,
      text: 'Tenho interesse',
    })).toEqual({ action: 'route', handle: 'other' })
    expect(decideTemplateRoute(wait(), {
      kind: 'text',
      text: 'Tenho interesse',
    })).toEqual({ action: 'other-if-unique' })
  })

  it('payload inválido não usa o texto como fallback', () => {
    expect(decideTemplateRoute(wait(), {
      kind: 'button',
      contextId: WAMID,
      payload: 'lovoo:qr:v1:outro:pt_BR:0',
      text: 'Tenho interesse',
    })).toEqual({ action: 'route', handle: 'other' })
  })

  it('payload ausente só aceita um único botão com o mesmo texto', () => {
    expect(decideTemplateRoute(wait(), {
      kind: 'button',
      contextId: WAMID,
      payload: '',
      text: 'Quero falar com consultor',
    })).toEqual({ action: 'route', handle: 'button-1', index: 1 })
    const tied = wait([
      { index: 0, text: 'Sim' },
      { index: 1, text: 'Sim' },
    ])
    expect(decideTemplateRoute(tied, {
      kind: 'button',
      contextId: WAMID,
      payload: null,
      text: 'Sim',
    })).toEqual({ action: 'route', handle: 'other' })
  })

  it('wamid, empresa, instância, lead ou destinatário diferentes não casam', () => {
    const row = execution(wait())
    expect(rowMatchesTemplateScope(row, scope())).toBe(true)
    expect(rowMatchesTemplateScope(row, scope({ companyId: '22222222-2222-4222-8222-222222222222' }))).toBe(false)
    expect(rowMatchesTemplateScope(row, scope({ instanceId: '44444444-4444-4444-8444-444444444444' }))).toBe(false)
    expect(rowMatchesTemplateScope(row, scope({ leadId: 99 }))).toBe(false)
    expect(rowMatchesTemplateScope(row, scope({ from: '5511888888888' }))).toBe(false)
    expect(decideTemplateRoute(wait(), {
      kind: 'button',
      contextId: 'wamid.OUTRO',
      payload: 'lovoo:qr:v1:proposta:pt_BR:0',
      text: 'Tenho interesse',
    }).action).toBe('ignore')
  })

  it('runtime divergente fica de fora', () => {
    process.env.CRON_ENABLED = 'true'
    expect(rowMatchesTemplateScope(execution(wait()), scope())).toBe(false)
    delete process.env.CRON_ENABLED
  })

  it('texto antigo repetido não toma a saída livre', () => {
    expect(acceptsFreeText(wait(), {
      kind: 'text',
      replay: true,
      providerTimestamp: '2026-12-11T11:00:00.000Z',
    })).toBe(false)
    expect(acceptsFreeText(wait(), {
      kind: 'text',
      replay: true,
      providerTimestamp: '2026-12-11T12:00:01.000Z',
    })).toBe(true)
  })

  it('timeout e o envio sem espera seguem caminhos diferentes', () => {
    expect(decideTemplateRoute(wait(), { kind: 'timeout' })).toEqual({ action: 'route', handle: 'timeout' })
    expect(templateWaitRoute({
      type: 'message',
      data: { config: { provider: 'meta', messageType: 'template', awaitButtonReply: true } },
    }, { sourceHandle: 'button-2' })).toEqual({ mode: 'handle', handle: 'button-2' })
    expect(templateWaitRoute({
      type: 'message',
      data: { config: { provider: 'meta', messageType: 'template' } },
    }, {})).toBeNull()
  })

  it('o prazo padrão é de 24 horas', () => {
    const now = new Date('2026-12-11T12:00:00.000Z')
    expect(timeoutDate(undefined, undefined, now).toISOString()).toBe('2026-12-12T12:00:00.000Z')
    expect(timeoutDate(15, 'minutes', now).toISOString()).toBe('2026-12-11T12:15:00.000Z')
  })

  it('guarda só o índice e o conector, sem o payload', () => {
    const replies = quickRepliesFromButtons([
      { type: 'QUICK_REPLY', index: 2, text: 'Não tenho interesse' },
      { type: 'URL', index: 3, text: 'Site' },
    ])
    expect(replies).toEqual([{ index: 2, text: 'Não tenho interesse' }])
    const stored = variablesAfterTemplateClaim({
      _meta_template_wait: wait(),
      meta_outbound_wamid: WAMID,
    }, 'button-2', 2)
    expect(stored._meta_template_wait).toBeUndefined()
    expect(stored.meta_outbound_wamid).toBeUndefined()
    expect(stored._meta_template_reply).toMatchObject({ handle: 'button-2', index: 2 })
    expect(JSON.stringify(stored)).not.toContain('lovoo:qr')
  })
})

describe('consumo da espera', () => {
  it('só a primeira retomada consome a execução pausada', async () => {
    let status = 'paused'
    const supabase = {
      from() {
        const builder = {
          update(payload) {
            builder.payload = payload
            return builder
          },
          eq() { return builder },
          select() {
            if (builder.payload?.status === 'running' && status === 'paused') {
              status = 'running'
              return Promise.resolve({ data: [{ id: 'exec-1' }], error: null })
            }
            return Promise.resolve({ data: [], error: null })
          },
        }
        return builder
      },
    }
    const row = execution(wait())
    const first = await claimTemplateWait(supabase, row, 'button-0', 0)
    const second = await claimTemplateWait(supabase, row, 'timeout')
    expect(first?._meta_template_reply.handle).toBe('button-0')
    expect(second).toBeNull()
    expect(status).toBe('running')
  })

  it('não entrega o clique a uma espera genérica e pede retry antes da pausa', async () => {
    const calls = []
    const running = execution(null, {
      id: 'exec-running',
      status: 'running',
      current_node_id: 'node-tpl',
      variables: { meta_template_send_started_at: '2026-12-11T12:00:00.000Z' },
    })
    delete running.variables._meta_template_wait
    const supabase = {
      from(table) {
        const builder = {
          select() { return builder },
          eq() { return builder },
          not() { return builder },
          in() { return builder },
          limit() {
            if (table === 'automation_executions') return Promise.resolve({ data: [running], error: null })
            return Promise.resolve({ data: [], error: null })
          },
          maybeSingle() {
            return Promise.resolve({
              data: {
                id: 'flow-1',
                nodes: [{
                  id: 'node-tpl',
                  data: { config: { provider: 'meta', messageType: 'template', awaitButtonReply: true } },
                }],
                edges: [],
                company_id: COMPANY,
              },
              error: null,
            })
          },
          update() { return builder },
          then(ok) { return Promise.resolve({ error: null }).then(ok) },
        }
        return builder
      },
    }
    const { resumeFromNode } = await import('../executor.js')
    const result = await resumeMetaAwaitingInput(supabase, {
      companyId: COMPANY,
      conversationId: CONVERSATION,
      instanceId: INSTANCE,
      text: 'Tenho interesse',
      kind: 'button',
      payload: 'lovoo:qr:v1:proposta:pt_BR:0',
      contextId: WAMID,
      from: FROM,
      leadId: 10,
    })
    expect(result).toEqual({ resumed: false, retry: true })
    expect(resumeFromNode).not.toHaveBeenCalled()
    calls.push(result)
  })
})
