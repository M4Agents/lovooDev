import { parseMessagesLimits, recordRestriction, clearRestriction } from './restrictions.js'

export async function checkAndSyncRestriction(instance, supabase, results, fetchImpl) {
  const now = new Date().toISOString()

  try {
    const limitsResponse = await fetchImpl(
      'https://lovoo.uazapi.com/instance/wa_messages_limits',
      {
        method: 'GET',
        headers: { token: instance.provider_token, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(10000),
      },
    )

    let limitsData = null
    if (limitsResponse.ok) {
      try {
        limitsData = await limitsResponse.json()
      } catch {
        console.warn('[sync-restriction] resposta inválida')
      }
    } else {
      console.warn(`[sync-restriction] HTTP ${limitsResponse.status}`)
      await supabase
        .from('whatsapp_life_instances')
        .update({ restriction_checked_at: now, updated_at: now })
        .eq('id', instance.id)
        .eq('company_id', instance.company_id)
      return
    }

    const { hasRestriction, known, key: restrictionKey } = parseMessagesLimits(limitsData)

    if (!known) {
      await supabase
        .from('whatsapp_life_instances')
        .update({ restriction_checked_at: now, updated_at: now })
        .eq('id', instance.id)
        .eq('company_id', instance.company_id)
      results.push({ instance_name: instance.instance_name, restriction_sync: 'unknown_schema' })
    } else if (hasRestriction) {
      await recordRestriction(supabase, {
        companyId: instance.company_id,
        instanceId: instance.id,
        errorPayload: limitsData,
      })
      results.push({
        instance_name: instance.instance_name,
        restriction_sync: 'restricted',
        restriction_key: restrictionKey,
      })
    } else {
      await clearRestriction(supabase, instance.id, instance.company_id, now)
      results.push({ instance_name: instance.instance_name, restriction_sync: 'cleared' })
    }
  } catch {
    console.error('[sync-restriction] falha temporária')
  }
}
