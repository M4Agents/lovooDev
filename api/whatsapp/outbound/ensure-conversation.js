import { createClient } from '../../lib/supabaseClient.js'
import { getSupabaseAdmin } from '../../lib/automation/supabaseAdmin.js'
import { validateMetaCaller, META_SEND_ROLES } from '../../lib/meta-whatsapp/validateMetaCaller.js'

const PROVIDERS = new Set(['uazapi', 'meta'])

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const body = req.body ?? {}
  const companyId = body.company_id
  const sourceProvider = body.source_provider
  const sourceConversationId = body.source_conversation_id
  const targetProvider = body.target_provider
  const targetInstanceId = body.target_instance_id

  if (!PROVIDERS.has(sourceProvider) || !PROVIDERS.has(targetProvider)) {
    return res.status(400).json({ error: 'provider inválido' })
  }
  if (sourceProvider === 'uazapi' && targetProvider === 'uazapi') {
    return res.status(400).json({ error: 'use a troca Uazapi existente' })
  }

  let svc
  try {
    svc = getSupabaseAdmin()
  } catch {
    return res.status(503).json({ error: 'Autorização temporariamente indisponível' })
  }

  const auth = await validateMetaCaller(req, svc, companyId, { roles: META_SEND_ROLES })
  if (!auth.ok) {
    return res.status(auth.status).json({ error: auth.error })
  }

  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const authorization = req.headers?.authorization
  if (!supabaseUrl || !anonKey || !authorization) {
    return res.status(503).json({ error: 'Autorização temporariamente indisponível' })
  }

  const caller = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: String(authorization) } },
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const { data, error } = await caller.rpc('ensure_cross_provider_conversation', {
    p_company_id: auth.companyId,
    p_source_provider: sourceProvider,
    p_source_conversation_id: sourceConversationId,
    p_target_provider: targetProvider,
    p_target_instance_id: targetInstanceId,
  })

  if (error || !data?.success) {
    const code = data?.error
    const status = code === 'conflict' ? 409 : code === 'not_found' ? 404 : 403
    return res.status(status).json({ error: code || 'forbidden' })
  }

  return res.status(200).json({
    provider: data.provider,
    conversation_id: data.conversation_id,
    instance_id: data.instance_id,
    lead_id: data.lead_id ?? null,
  })
}
