import { describe, it, expect, vi, beforeEach } from 'vitest'

const sendTemplateMessage = vi.fn()
const listMessageTemplates = vi.fn()
const sendTextMessage = vi.fn()

vi.mock('../../meta-whatsapp/graphClient.js', () => ({
  sendTemplateMessage: (...args) => sendTemplateMessage(...args),
  listMessageTemplates: (...args) => listMessageTemplates(...args),
  sendTextMessage: (...args) => sendTextMessage(...args),
  uploadMedia: vi.fn(),
  sendSessionMediaMessage: vi.fn(),
  sendAudioMessage: vi.fn(),
}))

vi.mock('../../meta-whatsapp/customerServiceWindow.js', () => ({
  loadLastInboundTimestamp: vi.fn(async () => ({ ok: true, lastInboundAt: '2020-01-01T00:00:00.000Z' })),
  resolveCustomerServiceWindow: vi.fn(() => ({ state: 'closed' })),
}))

vi.mock('../../meta-whatsapp/tokenCrypto.js', () => ({
  decryptMetaToken: () => 'token',
}))

vi.mock('../../meta-whatsapp/updateConversationPreview.js', () => ({
  updateConversationPreview: vi.fn(async () => ({ outcome: 'updated' })),
}))

vi.mock('../../meta-whatsapp/outboundStatusTracking.js', () => ({
  reconcilePersistedOutboundStatus: vi.fn(async () => ({ ok: true })),
}))

import { sendMetaSessionNode } from '../metaSessionSender.js'
import * as customerServiceWindow from '../../meta-whatsapp/customerServiceWindow.js'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const INSTANCE = '33333333-3333-4333-8333-333333333333'
const CONVERSATION = '88888888-8888-4888-8888-888888888888'

const TEMPLATE = {
  name: 'confirma',
  language: 'pt_BR',
  status: 'APPROVED',
  category: 'UTILITY',
  parameter_format: 'POSITIONAL',
  components: [
    { type: 'BODY', text: 'Olá {{1}}' },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Sim' }] },
  ],
}

function chain(result) {
  const builder = {
    select: () => builder,
    insert: () => builder,
    update: () => builder,
    eq: () => builder,
    is: () => builder,
    order: () => builder,
    limit: () => builder,
    maybeSingle: () => Promise.resolve(result),
    then: (ok, fail) => Promise.resolve(result).then(ok, fail),
  }
  return builder
}

function supabase(
  lead = { id: 'lead-1', name: 'Ana', email: null, phone: '5511999999999', phone_normalized: null, company_name: null, cidade: null, estado: null },
  consents = [{ lead_id: 'lead-1', phone_digits: '5511999999999', status: 'granted', granted_at: '2026-01-01T00:00:00.000Z' }],
) {
  return {
    from(table) {
      if (table === 'meta_whatsapp_instances') {
        return chain({ data: { id: INSTANCE, company_id: COMPANY, phone_number_id: '106540352242922', waba_id: 'waba-1', status: 'connected' }, error: null })
      }
      if (table === 'meta_conversations') {
        return chain({ data: { id: CONVERSATION, wa_id: '5511999999999', instance_id: INSTANCE, company_id: COMPANY, lead_id: 'lead-1' }, error: null })
      }
      if (table === 'meta_whatsapp_credentials') return chain({ data: { access_token_enc: 'enc' }, error: null })
      if (table === 'leads') return chain({ data: lead, error: null })
      if (table === 'lead_whatsapp_consents') return chain({ data: consents, error: null })
      return chain({ error: null })
    },
  }
}

function context() {
  return {
    executionId: 'exec-1',
    companyId: COMPANY,
    instanceId: INSTANCE,
    conversationId: CONVERSATION,
    leadId: 'lead-1',
    variables: {},
  }
}

function node(config = {}) {
  return {
    id: 'node-1',
    data: {
      config: {
        provider: 'meta',
        instanceId: INSTANCE,
        messageType: 'template',
        templateName: 'confirma',
        templateLanguage: 'pt_BR',
        parameterValues: { body: { 1: '{{lead.nome}}' } },
        message: 'texto que não pode substituir o template',
        ...config,
      },
    },
  }
}

beforeEach(() => {
  sendTemplateMessage.mockReset()
  listMessageTemplates.mockReset()
  sendTextMessage.mockReset()
  sendTemplateMessage.mockResolvedValue({ messageId: 'wamid.TPL' })
  listMessageTemplates.mockResolvedValue({ templates: [TEMPLATE], nextCursor: null })
  customerServiceWindow.loadLastInboundTimestamp.mockResolvedValue({ ok: true, lastInboundAt: '2020-01-01T00:00:00.000Z' })
  customerServiceWindow.resolveCustomerServiceWindow.mockReturnValue({ state: 'closed' })
})

describe('template no nó de mensagem', () => {
  it('não envia o template proativo sem consentimento nem depois da revogação', async () => {
    const ctx = context()
    await expect(sendMetaSessionNode(node(), ctx, supabase(undefined, []))).rejects.toMatchObject({
      code: 'meta_proactive_not_authorized',
    })
    expect(ctx.variables.meta_sends).toBeUndefined()
    await expect(sendMetaSessionNode(node(), context(), supabase(undefined, [{
      lead_id: 'lead-1',
      phone_digits: '5511999999999',
      status: 'revoked',
      granted_at: '2026-01-01T00:00:00.000Z',
      revoked_at: '2026-02-01T00:00:00.000Z',
    }]))).rejects.toMatchObject({ code: 'meta_proactive_not_authorized' })
    await expect(sendMetaSessionNode(node(), context(), supabase({
      id: 'lead-1', name: 'Ana', email: null, phone: '5511888888888', phone_normalized: null, company_name: null, cidade: null, estado: null,
    }))).rejects.toMatchObject({ code: 'meta_proactive_not_authorized' })
    expect(sendTemplateMessage).not.toHaveBeenCalled()
  })

  it('envia template aprovado com a janela fechada e o nome do lead', async () => {
    const result = await sendMetaSessionNode(node(), context(), supabase())
    expect(result.messageId).toBe('wamid.TPL')
    expect(sendTemplateMessage).toHaveBeenCalledTimes(1)
    expect(sendTextMessage).not.toHaveBeenCalled()
    const payload = sendTemplateMessage.mock.calls[0][3]
    expect(payload.name).toBe('confirma')
    expect(JSON.stringify(payload.components)).toContain('Ana')
  })

  it('não transforma texto livre em template', async () => {
    await expect(sendMetaSessionNode(node({
      messageType: 'text',
      message: 'olá',
    }), context(), supabase())).rejects.toThrow('customer_service_window_closed')
    expect(sendTemplateMessage).not.toHaveBeenCalled()
    expect(sendTextMessage).not.toHaveBeenCalled()
  })

  it('não reenvia template depois de falha incerta', async () => {
    sendTemplateMessage.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'send_template_timeout' }))
    const ctx = context()
    await expect(sendMetaSessionNode(node(), ctx, supabase())).rejects.toThrow('meta_send_uncertain')
    await expect(sendMetaSessionNode(node(), ctx, supabase())).rejects.toThrow('meta_send_already_attempted')
    expect(sendTemplateMessage).toHaveBeenCalledTimes(1)
  })

  it('envia template condicionado só com a janela pedida', async () => {
    customerServiceWindow.resolveCustomerServiceWindow.mockReturnValue({ state: 'open' })
    await expect(sendMetaSessionNode(node({ templateWindow: 'open' }), context(), supabase())).resolves.toMatchObject({ messageId: 'wamid.TPL' })

    customerServiceWindow.resolveCustomerServiceWindow.mockReturnValue({ state: 'closed' })
    await expect(sendMetaSessionNode(node({ templateWindow: 'open' }), context(), supabase())).rejects.toThrow('customer_service_window_closed')

    customerServiceWindow.resolveCustomerServiceWindow.mockReturnValue({ state: 'closed' })
    await expect(sendMetaSessionNode(node({ templateWindow: 'closed' }), context(), supabase())).resolves.toMatchObject({ messageId: 'wamid.TPL' })

    customerServiceWindow.resolveCustomerServiceWindow.mockReturnValue({ state: 'open' })
    await expect(sendMetaSessionNode(node({ templateWindow: 'closed' }), context(), supabase())).rejects.toThrow('customer_service_window_open')

    customerServiceWindow.resolveCustomerServiceWindow.mockReturnValue({ state: 'unknown' })
    await expect(sendMetaSessionNode(node({ templateWindow: 'open' }), context(), supabase())).rejects.toThrow('customer_service_window_unproven')
    await expect(sendMetaSessionNode(node({ templateWindow: 'closed' }), context(), supabase())).rejects.toThrow('customer_service_window_unproven')

    expect(sendTemplateMessage).toHaveBeenCalledTimes(2)
    expect(sendTextMessage).not.toHaveBeenCalled()
    expect(customerServiceWindow.loadLastInboundTimestamp).toHaveBeenCalledWith(expect.anything(), {
      companyId: COMPANY,
      instanceId: INSTANCE,
      conversationId: CONVERSATION,
    })
  })

  it('não transforma texto livre em template quando a janela expira', async () => {
    await expect(sendMetaSessionNode(node({
      messageType: 'text',
      message: 'olá',
      templateWindow: 'closed',
    }), context(), supabase())).rejects.toThrow('customer_service_window_closed')
    expect(sendTemplateMessage).not.toHaveBeenCalled()
    expect(sendTextMessage).not.toHaveBeenCalled()
  })

  it('revalida a aprovação no disparo', async () => {
    listMessageTemplates.mockResolvedValue({ templates: [], nextCursor: null })
    await expect(sendMetaSessionNode(node(), context(), supabase())).rejects.toThrow('template_not_found')
    expect(sendTemplateMessage).not.toHaveBeenCalled()
  })

  it('mantém o texto fixo nome e resolve só {{lead.nome}}', async () => {
    listMessageTemplates.mockResolvedValue({ templates: [namedBody()], nextCursor: null })
    const fixed = context()
    await sendMetaSessionNode(node({
      templateName: 'teste',
      parameterValues: { body: { nome: 'nome' } },
    }), fixed, supabase())
    expect(JSON.stringify(sendTemplateMessage.mock.calls[0][3].components)).toContain('"text":"nome"')
    expect(JSON.stringify(sendTemplateMessage.mock.calls[0][3].components)).not.toContain('Ana')

    sendTemplateMessage.mockClear()
    await sendMetaSessionNode(node({
      templateName: 'teste',
      parameterValues: { body: { nome: '{{lead.nome}}' } },
    }), context(), supabase())
    expect(JSON.stringify(sendTemplateMessage.mock.calls[0][3].components)).toContain('Ana')
  })

  it('bloqueia {{nome}} sem transformar em lead e antes do claim', async () => {
    listMessageTemplates.mockResolvedValue({ templates: [namedBody()], nextCursor: null })
    const ctx = context()
    await expect(sendMetaSessionNode(node({
      templateName: 'teste',
      parameterValues: { body: { nome: '{{nome}}' } },
    }), ctx, supabase())).rejects.toThrow('Parâmetro body.nome: a variável {{nome}} não foi resolvida.')
    expect(sendTemplateMessage).not.toHaveBeenCalled()
    expect(ctx.variables.meta_sends).toBeUndefined()
  })

  it('resolve cabeçalho textual, URL e oportunidade da própria empresa', async () => {
    customerServiceWindow.resolveCustomerServiceWindow.mockReturnValue({ state: 'open' })
    listMessageTemplates.mockResolvedValueOnce({ templates: [headerBody()], nextCursor: null })
    await sendMetaSessionNode(node({
      templateName: 'aviso',
      parameterValues: { header: { 1: '{{lead.nome}}' }, body: { 1: '{{oportunidade.etapa}}' } },
    }), { ...context(), opportunityId: 'opp-1' }, richSupabase())
    expect(JSON.stringify(sendTemplateMessage.mock.calls[0][3].components)).toContain('Ana')
    expect(JSON.stringify(sendTemplateMessage.mock.calls[0][3].components)).toContain('Proposta')

    sendTemplateMessage.mockClear()
    listMessageTemplates.mockResolvedValueOnce({ templates: [urlBody()], nextCursor: null })
    await sendMetaSessionNode(node({
      templateName: 'link',
      parameterValues: { body: {}, url: { 0: '{{lead.nome}}' } },
    }), context(), supabase())
    expect(JSON.stringify(sendTemplateMessage.mock.calls[0][3].components)).toContain('Ana')
  })

  it('reler campo personalizado no disparo e preserva a resposta anterior', async () => {
    const ctx = context()
    ctx.variables = { custom_cpf: 'velho', user_response: 'sim' }
    listMessageTemplates.mockResolvedValue({ templates: [twoBody()], nextCursor: null })
    await sendMetaSessionNode(node({
      templateName: 'dois',
      parameterValues: { body: { 1: '{{custom.cpf}}', 2: '{{user_response}}' } },
    }), ctx, richSupabase())
    const payload = JSON.stringify(sendTemplateMessage.mock.calls[0][3].components)
    expect(payload).toContain('novo')
    expect(payload).not.toContain('velho')
    expect(payload).toContain('sim')
    expect(ctx.variables.custom_cpf).toBe('velho')
    expect(ctx.variables.user_response).toBe('sim')
  })

  it('não usa oportunidade nem campo de outra empresa', async () => {
    listMessageTemplates.mockResolvedValue({ templates: [namedBody()], nextCursor: null })
    const ctx = context()
    await expect(sendMetaSessionNode(node({
      templateName: 'teste',
      parameterValues: { body: { nome: '{{oportunidade.titulo}}' } },
    }), { ...ctx, opportunityId: 'opp-2' }, richSupabase({
      opportunity: { id: 'opp-2', lead_id: 'outro', title: 'Segredo' },
    }))).rejects.toThrow('Parâmetro body.nome: a variável {{oportunidade.titulo}} está vazia.')
    expect(sendTemplateMessage).not.toHaveBeenCalled()

    await expect(sendMetaSessionNode(node({
      templateName: 'teste',
      parameterValues: { body: { nome: '{{custom.cpf}}' } },
    }), context(), richSupabase({
      custom: [{ value: 'segredo', lead_custom_fields: { field_name: 'cpf', field_type: 'text', company_id: '22222222-2222-4222-8222-222222222222' } }],
    }))).rejects.toThrow('não foi resolvida')
    expect(sendTemplateMessage).not.toHaveBeenCalled()
  })

  it('resolve texto livre com o mesmo contexto e bloqueia token inexistente', async () => {
    customerServiceWindow.resolveCustomerServiceWindow.mockReturnValue({ state: 'open' })
    sendTextMessage.mockResolvedValue({ messageId: 'wamid.TXT' })
    await sendMetaSessionNode(node({
      messageType: 'text',
      message: 'olá {{lead.nome}}',
    }), { ...context(), opportunityId: 'opp-1' }, richSupabase())
    expect(sendTextMessage.mock.calls[0][3]).toBe('olá Ana')

    const ctx = context()
    await expect(sendMetaSessionNode(node({
      messageType: 'text',
      message: '{{nome}}',
    }), ctx, supabase())).rejects.toThrow('Parâmetro texto: a variável {{nome}} não foi resolvida.')
    expect(ctx.variables.meta_sends).toBeUndefined()
  })
})

function namedBody() {
  return {
    name: 'teste', language: 'pt_BR', status: 'APPROVED', parameter_format: 'NAMED',
    components: [{ type: 'BODY', text: 'Olá {{nome}}' }],
  }
}

function headerBody() {
  return {
    name: 'aviso', language: 'pt_BR', status: 'APPROVED', parameter_format: 'POSITIONAL',
    components: [
      { type: 'HEADER', format: 'TEXT', text: 'Oi {{1}}' },
      { type: 'BODY', text: 'Etapa {{1}}' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Ok' }] },
    ],
  }
}

function urlBody() {
  return {
    name: 'link', language: 'pt_BR', status: 'APPROVED', parameter_format: 'POSITIONAL',
    components: [
      { type: 'BODY', text: 'Acesse o link' },
      { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Abrir', url: 'https://exemplo.com/{{1}}' }] },
    ],
  }
}

function twoBody() {
  return {
    name: 'dois', language: 'pt_BR', status: 'APPROVED', parameter_format: 'POSITIONAL',
    components: [
      { type: 'BODY', text: '{{1}} {{2}}' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Ok' }] },
    ],
  }
}

function richSupabase({
  lead = { id: 'lead-1', name: 'Ana', email: null, phone: '5511999999999', phone_normalized: null, company_name: null, cidade: null, estado: null },
  opportunity = { id: 'opp-1', lead_id: 'lead-1', title: 'Negócio', description: '', value: 10, currency: 'BRL', status: 'open', probability: 10, expected_close_date: null },
  position = { funnel_stages: { name: 'Proposta' } },
  custom = [{ value: 'novo', lead_custom_fields: { field_name: 'cpf', field_type: 'text', company_id: COMPANY } }],
} = {}) {
  return {
    from(table) {
      if (table === 'leads') return chain({ data: lead, error: null })
      if (table === 'opportunities') return chain({ data: opportunity, error: null })
      if (table === 'opportunity_funnel_positions') return chain({ data: position, error: null })
      if (table === 'lead_custom_values') return chain({ data: custom, error: null })
      return supabase().from(table)
    },
  }
}
