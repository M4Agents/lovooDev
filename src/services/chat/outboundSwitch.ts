export type OutboundProvider = 'uazapi' | 'meta'

export function resolveOutboundAction(
  source: OutboundProvider,
  target: OutboundProvider,
  canMoveUazapi: boolean,
): 'uazapi_rpc' | 'ensure' | 'ignore' {
  if (source === 'uazapi' && target === 'uazapi') {
    return canMoveUazapi ? 'uazapi_rpc' : 'ignore'
  }
  return 'ensure'
}

export interface EnsuredConversation {
  provider: OutboundProvider
  conversationId: string
  instanceId: string
  leadId: number | null
}

export async function ensureCrossProviderConversation(input: {
  companyId: string
  sourceProvider: OutboundProvider
  sourceConversationId: string
  targetProvider: OutboundProvider
  targetInstanceId: string
  accessToken: string
}): Promise<{ ok: true, target: EnsuredConversation } | { ok: false, error: string }> {
  const response = await fetch('/api/whatsapp/outbound/ensure-conversation', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${input.accessToken}`,
    },
    body: JSON.stringify({
      company_id: input.companyId,
      source_provider: input.sourceProvider,
      source_conversation_id: input.sourceConversationId,
      target_provider: input.targetProvider,
      target_instance_id: input.targetInstanceId,
    }),
  })
  const body = await response.json().catch(() => ({})) as {
    error?: string
    provider?: OutboundProvider
    conversation_id?: string
    instance_id?: string
    lead_id?: number | null
  }
  if (!response.ok || !body.conversation_id || !body.provider || !body.instance_id) {
    return { ok: false, error: body.error || 'forbidden' }
  }
  return {
    ok: true,
    target: {
      provider: body.provider,
      conversationId: body.conversation_id,
      instanceId: body.instance_id,
      leadId: body.lead_id ?? null,
    },
  }
}
