// =====================================================
// API: POST /api/automation/process-instagram-triggers
//
// Cron job: processa schedules do Instagram DM (entity_type = 'instagram_dm_received').
// Chamado pelo Vercel Cron a cada minuto.
//
// Fluxo por schedule:
//   1. Lock atômico: pending → processing (UPDATE condicional)
//   2. Validação: company_id, entity_id, trigger_data, conversation_id
//   3. Lease de conversa: claim_automation_conversation_lock_v1
//      - Se ocupada → adia schedule (sem retry count)
//   4. dispatchMessageReceivedTrigger → cria executions por flow
//   5. Marca schedule como processed (ou failed em erro sistêmico)
//   6. Libera lease em finally
//
// Idempotência:
//   - Schedules: índice idx_ig_dm_dedup (entity_type + entity_id + company_id)
//   - Executions: índice idx_ae_ig_execution_dedup (23505 = já criada)
//
// Retry com limite:
//   - attempt_count em trigger_data.attempt_count
//   - MAX_ATTEMPTS = 3 (erros sistêmicos)
//   - Erros permanentes → failed imediato
//   - Conversa ocupada → adia sem incrementar attempt_count
//
// Stuck recovery:
//   - Schedules processing > STUCK_THRESHOLD_MS → pending
//   - Executions Instagram running >= EXEC_STUCK_THRESHOLD_MS → failed
//     Lock nulo, ou locked_at estritamente anterior a STUCK_THRESHOLD_MS
//   - No máximo 10 candidatas por condição, 20 updates e 3s de orçamento
//   - Runtime ausente não entra nesta recuperação
//
// Separação de responsabilidades:
//   - Este arquivo: lock, lease, retry, stuck
//   - dispatchMessageReceivedTrigger: avaliação de flows + executions
//   - instagramSender / executor: envio e persistência
// =====================================================

// @ts-expect-error -- módulo JS sem tipos declarados
import { getSupabaseAdmin } from '../lib/automation/supabaseAdmin.js'
// @ts-expect-error -- módulo JS sem tipos declarados
import { dispatchMessageReceivedTrigger } from '../lib/automation/dispatchMessageReceivedTrigger.js'
// @ts-expect-error -- módulo JS sem tipos declarados
import { executionRuntime } from '../lib/automation/delaySchedule.js'
import { performance } from 'node:perf_hooks'

// ── Constantes ────────────────────────────────────────────────────────────────

const BATCH_LIMIT           = 3    // homologação: reduzido para medir tempo real por schedule (máx 18s × 3 = 54s < 60s)
const MAX_ATTEMPTS          = 3    // tentativas sistêmicas antes de marcar failed
const STUCK_THRESHOLD_MS    = 10 * 60 * 1000  // 10 min — schedule processing preso
const EXEC_STUCK_THRESHOLD_MS = 20 * 60 * 1000 // 20 min — execution running abandonada
const EXEC_STUCK_RECOVERY_BATCH = 10            // teto por condição de lock
const EXEC_STUCK_RECOVERY_MAX_UPDATES = 20      // 10 sem lock + 10 com lock expirado
const EXEC_STUCK_RECOVERY_BUDGET_MS = 3_000     // teto para iniciar leitura ou update
const EXEC_STUCK_RECOVERY_PHASE_RESERVE_MS = 1_500 // reserva da segunda condição
const LEASE_DURATION_SEC    = 180  // 3 min por conversa
const POSTPONE_DELAY_SEC    = 35   // adiamento por conversa ocupada

// Backoff por attempt (segundos) — não usados para "conversa ocupada"
const BACKOFF_SECONDS: Record<number, number> = { 1: 60, 2: 120, 3: 240 }

// Erros da Meta que são permanentes (não devem ser retentados)
const PERMANENT_META_ERROR_CODES = new Set([10, 100, 131047, 190, 200, 2018001, 2018009])

// ── Handler principal ─────────────────────────────────────────────────────────

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const authHeader = req.headers.authorization as string | undefined
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  const supabase = getSupabaseAdmin()
  const now = new Date().toISOString()

  console.log('[ig-triggers] iniciando processamento')

  // 0. Stuck recovery — schedules e executions presas
  await releaseStuckSchedules(supabase, now)
  await markAbandonedExecutionsFailed(supabase, now)

  // 1. Buscar schedules pendentes
  const { data: candidates, error: fetchErr } = await supabase
    .from('automation_schedules')
    .select('id, company_id, entity_id, entity_type, trigger_data, scheduled_for, created_at')
    .eq('status', 'pending')
    .eq('entity_type', 'instagram_dm_received')
    .lte('scheduled_for', now)
    .order('scheduled_for', { ascending: true })
    .order('created_at',    { ascending: true })
    .limit(BATCH_LIMIT)

  if (fetchErr) {
    console.error('[ig-triggers] erro ao buscar schedules:', fetchErr.message)
    return res.status(200).json({ ok: true, error: fetchErr.message })
  }

  if (!candidates || candidates.length === 0) {
    console.log('[ig-triggers] nenhum schedule pendente')
    return res.status(200).json({ ok: true, processed: 0 })
  }

  console.log(`[ig-triggers] ${candidates.length} schedule(s) encontrado(s)`)

  const results = { processed: 0, failed: 0, postponed: 0, skipped: 0 }

  for (const candidate of candidates) {
    await processSchedule(supabase, candidate, results)
  }

  console.log('[ig-triggers] concluído:', results)
  return res.status(200).json({ ok: true, ...results })
}

// ── Processamento de um schedule ─────────────────────────────────────────────

async function processSchedule(supabase: any, candidate: any, results: any) {
  const scheduleId = candidate.id
  const companyId  = candidate.company_id
  const igMsgId    = candidate.entity_id  // ig_message_id
  const td         = candidate.trigger_data ?? {}

  // 2. Lock atômico: pending → processing
  const { data: locked, error: lockErr } = await supabase
    .from('automation_schedules')
    .update({ status: 'processing', executed_at: new Date().toISOString() })
    .eq('id', scheduleId)
    .eq('company_id', companyId)
    .eq('status', 'pending')
    .select('id')
    .single()

  if (lockErr || !locked) {
    console.log(`[ig-triggers] schedule ${scheduleId} capturado por outro worker — skip`)
    results.skipped++
    return
  }

  // 3. Validação de campos obrigatórios
  const conversationId = td.conversation_id ?? null
  const connectionId   = td.connection_id   ?? null
  const channel        = td.channel         ?? null

  if (!companyId || !igMsgId || channel !== 'instagram' || !conversationId || !connectionId) {
    const reason = !companyId ? 'missing_company_id'
      : !igMsgId              ? 'missing_ig_message_id'
      : channel !== 'instagram' ? `unexpected_channel:${channel}`
      : !conversationId       ? 'missing_conversation_id'
      : 'missing_connection_id'

    console.error(`[ig-triggers] schedule ${scheduleId} inválido: ${reason}`)
    await markSchedule(supabase, scheduleId, 'failed',
      `validation_failed:${reason}`, td)
    results.failed++
    return
  }

  // Consistência: entity_id deve corresponder ao ig_message_id no trigger_data
  const tdIgMsgId = td.ig_message_id ?? null
  if (tdIgMsgId && tdIgMsgId !== igMsgId) {
    console.error(`[ig-triggers] schedule ${scheduleId}: entity_id=${igMsgId} diverge de trigger_data.ig_message_id=${tdIgMsgId}`)
    await markSchedule(supabase, scheduleId, 'failed',
      `ig_message_id_mismatch:entity_id=${igMsgId},td=${tdIgMsgId}`, td)
    results.failed++
    return
  }

  // 4. Tentar adquirir lease da conversa
  const { data: leaseResult, error: leaseErr } = await supabase.rpc(
    'claim_automation_conversation_lock_v1',
    {
      p_company_id:       companyId,
      p_channel:          'instagram',
      p_conversation_id:  conversationId,
      p_schedule_id:      scheduleId,
      p_duration_seconds: LEASE_DURATION_SEC,
    }
  )

  if (leaseErr) {
    console.error(`[ig-triggers] schedule ${scheduleId}: erro na RPC de lease:`, leaseErr.message)
    // Erro na RPC de lease = erro sistêmico → retry com backoff
    await handleRetry(supabase, scheduleId, td, 'lease_rpc_error:' + leaseErr.message)
    results.failed++
    return
  }

  if (!leaseResult?.acquired) {
    // Conversa ocupada por outro schedule — adiar, NÃO é falha
    console.log(`[ig-triggers] schedule ${scheduleId}: conversa ${conversationId} ocupada — adiando`)
    await postponeSchedule(supabase, scheduleId)
    results.postponed++
    return
  }

  const lockId    = leaseResult.lock_id
  let   scheduled = 'processed'
  let   errorMsg: string | null = null

  // 5. Processar dentro do contexto da lease (finally garante liberação)
  //
  // IMPORTANTE — scoping de attempt_count e updatedTriggerData:
  //   Declarados FORA do try para serem acessíveis no catch.
  //   Sem isso, o catch leria `td` (original) e o returnToPendingWithBackoff
  //   sobrescreveria o banco com attempt_count original → MAX_ATTEMPTS nunca
  //   seria atingido → retries potencialmente infinitos.
  const currentAttemptCount = (td.attempt_count ?? 0) + 1
  const updatedTriggerData  = { ...td, attempt_count: currentAttemptCount }

  try {
    // Persistir attempt_count incrementado ANTES de iniciar processamento
    await supabase
      .from('automation_schedules')
      .update({ trigger_data: updatedTriggerData })
      .eq('id', scheduleId)

    // Chamada ao dispatcher — avalia flows e cria executions
    const dispatchResult = await dispatchMessageReceivedTrigger({
      companyId,
      leadId:             td.lead_id          ?? null,
      conversationId,
      instanceId:         connectionId,  // connectionId mapeado como instanceId
      messageId:          td.message_id  ?? null,
      igMessageId:        igMsgId,
      channel:            'instagram',
      text:               td.text        ?? null,
      direction:          'inbound',
      from_agent:         false,
      sender_type:        'lead',
      origin:             'instagram',
      is_from_me:         false,
      entry_point_source: null,
      connectionId,
    })

    // Registrar resultado aggregado no trigger_data para auditoria
    const processingResult = {
      matched_flows:      dispatchResult?.matchedFlows      ?? 0,
      created_executions: dispatchResult?.createdExecutions ?? 0,
      existing_executions:dispatchResult?.existingExecutions ?? 0,
      skipped_flows:      dispatchResult?.skippedFlows      ?? 0,
      failed_flows:       dispatchResult?.failedFlows       ?? 0,
      processed_at:       new Date().toISOString(),
    }

    const finalTd = { ...updatedTriggerData, processing_result: processingResult }
    await supabase
      .from('automation_schedules')
      .update({ trigger_data: finalTd })
      .eq('id', scheduleId)

    console.log(`[ig-triggers] schedule ${scheduleId}: processado com sucesso`, processingResult)
    results.processed++

  } catch (err: any) {
    errorMsg = sanitizeError(err?.message ?? 'unknown_error')
    console.error(`[ig-triggers] schedule ${scheduleId}: erro no processamento:`, errorMsg)

    if (isPermanentError(err)) {
      scheduled = 'failed'
      results.failed++
    } else {
      // currentAttemptCount já reflete o incremento (declarado acima, fora do try)
      if (currentAttemptCount >= MAX_ATTEMPTS) {
        console.error(`[ig-triggers] schedule ${scheduleId}: max attempts atingido (${MAX_ATTEMPTS})`)
        scheduled = 'failed'
        results.failed++
      } else {
        // Erro temporário com retries disponíveis → devolver para pending com backoff
        // updatedTriggerData contém attempt_count incrementado — preservado no banco
        const backoff = BACKOFF_SECONDS[currentAttemptCount] ?? 240
        await returnToPendingWithBackoff(supabase, scheduleId, updatedTriggerData, errorMsg, backoff)
        results.failed++
        scheduled = '' // não chamar markSchedule abaixo
      }
    }

  } finally {
    // Liberar lease independentemente do resultado
    if (lockId) {
      await supabase.rpc('release_automation_conversation_lock_v1', {
        p_company_id:      companyId,
        p_channel:         'instagram',
        p_conversation_id: conversationId,
        p_lock_id:         lockId,
        p_schedule_id:     scheduleId,
      })
    }
  }

  // Marcar status final (se não foi devolvido para pending pelo retry)
  if (scheduled) {
    await markSchedule(supabase, scheduleId, scheduled, errorMsg, updatedTriggerData)
  }
}

// ── Utilitários de estado ─────────────────────────────────────────────────────

async function markSchedule(
  supabase:     any,
  scheduleId:   string,
  status:       string,
  errorMessage: string | null,
  existingTd:   Record<string, any> | null = null,
) {
  try {
    let triggerDataUpdate: Record<string, any> | undefined
    if (errorMessage && existingTd !== null) {
      triggerDataUpdate = { ...existingTd, error_message: errorMessage }
    }

    await supabase
      .from('automation_schedules')
      .update({
        status,
        executed_at: new Date().toISOString(),
        ...(triggerDataUpdate !== undefined ? { trigger_data: triggerDataUpdate } : {}),
      })
      .eq('id', scheduleId)
  } catch (err: any) {
    console.error(`[ig-triggers] falha ao marcar schedule ${scheduleId} como ${status}:`, err?.message)
  }
}

// Adia schedule por conversa ocupada — NÃO incrementa attempt_count, NÃO registra erro
async function postponeSchedule(supabase: any, scheduleId: string) {
  try {
    const newScheduledFor = new Date(Date.now() + POSTPONE_DELAY_SEC * 1000).toISOString()
    await supabase
      .from('automation_schedules')
      .update({
        status:        'pending',
        executed_at:   null,
        scheduled_for: newScheduledFor,
        // trigger_data NÃO alterado
      })
      .eq('id', scheduleId)
  } catch (err: any) {
    console.error(`[ig-triggers] falha ao adiar schedule ${scheduleId}:`, err?.message)
  }
}

// Devolve para pending com backoff (erro temporário com retry disponível)
async function returnToPendingWithBackoff(
  supabase:     any,
  scheduleId:   string,
  existingTd:   Record<string, any>,
  errorMsg:     string,
  backoffSec:   number,
) {
  try {
    const newScheduledFor = new Date(Date.now() + backoffSec * 1000).toISOString()
    const updatedTd = { ...existingTd, last_error: errorMsg, last_retry_at: new Date().toISOString() }
    await supabase
      .from('automation_schedules')
      .update({
        status:        'pending',
        executed_at:   null,
        scheduled_for: newScheduledFor,
        trigger_data:  updatedTd,
      })
      .eq('id', scheduleId)
  } catch (err: any) {
    console.error(`[ig-triggers] falha ao devolver schedule ${scheduleId} para pending:`, err?.message)
  }
}

async function handleRetry(
  supabase:   any,
  scheduleId: string,
  td:         Record<string, any>,
  errorMsg:   string,
) {
  const attemptCount = td.attempt_count ?? 0
  if (attemptCount >= MAX_ATTEMPTS) {
    await markSchedule(supabase, scheduleId, 'failed', errorMsg, td)
  } else {
    const backoff = BACKOFF_SECONDS[attemptCount + 1] ?? 240
    await returnToPendingWithBackoff(supabase, scheduleId, td, errorMsg, backoff)
  }
}

// ── Stuck recovery ────────────────────────────────────────────────────────────

// Schedules presos em 'processing' por mais de STUCK_THRESHOLD_MS
async function releaseStuckSchedules(supabase: any, now: string) {
  try {
    const stuckBefore = new Date(new Date(now).getTime() - STUCK_THRESHOLD_MS).toISOString()

    const { data: stuck, error } = await supabase
      .from('automation_schedules')
      .update({ status: 'pending', executed_at: null })
      .eq('status', 'processing')
      .eq('entity_type', 'instagram_dm_received')
      .not('executed_at', 'is', null)
      .lte('executed_at', stuckBefore)
      .select('id')

    if (error) {
      console.warn('[ig-triggers] cleanup: erro ao liberar schedules presos:', error.message)
      return
    }

    if (stuck && stuck.length > 0) {
      const ids = stuck.map((s: any) => s.id).join(', ')
      console.warn(`[ig-triggers] cleanup: ${stuck.length} schedule(s) preso(s) liberado(s): ${ids}`)
    }
  } catch (err: any) {
    console.warn('[ig-triggers] cleanup: exceção ao liberar schedules:', err?.message)
  }
}

// Execuções Instagram em running com idade mínima de EXEC_STUCK_THRESHOLD_MS.
// A idade usa <= : o instante exato de 20 minutos entra.
// O lock expirado usa < , igual a acquireLock: o instante exato de 10 minutos
// ainda é lock válido e esta rotina não o toma.
// Lock nulo e lock expirado são duas leituras. .or() no UPDATE deste PostgREST
// gera 42703 em locked_at. Cada UPDATE repete id, company_id, status, canal,
// idade, runtime e o par locked_at/locked_by lido. NULL compara com .is().
// Zero linhas significa que a execução mudou depois da leitura.
//
// Orçamento: performance.now() é monotônico. Nenhuma leitura ou atualização
// nova começa depois de 3s. A primeira condição para aos 1,5s para a segunda
// ainda ter reserva. O restante é medido de novo imediatamente antes do
// AbortSignal. Se o orçamento fechou enquanto a consulta era montada, a
// leitura não começa. A escrita já enviada continua até o fim.
// Leituras recebem AbortSignal quando o builder expõe abortSignal. O
// @supabase/postgrest-js usado aqui repassa esse sinal ao fetch. Cancelar a
// leitura não grava. Atualizações não são canceladas: abortar o HTTP não
// garante que o Postgres deixou de confirmar a linha. O limite efetivo é
// 3s para iniciar trabalho, mais a duração de uma escrita já despachada.
//
// Runtime ausente fica de fora. executionRuntime() continua sendo
// CRON_ENABLED === 'true'. Separar habilitação de cron e identidade de
// ambiente fica como pendência arquitetural; este arquivo não muda o helper.
//
// Riscos que este escopo não elimina:
// - acquireLock e completeExecution não foram alterados. completeExecution
//   grava status só por id. Um caller que já tenha a execução em memória
//   pode adquirir um lock expirado depois do failed.
// - Se o lock voltar ao mesmo locked_at e locked_by lidos, com status ainda
//   running, o UPDATE casa. Aquisição seguida de liberação para o mesmo NULL
//   não deixa vestígio sem coluna de versão.
type AbandonedCandidate = {
  id?: string
  company_id?: string
  locked_at?: string | null
  locked_by?: string | null
}

export async function markAbandonedExecutionsFailed(supabase: any, now: string) {
  const started = performance.now()
  const usage = { updates: 0 }
  const stuckBefore = new Date(new Date(now).getTime() - EXEC_STUCK_THRESHOLD_MS).toISOString()
  const lockThreshold = new Date(new Date(now).getTime() - STUCK_THRESHOLD_MS).toISOString()
  const runtime = executionRuntime()
  const firstLimit = EXEC_STUCK_RECOVERY_BUDGET_MS - EXEC_STUCK_RECOVERY_PHASE_RESERVE_MS

  await recoverAbandonedClass(supabase, {
    started, limitMs: firstLimit, stuckBefore, runtime, lockThreshold: null, now, usage,
  })
  await recoverAbandonedClass(supabase, {
    started, limitMs: EXEC_STUCK_RECOVERY_BUDGET_MS, stuckBefore, runtime, lockThreshold, now, usage,
  })
}

function recoveryElapsed(started: number) {
  return performance.now() - started
}

function recoveryOpen(started: number, limitMs: number) {
  return recoveryElapsed(started) < limitMs
}

async function recoverAbandonedClass(
  supabase: any,
  scope: {
    started: number
    limitMs: number
    stuckBefore: string
    runtime: string
    lockThreshold: string | null
    now: string
    usage: { updates: number }
  },
) {
  if (!recoveryOpen(scope.started, scope.limitMs)) return

  let candidates: AbandonedCandidate[] = []
  try {
    const built = selectAbandoned(supabase, scope.stuckBefore, scope.runtime, scope.lockThreshold)
    const remaining = scope.limitMs - recoveryElapsed(scope.started)
    if (remaining <= 0) return
    const timer = attachReadAbort(built, remaining)
    if (!timer && !recoveryOpen(scope.started, scope.limitMs)) return
    const query = timer?.query ?? built
    try {
      const result = await query
      if (result?.error) {
        console.warn('[ig-triggers] exec-cleanup: falha na leitura')
        return
      }
      candidates = Array.isArray(result?.data) ? result.data : []
    } finally {
      if (timer) clearTimeout(timer.timeout)
    }
  } catch {
    console.warn('[ig-triggers] exec-cleanup: exceção na leitura')
    return
  }

  await failAbandoned(supabase, candidates, scope)
}

function attachReadAbort(query: any, remainingMs: number) {
  if (remainingMs <= 0 || typeof query?.abortSignal !== 'function') return null
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), Math.max(1, Math.ceil(remainingMs)))
  if (typeof timeout.unref === 'function') timeout.unref()
  return { query: query.abortSignal(controller.signal), timeout }
}

function selectAbandoned(supabase: any, stuckBefore: string, runtime: string, lockThreshold: string | null) {
  let query = supabase
    .from('automation_executions')
    .select('id, company_id, locked_at, locked_by')
    .eq('status', 'running')
    .eq('trigger_data->>channel', 'instagram')
    .eq('trigger_data->>runtime', runtime)
    .lte('started_at', stuckBefore)
    .order('started_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(EXEC_STUCK_RECOVERY_BATCH)

  query = lockThreshold === null
    ? query.is('locked_at', null)
    : query.lt('locked_at', lockThreshold)

  return query
}

async function failAbandoned(
  supabase: any,
  candidates: AbandonedCandidate[],
  scope: {
    started: number
    limitMs: number
    stuckBefore: string
    runtime: string
    lockThreshold: string | null
    now: string
    usage: { updates: number }
  },
) {
  let updated = 0

  for (const exec of candidates) {
    if (!exec?.id || !exec?.company_id) continue
    if (!recoveryOpen(scope.started, scope.limitMs)) break
    if (scope.usage.updates >= EXEC_STUCK_RECOVERY_MAX_UPDATES) break
    scope.usage.updates += 1

    try {
      let query = supabase
        .from('automation_executions')
        .update({
          status:        'failed',
          error_message: 'ig_triggers_stuck_recovery: execution running abandonada',
          completed_at:  scope.now,
        })
        .eq('id', exec.id)
        .eq('company_id', exec.company_id)
        .eq('status', 'running')
        .eq('trigger_data->>channel', 'instagram')
        .eq('trigger_data->>runtime', scope.runtime)
        .lte('started_at', scope.stuckBefore)

      query = exec.locked_at == null
        ? query.is('locked_at', null)
        : query.eq('locked_at', exec.locked_at)
      query = exec.locked_by == null
        ? query.is('locked_by', null)
        : query.eq('locked_by', exec.locked_by)
      if (scope.lockThreshold !== null) query = query.lt('locked_at', scope.lockThreshold)

      const { data, error } = await query.select('id')
      if (error) {
        console.warn('[ig-triggers] exec-cleanup: falha ao atualizar execução')
        continue
      }
      if (data && data.length > 0) updated += data.length
    } catch {
      console.warn('[ig-triggers] exec-cleanup: exceção ao atualizar execução')
    }
  }

  if (updated > 0) {
    console.warn(`[ig-triggers] exec-cleanup: ${updated} execution(s) abandonada(s) marcada(s) como failed`)
  }
}

// ── Helpers de classificação de erros ────────────────────────────────────────

function isPermanentError(err: any): boolean {
  const msg = err?.message?.toLowerCase() ?? ''

  // Erros explicitamente permanentes
  if (msg.includes('token') && (msg.includes('expired') || msg.includes('invalid'))) return true
  if (msg.includes('24h') || msg.includes('24 hour') || msg.includes('messaging_window')) return true
  if (msg.includes('connection_inactive') || msg.includes('connection not found')) return true
  if (msg.includes('conversation not found') || msg.includes('company_id mismatch')) return true
  if (msg.includes('tenant_violation')) return true
  if (msg.includes('flow disabled') || msg.includes('flow not found')) return true

  // Códigos de erro Meta permanentes
  const metaCode = err?.metaErrorCode ?? err?.code
  if (metaCode && PERMANENT_META_ERROR_CODES.has(Number(metaCode))) return true

  return false
}

// Remove dados sensíveis do erro antes de persistir
function sanitizeError(msg: string): string {
  return msg
    .substring(0, 500)
    .replace(/Bearer\s+[^\s]+/gi, 'Bearer [REDACTED]')
    .replace(/access_token=[^\s&"]+/gi, 'access_token=[REDACTED]')
    .replace(/token[=:]\s*[^\s,}"]+/gi, 'token=[REDACTED]')
}
