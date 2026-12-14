import { checkAndSyncRestriction } from './syncInstanceRestriction.js'
import { isSyncEligible } from './instanceStatusSync/eligibility.js'

const SENSITIVE_KEY = /token|authorization|secret|apikey|api_key|credential|password/i

function publicResult(row) {
  const safe = {}
  for (const [key, value] of Object.entries(row)) {
    if (SENSITIVE_KEY.test(key)) continue
    safe[key] = value
  }
  return safe
}

export async function syncConnectedInstances({ supabase, fetchImpl, companyId }) {
  const { data: instances, error: fetchError } = await supabase
    .from('whatsapp_life_instances')
    .select('id, company_id, instance_name, provider_instance_id, provider_token, status, provider_type, deleted_at')
    .eq('company_id', companyId)
    .eq('status', 'connected')
    .eq('provider_type', 'uazapi')
    .is('deleted_at', null)

  if (fetchError) {
    console.error('[sync-whatsapp-status] falha ao ler instâncias')
    return { status: 500, body: { success: false, error: 'Erro ao buscar instâncias' } }
  }

  const eligible = (instances || []).filter((instance) => isSyncEligible(instance, companyId))
  if (eligible.length === 0) {
    return {
      status: 200,
      body: {
        success: true,
        message: 'Nenhuma instância conectada para sincronizar',
        updated_count: 0,
      },
    }
  }

  let updatedCount = 0
  const results = []

  for (const instance of eligible) {
    try {
      const uazapiResponse = await fetchImpl(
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

      await checkAndSyncRestriction(instance, supabase, results, fetchImpl)
    } catch {
      results.push({
        instance_name: instance.instance_name,
        success: false,
        error: 'Falha temporária',
      })
    }
  }

  return {
    status: 200,
    body: {
      success: true,
      message: 'Sincronização concluída',
      total_instances: eligible.length,
      updated_count: updatedCount,
      results: results.map(publicResult),
    },
  }
}
