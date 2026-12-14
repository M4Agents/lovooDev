// Sincronização manual do status das instâncias Uazapi.
// Usuário autenticado sincroniza só a empresa autorizada.
// Cron com segredo é reconhecido e não varre instâncias nesta etapa.
// Chamada sem identidade não abre a service role.

import { createClient } from './lib/supabaseClient.js'
import {
  authorizeInstanceOperate,
  bearerMatchesSecret,
  extractBearer,
  isUuid,
} from './lib/uazapi/instanceOperationAuth.js'
import { checkAndSyncRestriction } from './lib/uazapi/syncInstanceRestriction.js'

const SUPABASE_URL = 'https://etzdsywunlpbgxkphuil.supabase.co'
const SENSITIVE_KEY = /token|authorization|secret|apikey|api_key|credential|password/i

export function isSyncEligible(instance, companyId) {
  return Boolean(instance)
    && instance.company_id === companyId
    && instance.status === 'connected'
    && instance.provider_type === 'uazapi'
    && instance.deleted_at == null
    && typeof instance.provider_token === 'string'
    && instance.provider_token.length > 0
}

function publicResult(row) {
  const safe = {}
  for (const [key, value] of Object.entries(row)) {
    if (SENSITIVE_KEY.test(key)) continue
    safe[key] = value
  }
  return safe
}

function companyIdFrom(req) {
  const value = req.query?.company_id
  return typeof value === 'string' ? value : ''
}

async function readAuthenticatedUser(token, deps) {
  const anon = deps.env.SUPABASE_ANON_KEY
    || deps.env.VITE_SUPABASE_ANON_KEY
    || deps.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const url = deps.env.SUPABASE_URL || deps.env.VITE_SUPABASE_URL || SUPABASE_URL
  if (!anon || !url) {
    return { ok: false, status: 503, error: 'Não foi possível validar a sessão' }
  }

  try {
    const client = deps.createUserClient(url, anon, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data, error } = await client.auth.getUser()
    if (error || !data?.user?.id) {
      return { ok: false, status: 401, error: 'Sessão inválida ou expirada' }
    }
    return { ok: true, userId: data.user.id }
  } catch {
    return { ok: false, status: 503, error: 'Não foi possível validar a sessão' }
  }
}

function defaultDeps() {
  return {
    env: process.env,
    createUserClient: (url, key, options) => createClient(url, key, options),
    createAdmin() {
      const key = process.env.SUPABASE_SERVICE_ROLE_KEY
      if (!key) throw new Error('missing-service-role')
      return createClient(SUPABASE_URL, key, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    },
    fetchImpl: (...args) => fetch(...args),
  }
}

export async function handleSyncWhatsappStatus(req, res, deps = defaultDeps()) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') {
    res.status(200).end()
    return
  }

  const bearer = extractBearer(req.headers?.authorization ?? req.headers?.Authorization)
  if (!bearer) {
    res.status(401).json({ success: false, error: 'Autenticação necessária' })
    return
  }

  if (bearerMatchesSecret(bearer, deps.env.CRON_SECRET)) {
    res.status(200).json({ success: true, mode: 'cron', scan: 'disabled' })
    return
  }

  const identity = await readAuthenticatedUser(bearer, deps)
  if (!identity.ok) {
    res.status(identity.status).json({ success: false, error: identity.error })
    return
  }

  const companyId = companyIdFrom(req)
  if (!companyId) {
    res.status(400).json({ success: false, error: 'company_id é obrigatório' })
    return
  }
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

  const access = await authorizeInstanceOperate(supabase, identity.userId, companyId)
  if (!access.ok) {
    res.status(access.status).json({ success: false, error: access.error })
    return
  }

  try {
    const { data: instances, error: fetchError } = await supabase
      .from('whatsapp_life_instances')
      .select('id, company_id, instance_name, provider_instance_id, provider_token, status, provider_type, deleted_at')
      .eq('company_id', companyId)
      .eq('status', 'connected')
      .eq('provider_type', 'uazapi')
      .is('deleted_at', null)

    if (fetchError) {
      console.error('[sync-whatsapp-status] falha ao ler instâncias')
      res.status(500).json({ success: false, error: 'Erro ao buscar instâncias' })
      return
    }

    const eligible = (instances || []).filter((instance) => isSyncEligible(instance, companyId))
    if (eligible.length === 0) {
      res.status(200).json({
        success: true,
        message: 'Nenhuma instância conectada para sincronizar',
        updated_count: 0,
      })
      return
    }

    let updatedCount = 0
    const results = []

    for (const instance of eligible) {
      try {
        const uazapiResponse = await deps.fetchImpl(
          'https://lovoo.uazapi.com/instance/status',
          {
            method: 'GET',
            headers: {
              token: instance.provider_token,
              'Content-Type': 'application/json',
            },
          },
        )

        if (!uazapiResponse.ok) {
          results.push({
            instance_name: instance.instance_name,
            success: false,
            error: `HTTP ${uazapiResponse.status}`,
          })
          continue
        }

        const uazapiData = await uazapiResponse.json()
        const isConnected = uazapiData?.status?.connected

        if (isConnected === false) {
          const { error: updateError } = await supabase
            .from('whatsapp_life_instances')
            .update({
              status: 'disconnected',
              updated_at: new Date().toISOString(),
            })
            .eq('id', instance.id)
            .eq('company_id', companyId)
            .eq('provider_type', 'uazapi')
            .eq('status', 'connected')
            .is('deleted_at', null)

          if (updateError) {
            results.push({
              instance_name: instance.instance_name,
              success: false,
              error: 'Falha ao atualizar status',
            })
          } else {
            updatedCount += 1
            results.push({
              instance_name: instance.instance_name,
              success: true,
              old_status: 'connected',
              new_status: 'disconnected',
            })
          }
        } else {
          results.push({
            instance_name: instance.instance_name,
            success: true,
            status: 'still_connected',
          })
        }

        await checkAndSyncRestriction(instance, supabase, results, deps.fetchImpl)
      } catch {
        results.push({
          instance_name: instance.instance_name,
          success: false,
          error: 'Falha temporária',
        })
      }
    }

    res.status(200).json({
      success: true,
      message: 'Sincronização concluída',
      total_instances: eligible.length,
      updated_count: updatedCount,
      results: results.map(publicResult),
    })
  } catch {
    console.error('[sync-whatsapp-status] falha na sincronização')
    res.status(500).json({ success: false, error: 'Erro na sincronização' })
  }
}

export default function handler(req, res) {
  return handleSyncWhatsappStatus(req, res)
}
