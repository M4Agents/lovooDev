import { beforeEach, describe, expect, it, vi } from 'vitest'

const assertMediaLibraryAccess = vi.fn()
const assertMediaLibraryDelete = vi.fn()

vi.mock('../../media-management/lib/mediaAccess.js', () => ({
  assertMediaLibraryAccess: (...args) => assertMediaLibraryAccess(...args),
  assertMediaLibraryDelete: (...args) => assertMediaLibraryDelete(...args),
}))

const handler = (await import('./folders.js')).default
const COMPANY_ID = '11111111-1111-4111-8111-111111111111'

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
}

function query(result) {
  const chain = new Proxy(() => chain, {
    get(_target, prop) {
      if (prop === 'then') return (resolve, reject) => Promise.resolve(result).then(resolve, reject)
      return () => chain
    },
    apply() {
      return chain
    },
  })
  return { from: () => chain }
}

describe('pastas da empresa', () => {
  beforeEach(() => {
    assertMediaLibraryAccess.mockReset()
    assertMediaLibraryDelete.mockReset()
  })

  it('recusa GET sem sessão', async () => {
    assertMediaLibraryAccess.mockResolvedValue({ ok: false, status: 401, error: 'Sessão necessária' })
    const res = response()
    await handler({ method: 'GET', query: { company_id: COMPANY_ID }, headers: {} }, res)
    expect(res.statusCode).toBe(401)
    expect(assertMediaLibraryDelete).not.toHaveBeenCalled()
  })

  it('recusa POST, PUT e DELETE sem sessão', async () => {
    assertMediaLibraryAccess.mockResolvedValue({ ok: false, status: 401, error: 'Sessão necessária' })
    assertMediaLibraryDelete.mockResolvedValue({ ok: false, status: 401, error: 'Sessão necessária' })
    for (const method of ['POST', 'PUT']) {
      const res = response()
      await handler({ method, query: { company_id: COMPANY_ID }, body: {}, headers: {} }, res)
      expect(res.statusCode).toBe(401)
    }
    const deleted = response()
    await handler({ method: 'DELETE', query: { company_id: COMPANY_ID }, body: {}, headers: {} }, deleted)
    expect(deleted.statusCode).toBe(401)
    expect(assertMediaLibraryDelete).toHaveBeenCalled()
  })

  it('impede excluir pasta de sistema', async () => {
    assertMediaLibraryDelete.mockResolvedValue({
      ok: true,
      companyId: COMPANY_ID,
      supabase: query({
        data: { id: 'folder-1', name: 'Chat', path: '/chat', is_system_folder: true },
        error: null,
      }),
    })
    const res = response()
    await handler({
      method: 'DELETE',
      query: { company_id: COMPANY_ID },
      body: { folder_id: 'folder-1' },
      headers: { authorization: 'Bearer user-jwt' },
    }, res)
    expect(res.statusCode).toBe(403)
    expect(res.body.error).toBe('Pasta protegida')
  })

  it('cria as pastas padrão quando a empresa ainda não tem pasta', async () => {
    const inserted = []
    const supabase = {
      from() {
        return {
          select() {
            return this
          },
          eq() {
            return this
          },
          order() {
            return Promise.resolve({ data: [], error: null })
          },
          insert(rows) {
            inserted.push(...rows)
            return { select: () => Promise.resolve({ data: rows, error: null }) }
          },
        }
      },
    }
    assertMediaLibraryAccess.mockResolvedValue({ ok: true, companyId: COMPANY_ID, supabase })
    const res = response()
    await handler({ method: 'GET', query: { company_id: COMPANY_ID }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(inserted.map((folder) => folder.name)).toEqual(['Marketing', 'Produtos', 'Documentos', 'Templates'])
    expect(inserted.every((folder) => folder.is_system_folder === false)).toBe(true)
  })

  it('reconsulta as pastas quando a constraint única rejeita a criação concorrente', async () => {
    let reads = 0
    const supabase = {
      from() {
        return {
          select() { return this },
          eq() { return this },
          order() {
            reads += 1
            const data = reads === 1 ? [] : [{ id: 'marketing', name: 'Marketing', path: '/marketing' }]
            return Promise.resolve({ data, error: null })
          },
          insert() {
            return { select: () => Promise.resolve({ data: null, error: { code: '23505' } }) }
          },
        }
      },
    }
    assertMediaLibraryAccess.mockResolvedValue({ ok: true, companyId: COMPANY_ID, supabase })
    const res = response()
    await handler({ method: 'GET', query: { company_id: COMPANY_ID }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(res.body.data.folders).toEqual([{ id: 'marketing', name: 'Marketing', path: '/marketing' }])
    expect(reads).toBe(2)
  })

  it('não recria pastas quando a empresa já possui registros', async () => {
    let inserted = false
    const supabase = {
      from() {
        return {
          select() { return this },
          eq() { return this },
          order() { return Promise.resolve({ data: [{ id: 'existente' }], error: null }) },
          insert() { inserted = true; return { select: () => Promise.resolve({ data: [], error: null }) } },
        }
      },
    }
    assertMediaLibraryAccess.mockResolvedValue({ ok: true, companyId: COMPANY_ID, supabase })
    const res = response()
    await handler({ method: 'GET', query: { company_id: COMPANY_ID }, headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(inserted).toBe(false)
  })

  it('recusa exclusão quando nenhuma linha é afetada', async () => {
    let reads = 0
    const supabase = {
      from(table) {
        return {
          select() { return this },
          eq() { return this },
          single() {
            reads += 1
            if (reads === 1) {
              return Promise.resolve({
                data: { id: 'folder-1', name: 'Campanhas', path: '/campanhas', is_system_folder: false, parent_path: null },
                error: null,
              })
            }
            return Promise.resolve({ data: [], error: null })
          },
          maybeSingle() {
            return Promise.resolve({ data: null, error: null })
          },
          delete() { return this },
          then(resolve, reject) {
            const payload = table === 'company_folders' && reads > 1
              ? { data: [], error: null }
              : { data: [], error: null }
            return Promise.resolve(payload).then(resolve, reject)
          },
        }
      },
    }
    assertMediaLibraryDelete.mockResolvedValue({ ok: true, companyId: COMPANY_ID, supabase })
    const res = response()
    await handler({
      method: 'DELETE',
      query: { company_id: COMPANY_ID },
      body: { folder_id: 'folder-1' },
      headers: { authorization: 'Bearer user-jwt' },
    }, res)
    expect(res.statusCode).toBe(409)
  })

  it('exclui pasta vazia quando a role está autorizada', async () => {
    let deleting = false
    const supabase = {
      from() {
        const chain = {
          select() { return chain },
          eq() { return chain },
          delete() { deleting = true; return chain },
          single() {
            return Promise.resolve({
              data: { id: 'folder-1', name: 'Campanhas', path: '/campanhas', is_system_folder: false, parent_path: null },
              error: null,
            })
          },
          then(resolve, reject) {
            const payload = deleting
              ? { data: [{ id: 'folder-1' }], error: null }
              : { data: [], error: null }
            return Promise.resolve(payload).then(resolve, reject)
          },
        }
        return chain
      },
    }
    assertMediaLibraryDelete.mockResolvedValue({
      ok: true,
      companyId: COMPANY_ID,
      supabase,
    })
    const res = response()
    await handler({
      method: 'DELETE',
      query: { company_id: COMPANY_ID },
      body: { folder_id: 'folder-1' },
      headers: { authorization: 'Bearer user-jwt' },
    }, res)
    expect(res.statusCode).toBe(200)
    expect(res.body.success).toBe(true)
  })
})
