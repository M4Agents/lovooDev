import { describe, it, expect, vi, beforeEach } from 'vitest'

const uploadMedia = vi.fn()
const sendTemplateMessage = vi.fn()
const listMessageTemplates = vi.fn()
const validateMediaAsset = vi.fn()
const importLeadMediaToLibrary = vi.fn()
const loadLastInboundTimestamp = vi.fn()
const resolveCustomerServiceWindow = vi.fn()

vi.mock('../../meta-whatsapp/graphClient.js', () => ({
  uploadMedia: (...args) => uploadMedia(...args),
  sendTemplateMessage: (...args) => sendTemplateMessage(...args),
  listMessageTemplates: (...args) => listMessageTemplates(...args),
}))
vi.mock('../../meta-whatsapp/mediaAsset.js', () => ({
  validateMediaAsset: (...args) => validateMediaAsset(...args),
}))
vi.mock('../../meta-whatsapp/importLeadMedia.js', () => ({
  importLeadMediaToLibrary: (...args) => importLeadMediaToLibrary(...args),
}))
vi.mock('../../meta-whatsapp/customerServiceWindow.js', () => ({
  loadLastInboundTimestamp: (...args) => loadLastInboundTimestamp(...args),
  resolveCustomerServiceWindow: (...args) => resolveCustomerServiceWindow(...args),
}))
vi.mock('../../meta-whatsapp/updateConversationPreview.js', () => ({
  updateConversationPreview: vi.fn(async () => ({ outcome: 'updated' })),
}))
vi.mock('../../meta-whatsapp/outboundStatusTracking.js', () => ({
  reconcilePersistedOutboundStatus: vi.fn(async () => ({ ok: true })),
}))

import { sendMetaTemplateNode } from '../metaTemplateSender.js'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const ASSET = '9567d248-37af-4db0-b369-f5f14bc231b3'
const LMU = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const IMPORTED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

function chain(result) {
  const builder = {
    select: () => builder,
    insert: () => builder,
    update: () => builder,
    eq: () => builder,
    is: () => builder,
    maybeSingle: () => Promise.resolve(result),
    single: () => Promise.resolve(result),
    then: (ok, fail) => Promise.resolve(result).then(ok, fail),
  }
  return builder
}

function supabase() {
  return {
    from(table) {
      if (table === 'leads') {
        return chain({
          data: { id: 42044, phone: '5511999999999', phone_normalized: '5511999999999' },
          error: null,
        })
      }
      if (table === 'lead_whatsapp_consents') return chain({ data: [], error: null })
      return chain({ data: null, error: null })
    },
  }
}

function context(extra = {}) {
  return {
    executionId: 'exec-1',
    companyId: COMPANY,
    leadId: 42044,
    variables: {},
    ...extra,
  }
}

function instance() {
  return { id: '33333333-3333-4333-8333-333333333333', company_id: COMPANY, phone_number_id: '106', waba_id: 'waba', status: 'connected' }
}

function conversation() {
  return { id: '88888888-8888-4888-8888-888888888888', wa_id: '5511999999999' }
}

function template(format, buttons = [{ type: 'QUICK_REPLY', text: 'Sim' }]) {
  const components = [{ type: 'BODY', text: 'Olá' }]
  if (format === 'TEXT') components.unshift({ type: 'HEADER', format: 'TEXT', text: 'Aviso' })
  else if (format) components.unshift({ type: 'HEADER', format })
  if (buttons) components.push({ type: 'BUTTONS', buttons })
  return {
    name: 'lovoo_e2e_image_quick_reply',
    language: 'pt_BR',
    status: 'APPROVED',
    parameter_format: 'POSITIONAL',
    components,
  }
}

function node(config) {
  return {
    id: 'message-1',
    data: {
      config: {
        messageType: 'template',
        templateName: 'lovoo_e2e_image_quick_reply',
        templateLanguage: 'pt_BR',
        templateWindow: 'closed',
        parameterValues: { body: {} },
        ...config,
      },
    },
  }
}

beforeEach(() => {
  uploadMedia.mockReset()
  sendTemplateMessage.mockReset()
  listMessageTemplates.mockReset()
  validateMediaAsset.mockReset()
  importLeadMediaToLibrary.mockReset()
  loadLastInboundTimestamp.mockReset()
  resolveCustomerServiceWindow.mockReset()
  uploadMedia.mockResolvedValue({ mediaId: 'media-1' })
  sendTemplateMessage.mockResolvedValue({ messageId: 'wamid.TPL' })
  loadLastInboundTimestamp.mockResolvedValue({ ok: true, lastInboundAt: '2020-01-01T00:00:00.000Z' })
  resolveCustomerServiceWindow.mockReturnValue({ state: 'closed' })
  validateMediaAsset.mockImplementation(async ({ expectedMediaType }) => ({
    assetId: ASSET,
    blob: new Uint8Array([1]),
    mimeType: expectedMediaType === 'DOCUMENT' ? 'application/pdf' : expectedMediaType === 'VIDEO' ? 'video/mp4' : 'image/png',
    size: 1,
    mediaType: expectedMediaType,
    ...(expectedMediaType === 'DOCUMENT' ? { filename: 'arquivo.pdf' } : {}),
  }))
})

describe('cabeçalho de template na automação', () => {
  it.each(['IMAGE', 'VIDEO', 'DOCUMENT'])('envia %s com referência da biblioteca', async (format) => {
    listMessageTemplates.mockResolvedValue({ templates: [template(format)], nextCursor: null })
    await sendMetaTemplateNode({
      supabase: supabase(),
      context: context(),
      node: node({ headerMediaAssetId: `cml:${ASSET}` }),
      instance: instance(),
      conversation: conversation(),
      to: '5511999999999',
      token: 'token',
    })
    expect(validateMediaAsset).toHaveBeenCalledWith(expect.objectContaining({
      companyId: COMPANY,
      assetId: ASSET,
      expectedMediaType: format,
    }))
    expect(importLeadMediaToLibrary).not.toHaveBeenCalled()
    expect(uploadMedia).toHaveBeenCalledTimes(1)
    expect(sendTemplateMessage).toHaveBeenCalledTimes(1)
    expect(loadLastInboundTimestamp).toHaveBeenCalledTimes(2)
  })

  it('aceita UUID puro e importa LMU só depois da janela', async () => {
    listMessageTemplates.mockResolvedValue({ templates: [template('IMAGE', null)], nextCursor: null })
    await sendMetaTemplateNode({
      supabase: supabase(),
      context: context(),
      node: node({ headerMediaAssetId: ASSET.toUpperCase(), templateWindow: 'any' }),
      instance: instance(),
      conversation: conversation(),
      to: '5511999999999',
      token: 'token',
    })
    expect(validateMediaAsset.mock.calls[0][0].assetId).toBe(ASSET)
    expect(importLeadMediaToLibrary).not.toHaveBeenCalled()

    importLeadMediaToLibrary.mockResolvedValue({ ok: true, id: IMPORTED })
    await sendMetaTemplateNode({
      supabase: supabase(),
      context: context(),
      node: node({ headerMediaAssetId: `lmu:${LMU}` }),
      instance: instance(),
      conversation: conversation(),
      to: '5511999999999',
      token: 'token',
    })
    expect(importLeadMediaToLibrary).toHaveBeenCalledWith(expect.objectContaining({
      companyId: COMPANY,
      sourceId: LMU,
    }))
    expect(validateMediaAsset.mock.calls.at(-1)[0].assetId).toBe(IMPORTED)
  })

  it('não importa quando a janela bloqueia e confere de novo antes do envio', async () => {
    listMessageTemplates.mockResolvedValue({ templates: [template('IMAGE')], nextCursor: null })
    resolveCustomerServiceWindow.mockReturnValue({ state: 'open' })
    await expect(sendMetaTemplateNode({
      supabase: supabase(),
      context: context(),
      node: node({ headerMediaAssetId: `lmu:${LMU}` }),
      instance: instance(),
      conversation: conversation(),
      to: '5511999999999',
      token: 'token',
    })).rejects.toThrow('customer_service_window_open')
    expect(importLeadMediaToLibrary).not.toHaveBeenCalled()
    expect(uploadMedia).not.toHaveBeenCalled()

    resolveCustomerServiceWindow.mockReturnValue({ state: 'closed' })
    loadLastInboundTimestamp
      .mockResolvedValueOnce({ ok: true, lastInboundAt: '2020-01-01T00:00:00.000Z' })
      .mockResolvedValueOnce({ ok: false })
    const ctx = context()
    await expect(sendMetaTemplateNode({
      supabase: supabase(),
      context: ctx,
      node: node({ headerMediaAssetId: `cml:${ASSET}` }),
      instance: instance(),
      conversation: conversation(),
      to: '5511999999999',
      token: 'token',
    })).rejects.toThrow('customer_service_window_unproven')
    expect(uploadMedia).not.toHaveBeenCalled()
    expect(ctx.variables.meta_sends['message-1'].state).toBe('attempted')
    await expect(sendMetaTemplateNode({
      supabase: supabase(),
      context: ctx,
      node: node({ headerMediaAssetId: `cml:${ASSET}` }),
      instance: instance(),
      conversation: conversation(),
      to: '5511999999999',
      token: 'token',
    })).rejects.toThrow('meta_send_already_attempted')
  })

  it('rejeita mídia inválida, ausente, de outra empresa e MIME incompatível', async () => {
    listMessageTemplates.mockResolvedValue({ templates: [template('IMAGE', null)], nextCursor: null })
    const send = (headerMediaAssetId) => sendMetaTemplateNode({
      supabase: supabase(),
      context: context(),
      node: node({ headerMediaAssetId, templateWindow: 'any' }),
      instance: instance(),
      conversation: conversation(),
      to: '5511999999999',
      token: 'token',
    })
    await expect(send('cml:invalido')).rejects.toThrow('media_asset_invalid')
    importLeadMediaToLibrary.mockResolvedValue({ ok: false, error: 'source_not_found', status: 404 })
    await expect(send(`lmu:${LMU}`)).rejects.toThrow('media_asset_not_found')
    expect(validateMediaAsset).not.toHaveBeenCalled()
    importLeadMediaToLibrary.mockResolvedValue({ ok: true, id: ASSET })
    validateMediaAsset.mockRejectedValueOnce(Object.assign(new Error('media_asset_not_found'), { code: 'media_asset_not_found' }))
    await expect(send(OTHER)).rejects.toThrow('media_asset_not_found')
    validateMediaAsset.mockRejectedValueOnce(Object.assign(new Error('media_asset_type_mismatch'), { code: 'media_asset_type_mismatch' }))
    await expect(send(ASSET)).rejects.toThrow('media_asset_type_mismatch')
    expect(uploadMedia).not.toHaveBeenCalled()
    expect(sendTemplateMessage).not.toHaveBeenCalled()
  })

  it('envia texto, cabeçalho textual e botões sem tratar a referência como mídia', async () => {
    listMessageTemplates.mockResolvedValue({ templates: [template(null)], nextCursor: null })
    await sendMetaTemplateNode({
      supabase: supabase(),
      context: context(),
      node: node({ templateWindow: 'any' }),
      instance: instance(),
      conversation: conversation(),
      to: '5511999999999',
      token: 'token',
    })
    listMessageTemplates.mockResolvedValue({ templates: [template('TEXT')], nextCursor: null })
    await sendMetaTemplateNode({
      supabase: supabase(),
      context: context(),
      node: node({ templateWindow: 'any' }),
      instance: instance(),
      conversation: conversation(),
      to: '5511999999999',
      token: 'token',
    })
    await expect(sendMetaTemplateNode({
      supabase: supabase(),
      context: context(),
      node: node({ templateWindow: 'any', headerMediaAssetId: ASSET }),
      instance: instance(),
      conversation: conversation(),
      to: '5511999999999',
      token: 'token',
    })).rejects.toThrow('media_header_unexpected')
    expect(validateMediaAsset).not.toHaveBeenCalled()
    expect(sendTemplateMessage).toHaveBeenCalledTimes(2)
  })
})
