import { supabase } from '../../lib/supabase'
import { companyWallFromInstant } from '../../utils/companyTime'

export interface InstanceSyncFreshness {
  instanceId: string
  lastSuccessAt: string | null
  checking: boolean
  stale: boolean
}

export type InstanceSyncFreshnessResult =
  | { ok: true; instances: InstanceSyncFreshness[] }
  | { ok: false; status: number }

export async function requestInstanceSyncFreshness(companyId: string): Promise<InstanceSyncFreshnessResult> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) return { ok: false, status: 401 }

  const response = await fetch(
    `/api/whatsapp-instance-sync-freshness?company_id=${encodeURIComponent(companyId)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  )
  if (!response.ok) return { ok: false, status: response.status }
  const body = await response.json().catch(() => null)
  const rows = body && typeof body === 'object' && Array.isArray(body.instances) ? body.instances : []
  const instances = rows.flatMap((row: unknown) => {
    if (!row || typeof row !== 'object') return []
    const item = row as Record<string, unknown>
    if (typeof item.instanceId !== 'string') return []
    return [{
      instanceId: item.instanceId,
      lastSuccessAt: typeof item.lastSuccessAt === 'string' ? item.lastSuccessAt : null,
      checking: item.checking === true,
      stale: item.stale === true,
    }]
  })
  return { ok: true, instances }
}

export function formatCompanyVerification(iso: string, timeZone: string): string {
  const instant = new Date(iso)
  if (Number.isNaN(instant.getTime())) return ''
  try {
    const wall = companyWallFromInstant(instant, timeZone || 'America/Sao_Paulo')
    const [year, month, day] = wall.date.split('-')
    return `${day}/${month}/${year} ${wall.time}`
  } catch {
    return ''
  }
}
