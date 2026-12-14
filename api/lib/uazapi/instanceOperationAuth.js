// Autorização da sincronização manual de status.
// Espelha auth_whatsapp_operation_allowed(company, 'instance_operate'):
// um único vínculo ativo, papéis admin, manager, seller, super_admin e
// system_admin. Partner não entra pelo papel; só pela cadeia já existente
// de empresa pai, atribuição ativa e a mesma parent. Trilha da pai:
// um único super_admin ou system_admin. Duplicidade nega. Erro de leitura
// não libera.

import { timingSafeEqual } from 'node:crypto'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const INSTANCE_OPERATE_ROLES = [
  'admin',
  'manager',
  'seller',
  'partner',
  'super_admin',
  'system_admin',
]

const PARENT_ROLES = ['super_admin', 'system_admin']

const DENIED = {
  ok: false,
  status: 403,
  error: 'Permissão insuficiente para esta operação',
}

const UNAVAILABLE = {
  ok: false,
  status: 503,
  error: 'Não foi possível validar o acesso',
}

export function extractBearer(header) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null
  const token = header.slice('Bearer '.length).trim()
  return token.length > 0 ? token : null
}

export function bearerMatchesSecret(bearer, secret) {
  if (typeof bearer !== 'string' || typeof secret !== 'string' || secret.length === 0) return false
  const left = Buffer.from(bearer)
  const right = Buffer.from(secret)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

export function isUuid(value) {
  return typeof value === 'string' && UUID.test(value)
}

export function decideInstanceOperate({ directRoles, partnerForCompany, parentRoles }) {
  if (!Array.isArray(directRoles) || directRoles.length > 1) return { ...DENIED }
  if (directRoles.length === 1) {
    const role = directRoles[0]
    if (INSTANCE_OPERATE_ROLES.includes(role) && role !== 'partner') {
      return { ok: true, role, accessPath: 'direct' }
    }
  }
  if (partnerForCompany === true) {
    return { ok: true, role: 'partner', accessPath: 'partner' }
  }
  if (
    Array.isArray(parentRoles)
    && parentRoles.length === 1
    && PARENT_ROLES.includes(parentRoles[0])
  ) {
    return { ok: true, role: parentRoles[0], accessPath: 'parent' }
  }
  return { ...DENIED }
}

async function readRows(build) {
  try {
    const result = await build()
    if (!result || result.error || !Array.isArray(result.data)) return { ok: false }
    return { ok: true, rows: result.data }
  } catch {
    return { ok: false }
  }
}

async function partnerForCompany(svc, userId, companyId) {
  const memberships = await readRows(() => svc
    .from('company_users')
    .select('company_id')
    .eq('user_id', userId)
    .eq('role', 'partner')
    .eq('is_active', true))
  if (!memberships.ok) return { ok: false }

  const memberCompanyIds = memberships.rows
    .map((row) => row.company_id)
    .filter((id) => typeof id === 'string')
  if (memberCompanyIds.length === 0) return { ok: true, allowed: false }

  const parents = await readRows(() => svc
    .from('companies')
    .select('id, company_type')
    .in('id', memberCompanyIds))
  if (!parents.ok) return { ok: false }

  const target = await readRows(() => svc
    .from('companies')
    .select('id, parent_company_id')
    .eq('id', companyId))
  if (!target.ok) return { ok: false }

  const parentCompanyId = target.rows[0]?.parent_company_id
  const partnerParentIds = parents.rows
    .filter((row) => row.company_type === 'parent')
    .map((row) => row.id)
  if (!parentCompanyId || !partnerParentIds.includes(parentCompanyId)) {
    return { ok: true, allowed: false }
  }

  const assignment = await readRows(() => svc
    .from('partner_company_assignments')
    .select('id')
    .eq('partner_user_id', userId)
    .eq('company_id', companyId)
    .eq('is_active', true))
  if (!assignment.ok) return { ok: false }
  return { ok: true, allowed: assignment.rows.length > 0 }
}

export async function authorizeInstanceOperate(svc, userId, companyId) {
  if (!userId || !isUuid(companyId)) {
    return { ok: false, status: 400, error: 'Empresa inválida' }
  }

  const direct = await readRows(() => svc
    .from('company_users')
    .select('role')
    .eq('user_id', userId)
    .eq('company_id', companyId)
    .eq('is_active', true))
  if (!direct.ok) return { ...UNAVAILABLE }

  const directRoles = direct.rows
    .map((row) => row.role)
    .filter((role) => typeof role === 'string')
  if (directRoles.length > 1) return { ...DENIED }
  if (directRoles.length === 1 && directRoles[0] !== 'partner' && INSTANCE_OPERATE_ROLES.includes(directRoles[0])) {
    return { ok: true, role: directRoles[0], accessPath: 'direct' }
  }

  const partner = await partnerForCompany(svc, userId, companyId)
  if (!partner.ok) return { ...UNAVAILABLE }
  if (partner.allowed) return { ok: true, role: 'partner', accessPath: 'partner' }

  const company = await readRows(() => svc
    .from('companies')
    .select('parent_company_id')
    .eq('id', companyId))
  if (!company.ok) return { ...UNAVAILABLE }

  const parentCompanyId = company.rows[0]?.parent_company_id
  if (!parentCompanyId) return { ...DENIED }

  const parent = await readRows(() => svc
    .from('company_users')
    .select('role')
    .eq('user_id', userId)
    .eq('company_id', parentCompanyId)
    .eq('is_active', true)
    .in('role', PARENT_ROLES))
  if (!parent.ok) return { ...UNAVAILABLE }

  const parentRoles = parent.rows
    .map((row) => row.role)
    .filter((role) => typeof role === 'string')
  return decideInstanceOperate({ directRoles: [], partnerForCompany: false, parentRoles })
}
