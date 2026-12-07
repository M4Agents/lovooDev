// =============================================================================
// src/services/__tests__/metaWhatsAppApi.test.ts
//
// Contrato do service metaWhatsAppApi — foco nos métodos S7:
//   completeOnboarding  → discriminated union CompleteResult
//   resolveWabaSelection → POST /resolve-waba
//
// Cobertura:
//   S1  connected válido
//   S2  selection_required válido
//   S3  continuation_token ausente → rejeitar
//   S4  options vazio → rejeitar
//   S5  option malformado → rejeitar
//   S6  indexes duplicados → rejeitar
//   S7  resolve body EXATO sem company_id
//   S8  resolve valida instance
//   S9  erro backend propagado com segurança
//
// Segurança: nenhum token/code/secret real nos fixtures.
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { metaWhatsAppApi }                      from '../metaWhatsAppApi'

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock('../../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: 'fake-access-token' } },
      }),
    },
  },
}))

// Limpar call counts do fetch spy entre testes
beforeEach(() => {
  vi.clearAllMocks()
})

// ── Fixtures ──────────────────────────────────────────────────────────────────

const FAKE_INSTANCE = {
  id:              'inst-s7-001',
  phone_number_id: '111111111111',
  waba_id:         '222222222222',
  phone_number:    '+55 11 99999-0000',
  verified_name:   'Test WABA',
  status:          'connected' as const,
}

const FAKE_CONTINUATION_TOKEN = 'eyJhbGciOiJBMjU2R0NNIn0.FAKE_TOKEN_FOR_TESTS'

const FAKE_OPTIONS = [
  { index: 0, label: '+55 11 99999-0000', name: 'Test WABA'     },
  { index: 1, label: '+55 11 99999-1111', name: null             },
]

// Helper: criar mock de fetch com body JSON e status
function mockFetch(body: unknown, status = 200) {
  return vi.spyOn(global, 'fetch').mockResolvedValueOnce({
    ok:   status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response)
}

// =============================================================================
// completeOnboarding — discriminated union
// =============================================================================

describe('metaWhatsAppApi.completeOnboarding', () => {

  const PAYLOAD = { state: 'fake-state', code: 'fake-code' }

  // S1 — connected válido ─────────────────────────────────────────────────────
  it('S1: resposta connected → kind=connected com instance', async () => {
    mockFetch({ instance: FAKE_INSTANCE })
    const result = await metaWhatsAppApi.completeOnboarding(PAYLOAD)
    expect(result.kind).toBe('connected')
    if (result.kind === 'connected') {
      expect(result.instance.id).toBe('inst-s7-001')
    }
  })

  // S2 — selection_required válido ────────────────────────────────────────────
  it('S2: selection_required válido → kind=selection com options', async () => {
    mockFetch({
      status:             'selection_required',
      continuation_token: FAKE_CONTINUATION_TOKEN,
      options:            FAKE_OPTIONS,
    })
    const result = await metaWhatsAppApi.completeOnboarding(PAYLOAD)
    expect(result.kind).toBe('selection')
    if (result.kind === 'selection') {
      expect(result.continuation_token).toBe(FAKE_CONTINUATION_TOKEN)
      expect(result.options).toHaveLength(2)
      expect(result.options[0]).toEqual({ index: 0, label: '+55 11 99999-0000', name: 'Test WABA' })
      expect(result.options[1]).toEqual({ index: 1, label: '+55 11 99999-1111', name: null })
    }
  })

  // S3 — continuation_token ausente ───────────────────────────────────────────
  it('S3: continuation_token ausente → rejeitar com "Resposta inválida"', async () => {
    mockFetch({ status: 'selection_required', options: FAKE_OPTIONS })
    await expect(metaWhatsAppApi.completeOnboarding(PAYLOAD))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  it('S3b: continuation_token vazio → rejeitar', async () => {
    mockFetch({ status: 'selection_required', continuation_token: '   ', options: FAKE_OPTIONS })
    await expect(metaWhatsAppApi.completeOnboarding(PAYLOAD))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  // S4 — options vazio ─────────────────────────────────────────────────────────
  it('S4: options array vazio → rejeitar', async () => {
    mockFetch({ status: 'selection_required', continuation_token: FAKE_CONTINUATION_TOKEN, options: [] })
    await expect(metaWhatsAppApi.completeOnboarding(PAYLOAD))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  it('S4b: options ausente → rejeitar', async () => {
    mockFetch({ status: 'selection_required', continuation_token: FAKE_CONTINUATION_TOKEN })
    await expect(metaWhatsAppApi.completeOnboarding(PAYLOAD))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  // S5 — option malformado ─────────────────────────────────────────────────────
  it('S5a: option com index negativo → rejeitar', async () => {
    mockFetch({
      status:             'selection_required',
      continuation_token: FAKE_CONTINUATION_TOKEN,
      options:            [{ index: -1, label: '+55 11 99999-0000', name: null }],
    })
    await expect(metaWhatsAppApi.completeOnboarding(PAYLOAD))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  it('S5b: option com index float → rejeitar', async () => {
    mockFetch({
      status:             'selection_required',
      continuation_token: FAKE_CONTINUATION_TOKEN,
      options:            [{ index: 0.5, label: '+55 11 99999-0000', name: null }],
    })
    await expect(metaWhatsAppApi.completeOnboarding(PAYLOAD))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  it('S5c: option com label vazio → rejeitar', async () => {
    mockFetch({
      status:             'selection_required',
      continuation_token: FAKE_CONTINUATION_TOKEN,
      options:            [{ index: 0, label: '', name: null }],
    })
    await expect(metaWhatsAppApi.completeOnboarding(PAYLOAD))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  it('S5d: option com name não-string não-null → rejeitar', async () => {
    mockFetch({
      status:             'selection_required',
      continuation_token: FAKE_CONTINUATION_TOKEN,
      options:            [{ index: 0, label: '+55 11 99999-0000', name: 42 }],
    })
    await expect(metaWhatsAppApi.completeOnboarding(PAYLOAD))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  // S6 — indexes duplicados ────────────────────────────────────────────────────
  it('S6: indexes duplicados → rejeitar', async () => {
    mockFetch({
      status:             'selection_required',
      continuation_token: FAKE_CONTINUATION_TOKEN,
      options: [
        { index: 0, label: '+55 11 99999-0000', name: null },
        { index: 0, label: '+55 11 99999-1111', name: null },
      ],
    })
    await expect(metaWhatsAppApi.completeOnboarding(PAYLOAD))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  // status desconhecido + sem instance → rejeitar
  it('S-extra: status desconhecido sem instance → rejeitar', async () => {
    mockFetch({ status: 'unknown_status' })
    await expect(metaWhatsAppApi.completeOnboarding(PAYLOAD))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  // Erro HTTP → rejeitar com mensagem do backend
  it('S-http-err: HTTP 400 → rejeitar com erro do backend', async () => {
    mockFetch({ error: 'invalid_state' }, 400)
    await expect(metaWhatsAppApi.completeOnboarding(PAYLOAD))
      .rejects.toThrow('invalid_state')
  })
})

// =============================================================================
// resolveWabaSelection
// =============================================================================

describe('metaWhatsAppApi.resolveWabaSelection', () => {

  // S7 — body EXATO sem company_id ────────────────────────────────────────────
  it('S7: envia body EXATO { continuation_token, selected_index } sem company_id', async () => {
    const fetchSpy = mockFetch({ instance: FAKE_INSTANCE })
    await metaWhatsAppApi.resolveWabaSelection(FAKE_CONTINUATION_TOKEN, 1)

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [, init] = fetchSpy.mock.calls[0]
    const body = JSON.parse((init as RequestInit).body as string)

    expect(body).toEqual({
      continuation_token: FAKE_CONTINUATION_TOKEN,
      selected_index:     1,
    })
    // Garantir que company_id NÃO foi enviado
    expect(body).not.toHaveProperty('company_id')
  })

  // S8 — valida instance na resposta ──────────────────────────────────────────
  it('S8: resposta válida → retorna instance', async () => {
    mockFetch({ instance: FAKE_INSTANCE })
    const result = await metaWhatsAppApi.resolveWabaSelection(FAKE_CONTINUATION_TOKEN, 0)
    expect(result.id).toBe('inst-s7-001')
    expect(result.phone_number_id).toBe('111111111111')
  })

  it('S8b: resposta sem instance.id → rejeitar', async () => {
    mockFetch({ instance: { phone_number_id: '111' } })
    await expect(metaWhatsAppApi.resolveWabaSelection(FAKE_CONTINUATION_TOKEN, 0))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  it('S8c: resposta sem instance → rejeitar', async () => {
    mockFetch({})
    await expect(metaWhatsAppApi.resolveWabaSelection(FAKE_CONTINUATION_TOKEN, 0))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  // S9 — erro backend propagado ────────────────────────────────────────────────
  it('S9a: HTTP 400 invalid_continuation → rejeitar com código', async () => {
    mockFetch({ error: 'invalid_continuation' }, 400)
    await expect(metaWhatsAppApi.resolveWabaSelection(FAKE_CONTINUATION_TOKEN, 0))
      .rejects.toThrow('invalid_continuation')
  })

  it('S9b: HTTP 409 phone_number_already_connected → rejeitar com código', async () => {
    mockFetch({ error: 'phone_number_already_connected' }, 409)
    await expect(metaWhatsAppApi.resolveWabaSelection(FAKE_CONTINUATION_TOKEN, 0))
      .rejects.toThrow('phone_number_already_connected')
  })

  it('S9c: HTTP 403 forbidden → rejeitar com código', async () => {
    mockFetch({ error: 'forbidden' }, 403)
    await expect(metaWhatsAppApi.resolveWabaSelection(FAKE_CONTINUATION_TOKEN, 0))
      .rejects.toThrow('forbidden')
  })

  it('S9d: HTTP 500 internal_error → rejeitar com código', async () => {
    mockFetch({ error: 'internal_error' }, 500)
    await expect(metaWhatsAppApi.resolveWabaSelection(FAKE_CONTINUATION_TOKEN, 0))
      .rejects.toThrow('internal_error')
  })

  it('S9e: erro de rede (fetch throws) → rejeitar', async () => {
    vi.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('Failed to fetch'))
    await expect(metaWhatsAppApi.resolveWabaSelection(FAKE_CONTINUATION_TOKEN, 0))
      .rejects.toThrow('Failed to fetch')
  })
})

// =============================================================================
// SVC-01..03 — MVP4B: metaWhatsAppApi.sendTemplate — contrato de payload
// =============================================================================

describe('metaWhatsAppApi.sendTemplate — MVP4B payload', () => {
  const COMP   = 'co-svc-001'
  const INST   = 'inst-svc-001'
  const CONV   = 'conv-svc-001'
  const TNAME  = 'promo_image'
  const TLANG  = 'pt_BR'
  const PARAMS = { body: { '1': 'Teste' } }
  const ASSET  = 'asset-uuid-001'

  function captureBody(): Promise<Record<string, unknown>> {
    return new Promise(resolve => {
      vi.spyOn(global, 'fetch').mockImplementationOnce(async (_url, opts) => {
        const body = JSON.parse((opts?.body as string) ?? '{}') as Record<string, unknown>
        resolve(body)
        return new Response(JSON.stringify({ ok: true, message_id: 'wamid.svc-001' }), { status: 200 })
      })
    })
  }

  it('SVC-01: com headerMediaAssetId → body contém header_media_asset_id exato', async () => {
    const bodyPromise = captureBody()
    // Não aguardar resultado — só o body
    void metaWhatsAppApi.sendTemplate(COMP, INST, CONV, TNAME, TLANG, PARAMS, ASSET)
    const body = await bodyPromise
    expect(body.header_media_asset_id).toBe(ASSET)
  })

  it('SVC-02: sem headerMediaAssetId → body NÃO contém header_media_asset_id', async () => {
    const bodyPromise = captureBody()
    void metaWhatsAppApi.sendTemplate(COMP, INST, CONV, TNAME, TLANG, PARAMS, undefined)
    const body = await bodyPromise
    expect(body).not.toHaveProperty('header_media_asset_id')
  })

  it('SVC-03: nenhum campo proibido aparece no body (mime, filename, url, s3_key, media_id)', async () => {
    const bodyPromise = captureBody()
    void metaWhatsAppApi.sendTemplate(COMP, INST, CONV, TNAME, TLANG, PARAMS, ASSET)
    const body = await bodyPromise
    const forbidden = ['mime', 'mime_type', 'filename', 'url', 'preview_url', 's3_key', 'media_id', 'to', 'wa_id', 'waba_id', 'phone_number_id', 'token', 'access_token', 'components']
    for (const key of forbidden) {
      expect(body, `body não deve conter '${key}'`).not.toHaveProperty(key)
    }
  })
})

// =============================================================================
// disconnectInstance — MVP5.A4
// =============================================================================

describe('metaWhatsAppApi.disconnectInstance', () => {
  const COMPANY_ID  = 'aaaa0000-0000-0000-0000-000000000001'
  const INSTANCE_ID = 'cccc0000-0000-0000-0000-000000000003'

  it('envia POST com company_id e instance_id apenas', async () => {
    const fetchSpy = mockFetch({
      ok: true, instance_id: INSTANCE_ID, status: 'disconnected',
    })
    const result = await metaWhatsAppApi.disconnectInstance(COMPANY_ID, INSTANCE_ID)
    expect(result).toEqual({ ok: true, instance_id: INSTANCE_ID, status: 'disconnected' })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0]
    expect(url).toBe('/api/whatsapp/meta/instances/disconnect')
    expect((init as RequestInit).method).toBe('POST')
    const body = JSON.parse((init as RequestInit).body as string)
    expect(body).toEqual({ company_id: COMPANY_ID, instance_id: INSTANCE_ID })
    expect(body).not.toHaveProperty('access_token')
    expect(body).not.toHaveProperty('phone_number_id')
    expect(body).not.toHaveProperty('waba_id')
    expect(body).not.toHaveProperty('status')
  })

  it('propaga 403 / 404 / 409 / 500 sem tratar como sucesso', async () => {
    mockFetch({ error: 'Permissão insuficiente para esta operação' }, 403)
    await expect(metaWhatsAppApi.disconnectInstance(COMPANY_ID, INSTANCE_ID))
      .rejects.toThrow('Permissão insuficiente para esta operação')

    mockFetch({ error: 'instance_not_found' }, 404)
    await expect(metaWhatsAppApi.disconnectInstance(COMPANY_ID, INSTANCE_ID))
      .rejects.toThrow('instance_not_found')

    mockFetch({ error: 'instance_state_conflict' }, 409)
    await expect(metaWhatsAppApi.disconnectInstance(COMPANY_ID, INSTANCE_ID))
      .rejects.toThrow('instance_state_conflict')

    mockFetch({ error: 'internal_error' }, 500)
    await expect(metaWhatsAppApi.disconnectInstance(COMPANY_ID, INSTANCE_ID))
      .rejects.toThrow('internal_error')
  })

  it('200 malformado não é sucesso', async () => {
    mockFetch({ ok: true, instance_id: INSTANCE_ID, status: 'connected' })
    await expect(metaWhatsAppApi.disconnectInstance(COMPANY_ID, INSTANCE_ID))
      .rejects.toThrow('Resposta inválida do servidor')
  })

  it('não envia token no body', async () => {
    const fetchSpy = mockFetch({
      ok: true, instance_id: INSTANCE_ID, status: 'disconnected',
    })
    await metaWhatsAppApi.disconnectInstance(COMPANY_ID, INSTANCE_ID)
    const [, init] = fetchSpy.mock.calls[0]
    const serialized = JSON.stringify(init)
    expect(serialized).not.toMatch(/EAAAN|access_token_enc|registration_pin/)
  })
})

describe('metaWhatsAppApi.reconnectInstance', () => {
  const COMPANY_ID  = 'aaaa0000-0000-0000-0000-000000000001'
  const INSTANCE_ID = 'cccc0000-0000-0000-0000-000000000003'

  it('envia só company_id e instance_id ao endpoint existente', async () => {
    const fetchSpy = mockFetch({
      ok: true, instance_id: INSTANCE_ID, status: 'connected',
    })
    const result = await metaWhatsAppApi.reconnectInstance(COMPANY_ID, INSTANCE_ID)
    expect(result).toEqual({ ok: true, instance_id: INSTANCE_ID, status: 'connected' })
    const [url, init] = fetchSpy.mock.calls[0]
    expect(url).toBe('/api/whatsapp/meta/instances/reconnect')
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      company_id: COMPANY_ID,
      instance_id: INSTANCE_ID,
    })
    expect(JSON.stringify(init)).not.toMatch(/access_token|registration_pin|waba_id/)
  })

  it('falha de inscrição e corpo inválido não são sucesso', async () => {
    mockFetch({ error: 'waba_subscribe_unconfirmed' }, 502)
    await expect(metaWhatsAppApi.reconnectInstance(COMPANY_ID, INSTANCE_ID))
      .rejects.toThrow('waba_subscribe_unconfirmed')

    mockFetch({ ok: true, instance_id: INSTANCE_ID, status: 'disconnected' })
    await expect(metaWhatsAppApi.reconnectInstance(COMPANY_ID, INSTANCE_ID))
      .rejects.toThrow('Resposta inválida do servidor')
  })
})
