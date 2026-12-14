import { describe, expect, it } from 'vitest'
import { authorizeInstanceOperate, decideInstanceOperate } from '../instanceOperationAuth.js'

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const PARENT = '33333333-3333-4333-8333-333333333333'

function db(tables) {
  return {
    from(table) {
      const filters = []
      const api = {
        select() { return api },
        eq(column, value) { filters.push({ op: 'eq', column, value }); return api },
        in(column, value) { filters.push({ op: 'in', column, value }); return api },
        is() { return api },
        then(resolve) {
          const rows = (tables[table] || []).filter((row) => filters.every((filter) => {
            if (filter.op === 'eq') return row[filter.column] === filter.value
            return filter.value.includes(row[filter.column])
          }))
          resolve({ data: rows, error: null })
        },
      }
      return api
    },
  }
}

function member(companyId, role, active = true, userId = USER) {
  return { user_id: userId, company_id: companyId, role, is_active: active }
}

function companies() {
  return [
    { id: COMPANY, parent_company_id: PARENT, company_type: 'client' },
    { id: OTHER, parent_company_id: PARENT, company_type: 'client' },
    { id: PARENT, parent_company_id: null, company_type: 'parent' },
  ]
}

describe('autorização da sincronização de instâncias', () => {
  it('nega papel duplicado e não trata partner como admin direto', () => {
    expect(decideInstanceOperate({
      directRoles: ['admin', 'seller'],
      partnerForCompany: true,
      parentRoles: ['super_admin'],
    }).ok).toBe(false)
    expect(decideInstanceOperate({
      directRoles: ['partner'],
      partnerForCompany: false,
      parentRoles: [],
    }).ok).toBe(false)
  })

  it.each(['admin', 'manager', 'seller', 'super_admin', 'system_admin'])(
    'autoriza %s ativo na própria empresa',
    async (role) => {
      const result = await authorizeInstanceOperate(db({
        company_users: [member(COMPANY, role)],
        companies: companies(),
        partner_company_assignments: [],
      }), USER, COMPANY)
      expect(result).toMatchObject({ ok: true, role, accessPath: 'direct' })
    },
  )

  it('nega usuário sem vínculo, vínculo inativo e papel fora da operação', async () => {
    const tables = {
      companies: companies(),
      partner_company_assignments: [],
    }
    const absent = await authorizeInstanceOperate(db({
      ...tables,
      company_users: [],
    }), USER, COMPANY)
    const inactive = await authorizeInstanceOperate(db({
      ...tables,
      company_users: [member(COMPANY, 'admin', false)],
    }), USER, COMPANY)
    const viewer = await authorizeInstanceOperate(db({
      ...tables,
      company_users: [member(COMPANY, 'viewer')],
    }), USER, COMPANY)
    expect(absent.status).toBe(403)
    expect(inactive.status).toBe(403)
    expect(viewer.status).toBe(403)
  })

  it('separa empresas e mantém o mesmo usuário nas duas em que é membro', async () => {
    const tables = {
      company_users: [member(COMPANY, 'admin'), member(OTHER, 'seller')],
      companies: companies(),
      partner_company_assignments: [],
    }
    const own = await authorizeInstanceOperate(db(tables), USER, COMPANY)
    const second = await authorizeInstanceOperate(db(tables), USER, OTHER)
    const foreign = await authorizeInstanceOperate(db({
      company_users: [member(COMPANY, 'admin')],
      companies: companies(),
      partner_company_assignments: [],
    }), USER, OTHER)
    expect(own.ok).toBe(true)
    expect(second).toMatchObject({ ok: true, role: 'seller' })
    expect(foreign.status).toBe(403)
  })

  it('autoriza super_admin e system_admin da empresa pai', async () => {
    for (const role of ['super_admin', 'system_admin']) {
      const result = await authorizeInstanceOperate(db({
        company_users: [member(PARENT, role)],
        companies: companies(),
        partner_company_assignments: [],
      }), USER, COMPANY)
      expect(result).toMatchObject({ ok: true, role, accessPath: 'parent' })
    }
  })

  it('partner só passa com vínculo na pai, atribuição ativa e a mesma parent', async () => {
    const allowed = await authorizeInstanceOperate(db({
      company_users: [member(PARENT, 'partner')],
      companies: companies(),
      partner_company_assignments: [{
        partner_user_id: USER,
        company_id: COMPANY,
        is_active: true,
      }],
    }), USER, COMPANY)
    const withoutAssignment = await authorizeInstanceOperate(db({
      company_users: [member(PARENT, 'partner')],
      companies: companies(),
      partner_company_assignments: [],
    }), USER, COMPANY)
    const directOnChild = await authorizeInstanceOperate(db({
      company_users: [member(COMPANY, 'partner')],
      companies: companies(),
      partner_company_assignments: [{
        partner_user_id: USER,
        company_id: COMPANY,
        is_active: true,
      }],
    }), USER, COMPANY)
    expect(allowed).toMatchObject({ ok: true, role: 'partner', accessPath: 'partner' })
    expect(withoutAssignment.status).toBe(403)
    expect(directOnChild.status).toBe(403)
  })

  it('falha de leitura não autoriza', async () => {
    const broken = {
      from() {
        const api = {
          select() { return api },
          eq() { return api },
          in() { return api },
          is() { return api },
          then(resolve) { resolve({ data: null, error: { message: 'falha' } }) },
        }
        return api
      },
    }
    const result = await authorizeInstanceOperate(broken, USER, COMPANY)
    expect(result.status).toBe(503)
  })
})
