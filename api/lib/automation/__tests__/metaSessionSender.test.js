import { describe, it, expect, vi, beforeEach } from 'vitest'

const sendTextMessage = vi.fn()
const sendTemplateMessage = vi.fn()
const listMessageTemplates = vi.fn()
const uploadMedia = vi.fn()
const sendSessionMediaMessage = vi.fn()
const sendAudioMessage = vi.fn()

vi.mock('../../meta-whatsapp/graphClient.js', () => ({
  sendTextMessage: (...args) => sendTextMessage(...args),
  sendTemplateMessage: (...args) => sendTemplateMessage(...args),
  listMessageTemplates: (...args) => listMessageTemplates(...args),
  uploadMedia: (...args) => uploadMedia(...args),
  sendSessionMediaMessage: (...args) => sendSessionMediaMessage(...args),
  sendAudioMessage: (...args) => sendAudioMessage(...args),
}))

const loadLastInboundTimestamp = vi.fn()
const resolveCustomerServiceWindow = vi.fn()
vi.mock('../../meta-whatsapp/customerServiceWindow.js', () => ({
  loadLastInboundTimestamp: (...args) => loadLastInboundTimestamp(...args),
  resolveCustomerServiceWindow: (...args) => resolveCustomerServiceWindow(...args),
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

const COMPANY = '11111111-1111-4111-8111-111111111111'
const INSTANCE = '33333333-3333-4333-8333-333333333333'
const OTHER = '44444444-4444-4444-8444-444444444444'
const CONVERSATION = '88888888-8888-4888-8888-888888888888'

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

function supabase() {
  return {
    from(table) {
      if (table === 'meta_whatsapp_instances') {
        return chain({ data: { id: INSTANCE, company_id: COMPANY, phone_number_id: '106540352242922', status: 'connected' }, error: null })
      }
      if (table === 'meta_conversations') {
        return chain({ data: { id: CONVERSATION, wa_id: '5511999999999', instance_id: INSTANCE, company_id: COMPANY }, error: null })
      }
      if (table === 'meta_whatsapp_credentials') {
        return chain({ data: { access_token_enc: 'enc' }, error: null })
      }
      if (table === 'leads') return chain({ data: null, error: null })
      return chain({ data: null, error: null })
    },
  }
}

function context(extra = {}) {
  return {
    executionId: 'exec-1',
    companyId: COMPANY,
    instanceId: INSTANCE,
    conversationId: CONVERSATION,
    leadId: null,
    variables: {},
    ...extra,
  }
}

function node(config) {
  return { id: 'node-1', data: { config: { provider: 'meta', instanceId: INSTANCE, messageType: 'text', message: 'olá', ...config } } }
}

beforeEach(() => {
  sendTextMessage.mockReset()
  sendTemplateMessage.mockReset()
  listMessageTemplates.mockReset()
  uploadMedia.mockReset()
  sendSessionMediaMessage.mockReset()
  sendAudioMessage.mockReset()
  sendTextMessage.mockResolvedValue({ messageId: 'wamid.OUT' })
  sendTemplateMessage.mockResolvedValue({ messageId: 'wamid.TPL' })
  listMessageTemplates.mockResolvedValue({
    templates: [{
      name: 'confirma',
      language: 'pt_BR',
      status: 'APPROVED',
      parameter_format: 'POSITIONAL',
      components: [{ type: 'BODY', text: 'Olá' }],
    }],
    nextCursor: null,
  })
  uploadMedia.mockResolvedValue({ mediaId: 'media-1' })
  sendSessionMediaMessage.mockResolvedValue({ messageId: 'wamid.MEDIA' })
  sendAudioMessage.mockResolvedValue({ messageId: 'wamid.AUDIO' })
  loadLastInboundTimestamp.mockResolvedValue({ ok: true, lastInboundAt: new Date().toISOString() })
  resolveCustomerServiceWindow.mockReturnValue({ state: 'open' })
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer,
  })))
})

describe('envio de sessão Meta', () => {
  it('envia texto uma vez e não repete', async () => {
    const ctx = context()
    const db = supabase()
    await sendMetaSessionNode(node(), ctx, db)
    await expect(sendMetaSessionNode(node(), ctx, db)).resolves.toMatchObject({ duplicate: true })
    expect(sendTextMessage).toHaveBeenCalledTimes(1)
  })

  it('não chama o Graph com a janela fechada', async () => {
    resolveCustomerServiceWindow.mockReturnValue({ state: 'closed' })
    await expect(sendMetaSessionNode(node(), context(), supabase())).rejects.toThrow('customer_service_window_closed')
    expect(sendTextMessage).not.toHaveBeenCalled()
  })

  it('não reenvia depois de um resultado incerto', async () => {
    sendTextMessage.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'send_timeout' }))
    const ctx = context()
    await expect(sendMetaSessionNode(node(), ctx, supabase())).rejects.toThrow('meta_send_uncertain')
    await expect(sendMetaSessionNode(node(), ctx, supabase())).rejects.toThrow('meta_send_already_attempted')
    expect(sendTextMessage).toHaveBeenCalledTimes(1)
  })

  it('não envia sem a conexão autorizada da empresa', async () => {
    const db = {
      from(table) {
        if (table === 'meta_whatsapp_instances') return chain({ data: null, error: null })
        return supabase().from(table)
      },
    }
    await expect(sendMetaSessionNode(node({ instanceId: OTHER }), context(), db))
      .rejects.toThrow('instance_not_connected')
    expect(sendTextMessage).not.toHaveBeenCalled()
  })

  it('envia áudio sem usar o envio de texto', async () => {
    const result = await sendMetaSessionNode(node({
      messageType: 'audio',
      audioUrl: 'https://cdn.example.com/audio.m4a',
      message: '',
    }), context(), supabase())
    expect(result.messageId).toBe('wamid.AUDIO')
    expect(sendAudioMessage).toHaveBeenCalledTimes(1)
    expect(sendTextMessage).not.toHaveBeenCalled()
  })

  it('envia imagem da biblioteca pela mídia homologada', async () => {
    const db = {
      from(table) {
        if (table === 'company_media_library') {
          return chain({
            data: {
              id: 'lib-1',
              mime_type: 'image/jpeg',
              file_type: 'image',
              original_filename: 'foto.jpg',
              preview_url: 'https://cdn.example.com/foto.jpg',
            },
            error: null,
          })
        }
        return supabase().from(table)
      },
    }
    const result = await sendMetaSessionNode(node({
      messageType: 'file',
      fileType: 'image',
      libraryFileId: 'lib-1',
      message: '',
    }), context(), db)
    expect(result.messageId).toBe('wamid.MEDIA')
    expect(uploadMedia).toHaveBeenCalledTimes(1)
    expect(sendSessionMediaMessage).toHaveBeenCalledTimes(1)
    expect(sendTextMessage).not.toHaveBeenCalled()
  })
})

const LEAD = 42044
const OPPORTUNITY = '55555555-5555-4555-8555-555555555555'
const OTHER_COMPANY = '22222222-2222-4222-8222-222222222222'
const ORIGIN = '99999999-9999-4999-8999-999999999999'

function scopedDb({
  lead = LEAD,
  leadCompany = COMPANY,
  opportunityId = null,
  opportunityCompany = COMPANY,
  conversations = [],
  consents = [],
} = {}) {
  return {
    from(table) {
      const filters = []
      const builder = {
        select: () => builder,
        insert: () => builder,
        update: () => builder,
        eq: (column, value) => { filters.push([column, value]); return builder },
        is: () => builder,
        order: () => builder,
        limit: () => builder,
        maybeSingle: () => {
          const has = (column, value) => filters.some(([key, item]) => key === column && item === value)
          if (table === 'meta_whatsapp_instances') {
            const row = has('id', INSTANCE) && has('company_id', COMPANY)
              ? { id: INSTANCE, company_id: COMPANY, phone_number_id: '106540352242922', waba_id: 'waba', status: 'connected' }
              : null
            return Promise.resolve({ data: row, error: null })
          }
          if (table === 'meta_conversations') {
            const row = conversations.find((item) => {
              if (!has('company_id', item.company_id) || !has('instance_id', item.instance_id)) return false
              if (filters.some(([key]) => key === 'id')) return has('id', item.id)
              return has('lead_id', item.lead_id)
            }) ?? null
            return Promise.resolve({ data: row, error: null })
          }
          if (table === 'leads') {
            const row = has('id', lead) && has('company_id', leadCompany)
              ? { id: lead, phone: '5511999999999', phone_normalized: null }
              : null
            return Promise.resolve({ data: row, error: null })
          }
          if (table === 'opportunities') {
            const row = opportunityId && has('id', opportunityId) && has('company_id', opportunityCompany)
              ? { lead_id: lead }
              : null
            return Promise.resolve({ data: row, error: null })
          }
          if (table === 'meta_whatsapp_credentials') {
            return Promise.resolve({ data: { access_token_enc: 'enc' }, error: null })
          }
          return Promise.resolve({ data: null, error: null })
        },
        then: (ok, fail) => Promise.resolve(
          table === 'lead_whatsapp_consents' ? { data: consents, error: null } : { data: null, error: null },
        ).then(ok, fail),
      }
      return builder
    },
  }
}

describe('gatilho independente da conexão do nó', () => {
  const onNode = {
    id: CONVERSATION,
    wa_id: '5511999999999',
    instance_id: INSTANCE,
    company_id: COMPANY,
    lead_id: LEAD,
  }

  it('oportunidade usa a conexão do nó e a conversa do lead', async () => {
    resolveCustomerServiceWindow.mockReturnValue({ state: 'closed' })
    const ctx = context({ instanceId: null, conversationId: null, leadId: null, opportunityId: OPPORTUNITY })
    const result = await sendMetaSessionNode(node({
      messageType: 'template',
      templateName: 'confirma',
      templateLanguage: 'pt_BR',
      templateWindow: 'closed',
      parameterValues: { body: {} },
    }), ctx, scopedDb({
      opportunityId: OPPORTUNITY,
      conversations: [onNode],
      consents: [{ lead_id: LEAD, phone_digits: '5511999999999', status: 'granted', granted_at: '2026-01-01T00:00:00.000Z' }],
    }))
    expect(result.messageId).toBe('wamid.TPL')
    expect(sendTemplateMessage.mock.calls[0][2]).toBe('5511999999999')
    expect(ctx.leadId).toBe(LEAD)
    expect(sendTextMessage).not.toHaveBeenCalled()
  })

  it('tag resolve o lead do evento sem conversa herdada', async () => {
    const ctx = context({
      instanceId: null,
      conversationId: null,
      leadId: null,
      triggerData: { lead_id: LEAD },
    })
    await sendMetaSessionNode(node(), ctx, scopedDb({ conversations: [onNode] }))
    expect(sendTextMessage).toHaveBeenCalledWith('token', '106540352242922', '5511999999999', 'olá')
  })

  it('mensagem recebida usa a conversa do gatilho na mesma conexão', async () => {
    await sendMetaSessionNode(node(), context({ leadId: LEAD }), scopedDb({ conversations: [onNode] }))
    expect(sendTextMessage).toHaveBeenCalledTimes(1)
    expect(sendTemplateMessage).not.toHaveBeenCalled()
  })

  it('conexão diferente ignora a conversa de origem', async () => {
    const ctx = context({
      instanceId: OTHER,
      conversationId: ORIGIN,
      leadId: LEAD,
    })
    await sendMetaSessionNode(node(), ctx, scopedDb({
      conversations: [
        { id: ORIGIN, wa_id: '5511888888888', instance_id: OTHER, company_id: COMPANY, lead_id: LEAD },
        onNode,
      ],
    }))
    expect(sendTextMessage).toHaveBeenCalledWith('token', '106540352242922', '5511999999999', 'olá')
  })

  it('lead sem conversa não dispara texto nem template', async () => {
    const db = scopedDb()
    const base = { instanceId: null, conversationId: null, leadId: LEAD, variables: {} }
    const templateCtx = context(base)
    await expect(sendMetaSessionNode(node(), context(base), db)).rejects.toThrow('conversation_not_found')
    await expect(sendMetaSessionNode(node({ messageType: 'template', templateWindow: 'any' }), templateCtx, db))
      .rejects.toMatchObject({ code: 'recipient_unavailable' })
    await expect(sendMetaSessionNode(
      node({ messageType: 'template', templateWindow: 'any' }),
      context(base),
      scopedDb({ consents: [{ lead_id: LEAD, phone_digits: '5511999999999', status: 'revoked', revoked_at: '2026-03-04T00:00:00.000Z', granted_at: null }] }),
    )).rejects.toMatchObject({ code: 'meta_proactive_not_authorized' })
    expect(templateCtx.variables.meta_sends).toBeUndefined()
    await expect(sendMetaSessionNode(node({ messageType: 'template', templateWindow: 'closed' }), context(base), db))
      .rejects.toThrow('customer_service_window_unproven')
    await expect(sendMetaSessionNode(node({ messageType: 'template', templateWindow: 'open' }), context(base), db))
      .rejects.toThrow('customer_service_window_unproven')
    expect(sendTextMessage).not.toHaveBeenCalled()
    expect(sendTemplateMessage).not.toHaveBeenCalled()
    expect(context(base).variables.meta_sends).toBeUndefined()
  })

  it('isola lead e oportunidade de outra empresa', async () => {
    await expect(sendMetaSessionNode(
      node(),
      context({ conversationId: null, leadId: LEAD }),
      scopedDb({ leadCompany: OTHER_COMPANY, conversations: [onNode] }),
    )).rejects.toThrow('recipient_unavailable')
    await expect(sendMetaSessionNode(
      node(),
      context({ conversationId: null, leadId: null, opportunityId: OPPORTUNITY }),
      scopedDb({ opportunityId: OPPORTUNITY, opportunityCompany: OTHER_COMPANY, conversations: [onNode] }),
    )).rejects.toThrow('recipient_unavailable')
    expect(sendTextMessage).not.toHaveBeenCalled()
  })

  it('separa conexão ausente de destinatário ausente', async () => {
    await expect(sendMetaSessionNode(
      node({ instanceId: null }),
      context({ instanceId: null, conversationId: null, leadId: LEAD }),
      scopedDb(),
    )).rejects.toThrow('meta_connection_required')
    await expect(sendMetaSessionNode(
      node(),
      context({ conversationId: null, leadId: null, opportunityId: null }),
      scopedDb(),
    )).rejects.toThrow('recipient_unavailable')
    expect(sendTextMessage).not.toHaveBeenCalled()
  })

  it('falha de resolução não marca reenvio', async () => {
    const ctx = context({ conversationId: null, leadId: LEAD, variables: {} })
    await expect(sendMetaSessionNode(node(), ctx, scopedDb())).rejects.toThrow('conversation_not_found')
    await expect(sendMetaSessionNode(node(), ctx, scopedDb())).rejects.toThrow('conversation_not_found')
    expect(ctx.variables.meta_sends).toBeUndefined()
  })
})
