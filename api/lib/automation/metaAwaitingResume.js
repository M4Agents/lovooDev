import { resumeFromNode } from './executor.js'
import { executionBelongsToRuntime } from './delaySchedule.js'
import { metaExecutionPermitted } from './metaAutomationGate.js'

export async function resumeMetaAwaitingInput(supabase, {
  companyId,
  conversationId,
  instanceId,
  text,
}) {
  if (!companyId || !conversationId || !instanceId || !text) return { resumed: false }

  const { data, error } = await supabase
    .from('automation_executions')
    .select('id, flow_id, company_id, status, current_node_id, lead_id, opportunity_id, trigger_data, variables, timeout_at')
    .eq('company_id', companyId)
    .eq('status', 'paused')
    .eq('trigger_data->>channel', 'meta')
    .eq('trigger_data->>conversation_id', conversationId)
    .eq('trigger_data->>instance_id', instanceId)
    .limit(5)

  if (error || !data?.length) return { resumed: false }

  const execution = data.find((row) =>
    executionBelongsToRuntime(row.trigger_data) &&
    (row.variables?._meta_awaiting_input || row.variables?._meta_awaiting_delay_response) &&
    !row.variables?._awaiting_input &&
    !row.variables?._awaiting_delay_response &&
    row.timeout_at == null
  )
  if (!execution?.current_node_id) return { resumed: false }
  if (!metaExecutionPermitted(execution.company_id, execution.flow_id)) {
    return { resumed: false, blocked: true }
  }

  const { data: flow } = await supabase
    .from('automation_flows')
    .select('id, nodes, edges, company_id')
    .eq('id', execution.flow_id)
    .eq('company_id', companyId)
    .maybeSingle()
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
