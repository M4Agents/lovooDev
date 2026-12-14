import { createClient } from './lib/supabaseClient.js'
import {
  authorizeInstanceOperate,
  extractBearer,
  isUuid,
} from './lib/uazapi/instanceOperationAuth.js'
import { describeSyncFreshness, SYNC_FRESHNESS_COLUMNS } from './lib/uazapi/instanceStatusSync/freshness.js'

const SUPABASE_URL = 'https://etzdsywunlpbgxkphuil.supabase.co'

function companyIdFrom(req) {
  const value = req.query?.company_id
  return typeof value === 'string' ? value : ''
}

async function readAuthenticatedUser(token, deps) {
  const anon = deps.env.SUPABASE_ANON_KEY
    || deps.env.VITE_SUPABASE_ANON_KEY
    || deps.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const url = deps.env.SUPABASE_URL || deps.env.VITE_SUPABASE_URL || SUPABASE_URL
  if (!anon || !url) return { ok: false, status: 503, error: 'Não foi possível validar a sessão' }
  try {
    const client = deps.createUserClient(url, anon, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data, error } = await client.auth.getUser()
    if (error || !data?.user?.id) return { ok: false, status: 401, error: 'Sessão inválida ou expirada' }
    return { ok: true, userId: data.user.id }
  } catch {
    return { ok: false, status: 503, error: 'Não foi possível validar a sessão' }
  }
}

function defaultDeps() {
  return {
    env: process.env,
    now: () => Date.now(),
    authorize: authorizeInstanceOperate,
    createUserClient: (url, key, options) => createClient(url, key, options),
    createAdmin() {
      const key = process.env.SUPABASE_SERVICE_ROLE_KEY
      if (!key) throw new Error('missing-service-role')
      return createClient(SUPABASE_URL, key, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    },
    async readState(supabase, companyId) {
      return supabase
        .from('whatsapp_instance_sync_state')
        .select(SYNC_FRESHNESS_COLUMNS)
        .eq('company_id', companyId)
    },
  }
}

export async function handleInstanceSyncFreshness(req, res, deps = defaultDeps()) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  if (req.method === 'OPTIONS') {
    res.status(200).end()
    return
  }
  if (req.method !== 'GET') {
    res.status(405).json({ success: false, error: 'Método não permitido' })
    return
  }

  const bearer = extractBearer(req.headers?.authorization ?? req.headers?.Authorization)
  if (!bearer) {
    res.status(401).json({ success: false, error: 'Autenticação necessária' })
    return
  }

  const identity = await readAuthenticatedUser(bearer, deps)
  if (!identity.ok) {
    res.status(identity.status).json({ success: false, error: identity.error })
    return
  }

  const companyId = companyIdFrom(req)
  if (!isUuid(companyId)) {
    res.status(400).json({ success: false, error: 'Empresa inválida' })
    return
  }

  let supabase
  try {
    supabase = deps.createAdmin()
  } catch {
    res.status(503).json({ success: false, error: 'Não foi possível validar o acesso' })
    return
  }

  const access = await deps.authorize(supabase, identity.userId, companyId)
  if (!access.ok) {
    res.status(access.status).json({ success: false, error: access.error })
    return
  }

  try {
    const result = await deps.readState(supabase, companyId)
    if (!result || result.error || !Array.isArray(result.data)) {
      res.status(503).json({ success: false, error: 'Não foi possível consultar o status' })
      return
    }
    const now = deps.now()
    const instances = result.data
      .filter((row) => row && row.company_id === companyId)
      .map((row) => describeSyncFreshness(row, now))
      .filter((row) => typeof row.instanceId === 'string')
    res.status(200).json({ success: true, instances })
  } catch {
    res.status(503).json({ success: false, error: 'Não foi possível consultar o status' })
  }
}

export default function handler(req, res) {
  return handleInstanceSyncFreshness(req, res)
}
