// Janela de 24h e última interação Meta para o nó de condição.
// A leitura acontece na execução. Desconhecida não vira aberta nem fechada.

import {
  loadLastInboundTimestamp,
  resolveCustomerServiceWindow,
} from '../meta-whatsapp/customerServiceWindow.js'

async function findConversation(supabase, scope) {
  let query = supabase
    .from('meta_conversations')
    .select('id')
    .eq('company_id', scope.companyId)
    .eq('instance_id', scope.instanceId)
    .eq('lead_id', Number(scope.leadId))
  if (scope.conversationId) query = query.eq('id', scope.conversationId)
  const { data, error } = await query
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error || !data?.id) return null
  return data.id
}

function scoped(scope) {
  return Boolean(scope?.companyId && scope.instanceId && scope.leadId)
}

export async function readMetaWindow(supabase, scope) {
  if (!scoped(scope)) return { ok: false, reason: 'escopo ausente' }
  const conversationId = await findConversation(supabase, scope)
  if (!conversationId) return { ok: true, state: 'unknown' }
  const loaded = await loadLastInboundTimestamp(supabase, {
    companyId: scope.companyId,
    instanceId: scope.instanceId,
    conversationId,
  })
  if (!loaded?.ok) return { ok: true, state: 'unknown' }
  return { ok: true, state: resolveCustomerServiceWindow({ lastInboundAt: loaded.lastInboundAt }).state }
}

export async function loadMetaLastInteractionAt(supabase, scope) {
  if (!scoped(scope)) return { ok: false }
  const conversationId = await findConversation(supabase, scope)
  if (!conversationId) return { ok: true, at: null }
  const { data, error } = await supabase
    .from('meta_messages')
    .select('provider_timestamp')
    .eq('company_id', scope.companyId)
    .eq('instance_id', scope.instanceId)
    .eq('conversation_id', conversationId)
    .not('provider_timestamp', 'is', null)
    .order('provider_timestamp', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) return { ok: false }
  const at = typeof data?.provider_timestamp === 'string' ? data.provider_timestamp : null
  return { ok: true, at }
}
