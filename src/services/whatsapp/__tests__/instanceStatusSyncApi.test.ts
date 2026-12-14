import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { requestInstanceStatusSync } from '../instanceStatusSyncApi'

const session = { token: 'user-access-token' as string | null }

vi.mock('../../../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: session.token ? { access_token: session.token } : null } }),
    },
  },
}))

describe('tela de instâncias', () => {
  beforeEach(() => {
    session.token = 'user-access-token'
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, updated_count: 1 }), { status: 200 })))
  })

  it('envia o token da sessão e não repete 401, 403 ou falha', async () => {
    const ok = await requestInstanceStatusSync('11111111-1111-4111-8111-111111111111')
    expect(ok).toEqual({ ok: true, updatedCount: 1 })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(
      '/api/sync-whatsapp-status?company_id=11111111-1111-4111-8111-111111111111',
      { headers: { Authorization: 'Bearer user-access-token' } },
    )

    vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 401 }))
    expect(await requestInstanceStatusSync('11111111-1111-4111-8111-111111111111')).toEqual({ ok: false, status: 401 })

    vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 403 }))
    expect(await requestInstanceStatusSync('11111111-1111-4111-8111-111111111111')).toEqual({ ok: false, status: 403 })

    vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 503 }))
    expect(await requestInstanceStatusSync('11111111-1111-4111-8111-111111111111')).toEqual({ ok: false, status: 503 })

    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('sessão ausente não chama o endpoint', async () => {
    session.token = null
    expect(await requestInstanceStatusSync('11111111-1111-4111-8111-111111111111')).toEqual({ ok: false, status: 401 })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('o módulo deixa de chamar a rota sem autenticação', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '../../../components/WhatsAppLife/WhatsAppLifeModule.tsx'),
      'utf8',
    )
    expect(source).toContain('requestInstanceStatusSync')
    expect(source).not.toContain('fetch(`/api/sync-whatsapp-status')
    expect(source).not.toContain('service_role')
  })
})
