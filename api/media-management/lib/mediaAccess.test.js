import { beforeEach, describe, expect, it, vi } from 'vitest'

const createClient = vi.fn()

vi.mock('../../lib/supabaseClient.js', () => ({
  createClient: (...args) => createClient(...args),
}))

vi.mock('../../lib/supabaseEnv.js', () => ({
  publicSupabaseKey: () => 'sb_publishable_test',
  supabaseUrl: () => 'https://example.supabase.co',
}))

const { assertMediaLibraryAccess, assertMediaLibraryDelete } = await import('./mediaAccess.js')

const COMPANY_ID = '11111111-1111-4111-8111-111111111111'

function clientFor({
  user = { id: 'user-1' },
  allowed = true,
  companyAdmin = false,
  parentAdmin = false,
  rpcError = null,
  authError = null,
} = {}) {
  return {
    auth: {
      getUser: async () => ({ data: { user }, error: authError }),
    },
    rpc: async (name) => {
      if (name === 'auth_user_is_company_admin') return { data: companyAdmin, error: rpcError }
      if (name === 'auth_user_is_parent_admin') return { data: parentAdmin, error: rpcError }
      return { data: allowed, error: rpcError }
    },
  }
}

function request(token) {
  return { headers: token ? { authorization: `Bearer ${token}` } : {} }
}

describe('acesso da biblioteca', () => {
  beforeEach(() => {
    createClient.mockReset()
    createClient.mockReturnValue(clientFor())
  })

  it('recusa company_id ausente ou inválido', async () => {
    await expect(assertMediaLibraryAccess(request('jwt'), '')).resolves.toMatchObject({ status: 400 })
    await expect(assertMediaLibraryAccess(request('jwt'), 'empresa')).resolves.toMatchObject({ status: 400 })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('recusa sessão ausente ou inválida', async () => {
    await expect(assertMediaLibraryAccess(request(), COMPANY_ID)).resolves.toMatchObject({ status: 401 })
    createClient.mockReturnValue(clientFor({ user: null, authError: { message: 'expirada' } }))
    await expect(assertMediaLibraryAccess(request('jwt'), COMPANY_ID)).resolves.toMatchObject({ status: 401 })
  })

  it('recusa membership inativo, outra empresa ou partner sem atribuição', async () => {
    createClient.mockReturnValue(clientFor({ allowed: false }))
    await expect(assertMediaLibraryAccess(request('user-jwt'), COMPANY_ID)).resolves.toMatchObject({
      ok: false,
      status: 403,
    })
  })

  it('aceita usuário autorizado e consulta com o JWT da sessão', async () => {
    const result = await assertMediaLibraryAccess(request('user-jwt'), COMPANY_ID)
    expect(result.ok).toBe(true)
    expect(createClient).toHaveBeenCalledWith(
      'https://example.supabase.co',
      'sb_publishable_test',
      expect.objectContaining({
        global: { headers: { Authorization: 'Bearer user-jwt' } },
      }),
    )
    expect(result.supabase.rpc).toBeTypeOf('function')
  })

  it('não transforma falha do helper em acesso negado', async () => {
    createClient.mockReturnValue(clientFor({ rpcError: { message: 'db' } }))
    await expect(assertMediaLibraryAccess(request('user-jwt'), COMPANY_ID)).resolves.toMatchObject({ status: 500 })
  })
})

describe('exclusão de pasta', () => {
  beforeEach(() => {
    createClient.mockReset()
  })

  it('nega seller, manager, partner, inativo e outra empresa', async () => {
    createClient.mockReturnValue(clientFor({ allowed: true, companyAdmin: false, parentAdmin: false }))
    await expect(assertMediaLibraryDelete(request('user-jwt'), COMPANY_ID)).resolves.toMatchObject({
      ok: false,
      status: 403,
    })
  })

  it('permite admin da própria empresa e super_admin ou system_admin da pai', async () => {
    createClient.mockReturnValue(clientFor({ companyAdmin: true, parentAdmin: false }))
    await expect(assertMediaLibraryDelete(request('user-jwt'), COMPANY_ID)).resolves.toMatchObject({ ok: true })

    createClient.mockReturnValue(clientFor({ companyAdmin: false, parentAdmin: true }))
    await expect(assertMediaLibraryDelete(request('user-jwt'), COMPANY_ID)).resolves.toMatchObject({ ok: true })
  })

  it('não consulta o helper de inserção', async () => {
    const rpc = vi.fn(async (name) => {
      if (name === 'auth_user_can_insert_company_library') {
        throw new Error('helper de inserção não autoriza exclusão')
      }
      return { data: name === 'auth_user_is_company_admin', error: null }
    })
    createClient.mockReturnValue({
      auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
      rpc,
    })
    await expect(assertMediaLibraryDelete(request('user-jwt'), COMPANY_ID)).resolves.toMatchObject({ ok: true })
    expect(rpc.mock.calls.map((call) => call[0])).not.toContain('auth_user_can_insert_company_library')
  })
})
