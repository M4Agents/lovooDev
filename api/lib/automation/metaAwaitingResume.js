import { resumeClaimedExecution, resumeFromNode } from './executor.js'
import { acquireLock, releaseLock } from './executionLock.js'
import { executionBelongsToRuntime } from './delaySchedule.js'
import { claimTemplateWait } from './metaTemplateWait.js'
import {
  TEMPLATE_OUTBOUND_KEY,
  TEMPLATE_SEND_STARTED_KEY,
  TEMPLATE_WAIT_MARKER,
  acceptsFreeText,
  decideTemplateRoute,
  rowMatchesTemplateScope,
} from './templateReplyMatch.js'

function executionQuery(supabase, companyId) {
  return supabase
    .from('automation_executions')
    .select('id, flow_id, company_id, status, current_node_id, lead_id, opportunity_id, trigger_data, variables, timeout_at')
    .eq('company_id', companyId)
    .eq('trigger_data->>channel', 'meta')
}

async function rowsOf(query) {
  const { data, error } = await query
  if (error || !Array.isArray(data)) return []
  return data
}

async function loadFlow(supabase, execution) {
  const { data: flow } = await supabase
    .from('automation_flows')
    .select('id, nodes, edges, company_id')
    .eq('id', execution.flow_id)
    .eq('company_id', execution.company_id)
    .maybeSingle()
  return flow || null
}

async function conversationScope(supabase, companyId, conversationId, scope) {
  if (scope.leadId != null && scope.recipient) return scope
  const { data } = await supabase
    .from('meta_conversations')
    .select('lead_id, wa_id')
    .eq('id', conversationId)
    .eq('company_id', companyId)
    .maybeSingle()
  return {
    ...scope,
    leadId: scope.leadId ?? data?.lead_id ?? null,
    from: scope.from || data?.wa_id || null,
  }
}

function nodeAwaitsButtons(flow, nodeId) {
  const node = (flow?.nodes || []).find((item) => item.id === nodeId)
  const config = node?.data?.config
  return config?.provider === 'meta'
    && config?.messageType === 'template'
    && config?.awaitButtonReply === true
}

async function templateWaitInFlight(supabase, scope) {
  const running = await rowsOf(
    executionQuery(supabase, scope.companyId)
      .eq('status', 'running')
      .eq('trigger_data->>conversation_id', scope.conversationId)
      .eq('trigger_data->>instance_id', scope.instanceId)
      .limit(20),
  )
  for (const row of running) {
    if (!executionBelongsToRuntime(row.trigger_data)) continue
    if (row.variables?.[TEMPLATE_WAIT_MARKER]) continue
    const outbound = row.variables?.[TEMPLATE_OUTBOUND_KEY]
    if (scope.contextId && outbound === scope.contextId) return true
    if (outbound && scope.contextId && outbound !== scope.contextId) continue
    if (!row.variables?.[TEMPLATE_SEND_STARTED_KEY]) continue
    const flow = await loadFlow(supabase, row)
    if (nodeAwaitsButtons(flow, row.current_node_id)) return true
  }
  return false
}

async function finishTemplateWait(supabase, execution, reply) {
  if (!executionBelongsToRuntime(execution.trigger_data)) return { resumed: false }
  const lock = await acquireLock(execution.id, supabase)
  if (!lock.acquired) return { resumed: false, locked: true }
  try {
    const freshRows = await rowsOf(
      supabase
        .from('automation_executions')
        .select('id, flow_id, company_id, status, current_node_id, lead_id, opportunity_id, trigger_data, variables, timeout_at')
        .eq('id', execution.id)
        .eq('company_id', execution.company_id)
        .limit(1),
    )
    const fresh = freshRows[0]
    const wait = fresh?.variables?.[TEMPLATE_WAIT_MARKER]
    if (!fresh || fresh.status !== 'paused' || !wait) return { resumed: false }
    let decision = decideTemplateRoute(wait, reply)
    if (decision.action === 'other-if-unique' && reply.allowUniqueOther === true) {
      decision = { action: 'route', handle: 'other' }
    }
    if (decision.action !== 'route') return { resumed: false }
    const flow = await loadFlow(supabase, fresh)
    if (!flow) return { resumed: false }
    const variables = await claimTemplateWait(supabase, fresh, decision.handle, decision.index)
    if (!variables) return { resumed: false }
    const resumed = await resumeClaimedExecution({
      execution: { ...fresh, status: 'running', variables },
      flow,
      pausedNodeId: fresh.current_node_id,
      supabase,
      userResponse: reply.text,
      resumeReason: decision.handle,
      preAcquiredLock: lock,
    })
    if (resumed?.skipped) return { resumed: false, executionId: fresh.id }
    if (reply.kind !== 'timeout') {
      await supabase
        .from('automation_schedules')
        .update({ status: 'processed' })
        .eq('execution_id', fresh.id)
        .eq('company_id', fresh.company_id)
        .eq('status', 'pending')
        .in('entity_type', ['meta_delay_response_timeout'])
    }
    return { resumed: true, executionId: fresh.id, handle: decision.handle }
  } finally {
    await releaseLock(execution.id, lock.lockId, supabase)
  }
}

async function exactTemplateWaits(supabase, scope) {
  if (!scope.contextId) return []
  const rows = await rowsOf(
    executionQuery(supabase, scope.companyId)
      .eq('status', 'paused')
      .eq('trigger_data->>conversation_id', scope.conversationId)
      .eq('trigger_data->>instance_id', scope.instanceId)
      .eq(`variables->${TEMPLATE_WAIT_MARKER}->>wamid`, scope.contextId)
      .limit(2),
  )
  return rows.filter((row) => {
    const wait = row.variables?.[TEMPLATE_WAIT_MARKER]
    return wait?.wamid === scope.contextId && rowMatchesTemplateScope(row, scope)
  })
}

export async function resumeMetaTemplateTimeout(supabase, execution) {
  return finishTemplateWait(supabase, execution, { kind: 'timeout' })
}

export async function resumeMetaAwaitingInput(supabase, input) {
  const companyId = input?.companyId
  const conversationId = input?.conversationId
  const instanceId = input?.instanceId
  const text = typeof input?.text === 'string' ? input.text : ''
  const kind = input?.kind === 'button' ? 'button' : 'text'
  if (!companyId || !conversationId || !instanceId || !text) return { resumed: false }

  let scope = {
    companyId,
    conversationId,
    instanceId,
    kind,
    text,
    payload: typeof input.payload === 'string' ? input.payload : null,
    contextId: typeof input.contextId === 'string' && input.contextId.trim() ? input.contextId.trim() : null,
    from: typeof input.from === 'string' ? input.from : null,
    providerTimestamp: input.providerTimestamp || null,
    replay: input.replay === true,
    leadId: input.leadId ?? null,
  }

  const lookedUp = await conversationScope(supabase, companyId, conversationId, scope)
  scope = { ...scope, leadId: lookedUp.leadId, from: scope.from || lookedUp.from }

  if (scope.contextId) {
    const exact = await exactTemplateWaits(supabase, scope)
    if (exact.length > 1) return { resumed: false, ambiguous: true }
    if (exact.length === 1) {
      const decision = decideTemplateRoute(exact[0].variables[TEMPLATE_WAIT_MARKER], scope)
      if (decision.action === 'route') return finishTemplateWait(supabase, exact[0], scope)
      return { resumed: false }
    }
  }

  if (kind === 'button') {
    if (await templateWaitInFlight(supabase, scope)) return { resumed: false, retry: true }
    return { resumed: false }
  }

  const rawWaits = await rowsOf(
    executionQuery(supabase, companyId)
      .eq('status', 'paused')
      .eq('trigger_data->>conversation_id', conversationId)
      .eq('trigger_data->>instance_id', instanceId)
      .not(`variables->${TEMPLATE_WAIT_MARKER}`, 'is', null)
      .limit(3),
  )
  const waits = rawWaits.filter((row) => row.variables?.[TEMPLATE_WAIT_MARKER] && rowMatchesTemplateScope(row, scope))

  if (!scope.contextId && rawWaits.length < 3 && waits.length === 1 && acceptsFreeText(waits[0].variables[TEMPLATE_WAIT_MARKER], scope)) {
    return finishTemplateWait(supabase, waits[0], { ...scope, allowUniqueOther: true })
  }
  if (!scope.contextId && waits.length > 1) {
    if (await templateWaitInFlight(supabase, scope)) return { resumed: false, retry: true }
  } else if (waits.length === 0 && await templateWaitInFlight(supabase, scope)) {
    return { resumed: false, retry: true }
  }

  const { data, error } = await executionQuery(supabase, companyId)
    .eq('status', 'paused')
    .eq('trigger_data->>conversation_id', conversationId)
    .eq('trigger_data->>instance_id', instanceId)
    .limit(5)

  if (error || !data?.length) return { resumed: false }

  const execution = data.find((row) =>
    executionBelongsToRuntime(row.trigger_data) &&
    !row.variables?.[TEMPLATE_WAIT_MARKER] &&
    (row.variables?._meta_awaiting_input || row.variables?._meta_awaiting_delay_response) &&
    !row.variables?._awaiting_input &&
    !row.variables?._awaiting_delay_response &&
    row.timeout_at == null
  )
  if (!execution?.current_node_id) return { resumed: false }

  const flow = await loadFlow(supabase, execution)
  if (!flow) return { resumed: false }

  const resumeReason = execution.variables?._meta_awaiting_delay_response ? 'lead_response' : undefined
  const resumed = await resumeFromNode(execution, flow, execution.current_node_id, supabase, text, resumeReason)
  if (resumed?.blocked) return { resumed: false, blocked: true }
  await supabase
    .from('automation_schedules')
    .update({ status: 'processed' })
    .eq('execution_id', execution.id)
    .eq('company_id', companyId)
    .eq('status', 'pending')
    .in('entity_type', [
      'meta_delay_resume',
      'meta_delay_response_timeout',
      'delay_resume',
      'delay_response_timeout',
    ])
  return { resumed: true, executionId: execution.id }
}
