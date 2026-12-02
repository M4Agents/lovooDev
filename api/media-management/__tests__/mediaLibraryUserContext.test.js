import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const assertMediaLibraryAccess = vi.fn()

vi.mock('../lib/mediaAccess.js', () => ({
  assertMediaLibraryAccess: (...args) => assertMediaLibraryAccess(...args),
  assertMediaLibraryDelete: (...args) => assertMediaLibraryAccess(...args),
}))

const hierarchy = (await import('../folders/hierarchy.js')).default
const listFiles = (await import('../files/list.js')).default
const stats = (await import('../stats.js')).default
const removeFolder = (await import('../folders/delete.js')).default

const COMPANY_ID = '11111111-1111-4111-8111-111111111111'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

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

function allowed(result) {
  assertMediaLibraryAccess.mockResolvedValue({
    ok: true,
    companyId: COMPANY_ID,
    userId: 'user-1',
    supabase: query(result),
  })
}

describe('endpoints da biblioteca no contexto do usuário', () => {
  beforeEach(() => {
    assertMediaLibraryAccess.mockReset()
  })

  it('propaga ausência de sessão sem responder lista vazia', async () => {
    assertMediaLibraryAccess.mockResolvedValue({ ok: false, status: 401, error: 'Sessão necessária' })
    const res = response()
    await hierarchy({ method: 'GET', query: { company_id: COMPANY_ID } }, res)
    expect(res.statusCode).toBe(401)
    expect(res.body).not.toHaveProperty('data')
  })

  it('distingue biblioteca vazia de falha de consulta', async () => {
    allowed({ data: [], error: null, count: 0 })
    const empty = response()
    await hierarchy({ method: 'GET', query: { company_id: COMPANY_ID } }, empty)
    expect(empty.statusCode).toBe(200)
    expect(empty.body.data.folders).toEqual([])

    allowed({ data: null, error: { message: 'db' }, count: null })
    const failed = response()
    await hierarchy({ method: 'GET', query: { company_id: COMPANY_ID } }, failed)
    expect(failed.statusCode).toBe(500)
    expect(failed.body.success).toBeUndefined()
  })

  it('retorna 404 quando a pasta pedida não está visível', async () => {
    allowed({ data: null, error: null })
    const res = response()
    await listFiles({
      method: 'GET',
      query: { company_id: COMPANY_ID, folder_id: '22222222-2222-4222-8222-222222222222' },
    }, res)
    expect(res.statusCode).toBe(404)
  })

  it('mantém a proteção de pasta de sistema no delete autorizado', async () => {
    allowed({
      data: { id: 'folder-1', name: 'Chat', path: '/chat', is_system_folder: true },
      error: null,
    })
    const res = response()
    await removeFolder({
      method: 'DELETE',
      query: { company_id: COMPANY_ID },
      body: { folder_id: 'folder-1' },
    }, res)
    expect(res.statusCode).toBe(403)
    expect(res.body.error).toBe('Pasta protegida')
  })

  it('não devolve estatística zerada quando a consulta falha', async () => {
    allowed({ data: null, error: { message: 'db' }, count: null })
    const res = response()
    await stats({ method: 'GET', query: { company_id: COMPANY_ID } }, res)
    expect(res.statusCode).toBe(500)
    expect(res.body.data).toBeUndefined()
  })
})

describe('migration da biblioteca', () => {
  const migration = readFileSync(
    path.join(ROOT, 'supabase/migrations/20261202150000_fix_media_library_rls.sql'),
    'utf8',
  )
  const rollback = readFileSync(
    path.join(ROOT, 'supabase/manual/20261202150000_fix_media_library_rls_rollback.sql'),
    'utf8',
  )
  const validation = readFileSync(
    path.join(ROOT, 'supabase/manual/20261202150000_validate_media_library_rls.sql'),
    'utf8',
  )

  it('separa SELECT, escrita comum e DELETE administrativo', () => {
    expect(migration).toContain('company_folders_insert_library_access')
    expect(migration).toContain('company_folders_update_library_access')
    expect(migration).toContain('company_folders_delete_admin_access')
    expect(migration).toContain('auth_user_is_company_admin(company_id)')
    expect(migration).toContain('auth_user_is_parent_admin(company_id)')
    expect(migration).toContain('is_system_folder IS NOT TRUE')
    expect(migration).toContain('company_folders_reject_system_flag_change')
    expect(migration).not.toContain('NEW.company_id')
    expect(rollback).toContain('DROP TRIGGER IF EXISTS company_folders_reject_system_flag_change')
    expect(rollback).not.toContain('zzz_enforce_media_company_id_immutable')
    expect(rollback).not.toContain('unique_company_path')
    expect(migration).not.toContain('auth.jwt()')
    expect(migration).not.toContain('auth_user_is_company_member')
    expect(migration).not.toContain('DROP POLICY IF EXISTS lead_media_delete_company_isolation')
    expect(migration).not.toContain('DROP POLICY IF EXISTS lead_media_update_company_isolation')
    const deletePolicy = migration.slice(
      migration.indexOf('CREATE POLICY company_folders_delete_admin_access'),
      migration.indexOf('DROP POLICY IF EXISTS lead_media_select_company_isolation'),
    )
    expect(deletePolicy).not.toContain('auth_user_can_insert_company_library')
  })

  it('o rollback restaura as policies anteriores e não fica em migrations', () => {
    expect(rollback).toContain('company_folders_isolation')
    expect(rollback).toContain('lead_media_select_company_isolation')
    expect(rollback).toContain('COMMIT')
    expect(rollback).not.toContain('auth_user_can_insert_company_library')
    expect(path.relative(ROOT, path.join(ROOT, 'supabase/manual/20261202150000_fix_media_library_rls_rollback.sql')))
      .not.toContain(`${path.sep}migrations${path.sep}`)
  })

  it('prepara a validação manual numa transação com rollback', () => {
    expect(validation).toContain(migration.trim())
    expect(validation).toContain("SET LOCAL lock_timeout = '2s'")
    expect(validation).toContain("SET LOCAL statement_timeout = '60s'")
    expect(validation).toContain('SET LOCAL ROLE anon')
    expect(validation).toContain('pastas padrão divergentes')
    expect(validation).toContain('unique_violation')
    expect(validation).toContain('check_violation')
    expect(validation).toContain('concorrencia entre sessoes nao executada')
    expect(validation).toContain("SELECT 'VALIDATION_OK_ROLLBACK' AS marker")
    expect(validation).toContain('ROLLBACK_CONFIRMED')
    expect(validation).toContain('anon viu company_folders')
    expect(validation).toContain('anon viu lead_media_unified')
    expect(validation).toContain("'manager'")
    expect(validation).toContain("'system_admin'")
    expect(validation.split('\n').some((line) => /^\s*COMMIT\b/i.test(line))).toBe(false)
    expect(validation.trim().endsWith("SELECT 'VALIDATION_OK_ROLLBACK' AS marker;")).toBe(false)
    expect(validation.trim().endsWith('END AS rollback_result;')).toBe(true)
  })
})
