import { resumeFromNode } from './executor.js'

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
    row.variables?._meta_awaiting_input &&
    !row.variables?._awaiting_input &&
    row.timeout_at == null
  )
  if (!execution?.current_node_id) return { resumed: false }

  const { data: flow } = await supabase
    .from('automation_flows')
    .select('id, nodes, edges, company_id')
    .eq('id', execution.flow_id)
    .eq('company_id', companyId)
    .maybeSingle()
  if (!flow) return { resumed: false }

  await resumeFromNode(execution, flow, execution.current_node_id, supabase, text)
  return { resumed: true, executionId: execution.id }
}
