import { createClient } from '../../lib/supabaseClient.js'
import { publicSupabaseKey, supabaseUrl } from '../../lib/supabaseEnv.js'

const COMPANY_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function first(value) {
  return Array.isArray(value) ? value[0] : value
}

function bearer(req) {
  const raw = req.headers?.authorization ?? req.headers?.Authorization
  const header = Array.isArray(raw) ? raw[0] : raw
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null
  const token = header.slice(7).trim()
  return token || null
}

export function companyIdFrom(value) {
  const id = typeof first(value) === 'string' ? first(value).trim() : ''
  return COMPANY_ID_RE.test(id) ? id : null
}

async function openUserSession(req, companyId) {
  const id = companyIdFrom(companyId)
  if (!id) {
    return { ok: false, status: 400, error: 'company_id inválido' }
  }

  const token = bearer(req)
  if (!token) {
    return { ok: false, status: 401, error: 'Sessão necessária' }
  }

  let url
  let key
  try {
    url = supabaseUrl()
    key = publicSupabaseKey()
  } catch {
    return { ok: false, status: 500, error: 'Configuração do servidor incompleta' }
  }

  const supabase = createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const { data: userData, error: authError } = await supabase.auth.getUser()
  if (authError || !userData?.user) {
    return { ok: false, status: 401, error: 'Sessão inválida ou expirada' }
  }

  return { ok: true, supabase, userId: userData.user.id, companyId: id }
}

export async function assertMediaLibraryAccess(req, companyId) {
  const session = await openUserSession(req, companyId)
  if (!session.ok) return session

  const { data: allowed, error: accessError } = await session.supabase.rpc(
    'auth_user_can_insert_company_library',
    { p_company_id: session.companyId },
  )
  if (accessError) {
    return { ok: false, status: 500, error: 'Falha ao validar o acesso' }
  }
  if (allowed !== true) {
    return { ok: false, status: 403, error: 'Sem acesso a esta empresa' }
  }

  return session
}

export async function assertMediaLibraryDelete(req, companyId) {
  const session = await openUserSession(req, companyId)
  if (!session.ok) return session

  const [companyAdmin, parentAdmin] = await Promise.all([
    session.supabase.rpc('auth_user_is_company_admin', { p_company_id: session.companyId }),
    session.supabase.rpc('auth_user_is_parent_admin', { p_company_id: session.companyId }),
  ])
  if (companyAdmin.error || parentAdmin.error) {
    return { ok: false, status: 500, error: 'Falha ao validar a permissão de exclusão' }
  }
  if (companyAdmin.data === true || parentAdmin.data === true) {
    return session
  }

  return { ok: false, status: 403, error: 'Sem permissão para excluir pasta' }
}
