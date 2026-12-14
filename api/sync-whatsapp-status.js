// Sincronização de status das instâncias Uazapi.
// Sem a flag UAZAPI_STATUS_SYNC_ENABLED o cron não varre e a tela usa
// o fluxo autenticado do S1.1. Com a flag, cron e tela compartilham a reserva.

import { createClient } from './lib/supabaseClient.js'
import {
  authorizeInstanceOperate,
  bearerMatchesSecret,
  extractBearer,
  isUuid,
} from './lib/uazapi/instanceOperationAuth.js'
import { checkAndSyncRestriction } from './lib/uazapi/syncInstanceRestriction.js'
import { syncConnectedInstances } from './lib/uazapi/legacyInstanceStatusSync.js'
import { isSyncEligible } from './lib/uazapi/instanceStatusSync/eligibility.js'
import { manualEngineEnabled, syncEngineDecision } from './lib/uazapi/instanceStatusSync/gates.js'
import { runCentralSync } from './lib/uazapi/instanceStatusSync/engine.js'

const SUPABASE_URL = 'https://etzdsywunlpbgxkphuil.supabase.co'
const SENSITIVE_KEY = /token|authorization|secret|apikey|api_key|credential|password/i

export { isSyncEligible }

function publicResult(row) {
  const safe = {}
  for (const [key, value] of Object.entries(row || {})) {
    if (SENSITIVE_KEY.test(key)) continue
    if (value === undefined) continue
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
    now: () => Date.now(),
    random: Math.random,
  }
}

function rpcPorts(supabase, deps) {
  const call = deps.rpc || ((fn, args) => supabase.rpc(fn, args))
  return {
    reserve: (args) => call('reserve_whatsapp_instance_sync', args),
    apply: (args) => call('apply_whatsapp_instance_sync_result', args),
    stats: () => call('whatsapp_instance_sync_queue_stats'),
  }
}

function logRun(mode, metrics) {
  console.info(JSON.stringify({
    level: 'info',
    event: 'uazapi_status_sync',
    mode,
    eligible: metrics.eligible,
    reserved: metrics.reserved,
    checked: metrics.checked,
    status_changes: metrics.status_changes,
    failures: metrics.failures,
    timeouts: metrics.timeouts,
    discarded: metrics.discarded,
    expired: metrics.expired,
    pending: metrics.pending,
    lag_seconds: metrics.lag_seconds,
    duration_ms: metrics.duration_ms,
  }))
}

async function runEngine({ deps, supabase, mode, companyId }) {
  const ports = rpcPorts(supabase, deps)
  return runCentralSync({
    mode,
    companyId,
    fetchImpl: deps.fetchImpl,
    reserve: ports.reserve,
    apply: ports.apply,
    stats: ports.stats,
    now: deps.now,
    random: deps.random,
    onChecked: mode === 'manual'
      ? (instance) => checkAndSyncRestriction(instance, supabase, [], deps.fetchImpl)
      : null,
  })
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
    const decision = syncEngineDecision(deps.env)
    if (!decision.run) {
      const body = { success: true, mode: 'cron', scan: 'disabled' }
      if (decision.reason !== 'disabled') body.reason = decision.reason
      res.status(200).json(body)
      return
    }

    let supabase
    try {
      supabase = deps.createAdmin()
    } catch {
      res.status(503).json({ success: false, error: 'Não foi possível validar o acesso' })
      return
    }

    try {
      const outcome = await runEngine({ deps, supabase, mode: 'cron' })
      logRun('cron', outcome.metrics)
      if (outcome.unavailable) {
        res.status(200).json({ success: false, mode: 'cron', scan: 'unavailable' })
        return
      }
      res.status(200).json({
        success: true,
        mode: 'cron',
        scan: 'completed',
        metrics: publicResult(outcome.metrics),
      })
    } catch {
      console.error('[sync-whatsapp-status] falha no motor')
      res.status(200).json({ success: false, mode: 'cron', scan: 'unavailable' })
    }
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

  if (!manualEngineEnabled(deps.env)) {
    try {
      const legacy = await syncConnectedInstances({ supabase, fetchImpl: deps.fetchImpl, companyId })
      res.status(legacy.status).json(legacy.body)
    } catch {
      console.error('[sync-whatsapp-status] falha na sincronização')
      res.status(500).json({ success: false, error: 'Erro na sincronização' })
    }
    return
  }

  try {
    const outcome = await runEngine({ deps, supabase, mode: 'manual', companyId })
    logRun('manual', outcome.metrics)
    if (outcome.unavailable) {
      res.status(503).json({ success: false, error: 'Não foi possível sincronizar' })
      return
    }
    res.status(200).json({
      success: true,
      message: 'Sincronização concluída',
      total_instances: outcome.metrics.reserved,
      updated_count: outcome.updatedCount,
      results: outcome.results.map(publicResult),
    })
  } catch {
    console.error('[sync-whatsapp-status] falha na sincronização')
    res.status(500).json({ success: false, error: 'Erro na sincronização' })
  }
}

export default function handler(req, res) {
  return handleSyncWhatsappStatus(req, res)
}
