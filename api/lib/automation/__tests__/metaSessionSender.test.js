import { describe, it, expect, vi, beforeEach } from 'vitest'

const sendTextMessage = vi.fn()
const uploadMedia = vi.fn()
const sendSessionMediaMessage = vi.fn()
const sendAudioMessage = vi.fn()

vi.mock('../../meta-whatsapp/graphClient.js', () => ({
  sendTextMessage: (...args) => sendTextMessage(...args),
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
  uploadMedia.mockReset()
  sendSessionMediaMessage.mockReset()
  sendAudioMessage.mockReset()
  sendTextMessage.mockResolvedValue({ messageId: 'wamid.OUT' })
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
