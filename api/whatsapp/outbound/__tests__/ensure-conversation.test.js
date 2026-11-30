import { beforeEach, describe, expect, it, vi } from 'vitest'

const validateMetaCaller = vi.fn()
const rpc = vi.fn()
const getSupabaseAdmin = vi.fn()

vi.mock('../../../lib/automation/supabaseAdmin.js', () => ({
  getSupabaseAdmin: () => getSupabaseAdmin(),
}))

vi.mock('../../../lib/meta-whatsapp/validateMetaCaller.js', () => ({
  validateMetaCaller: (...args) => validateMetaCaller(...args),
  META_SEND_ROLES: ['seller'],
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ rpc }),
}))

const { default: handler } = await import('../ensure-conversation.js')

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
}

describe('POST /api/whatsapp/outbound/ensure-conversation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.VITE_SUPABASE_URL = 'https://example.supabase.co'
    process.env.VITE_SUPABASE_ANON_KEY = 'anon'
    getSupabaseAdmin.mockReturnValue({})
  })

  it('recusa Uazapi para Uazapi', async () => {
    const res = response()
    await handler({
      method: 'POST',
      body: {
        company_id: 'company',
        source_provider: 'uazapi',
        target_provider: 'uazapi',
        source_conversation_id: 'a',
        target_instance_id: 'b',
      },
      headers: { authorization: 'Bearer token' },
    }, res)
    expect(res.statusCode).toBe(400)
    expect(validateMetaCaller).not.toHaveBeenCalled()
  })

  it('devolve conflito sem criar outro destino', async () => {
    validateMetaCaller.mockResolvedValue({ ok: true, companyId: 'company', userId: 'user' })
    rpc.mockResolvedValue({ data: { success: false, error: 'conflict' }, error: null })
    const res = response()
    await handler({
      method: 'POST',
      body: {
        company_id: 'company',
        source_provider: 'uazapi',
        target_provider: 'meta',
        source_conversation_id: '11111111-1111-4111-8111-111111111111',
        target_instance_id: '22222222-2222-4222-8222-222222222222',
      },
      headers: { authorization: 'Bearer token' },
    }, res)
    expect(res.statusCode).toBe(409)
    expect(rpc).toHaveBeenCalledWith('ensure_cross_provider_conversation', expect.objectContaining({
      p_company_id: 'company',
      p_target_provider: 'meta',
    }))
  })

  it('nega antes da RPC quando a autorização falha', async () => {
    validateMetaCaller.mockResolvedValue({ ok: false, status: 403, error: 'forbidden' })
    const res = response()
    await handler({
      method: 'POST',
      body: {
        company_id: 'company',
        source_provider: 'meta',
        target_provider: 'meta',
        source_conversation_id: 'a',
        target_instance_id: 'b',
      },
      headers: { authorization: 'Bearer token' },
    }, res)
    expect(res.statusCode).toBe(403)
    expect(rpc).not.toHaveBeenCalled()
  })
})
