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

function supabase(lead = { id: 'lead-1', name: 'Ana', email: null, phone: null, company_name: null, cidade: null, estado: null }) {
  return {
    from(table) {
      if (table === 'meta_whatsapp_instances') {
        return chain({ data: { id: INSTANCE, company_id: COMPANY, phone_number_id: '106540352242922', waba_id: 'waba-1', status: 'connected' }, error: null })
      }
      if (table === 'meta_conversations') {
        return chain({ data: { id: CONVERSATION, wa_id: '5511999999999', instance_id: INSTANCE, company_id: COMPANY }, error: null })
      }
      if (table === 'meta_whatsapp_credentials') return chain({ data: { access_token_enc: 'enc' }, error: null })
      if (table === 'leads') return chain({ data: lead, error: null })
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
})
