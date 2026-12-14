import { supabase } from '../../lib/supabase'

export type InstanceStatusSyncResult =
  | { ok: true; updatedCount: number }
  | { ok: false; status: number }

export async function requestInstanceStatusSync(companyId: string): Promise<InstanceStatusSyncResult> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) return { ok: false, status: 401 }

  const response = await fetch(
    `/api/sync-whatsapp-status?company_id=${encodeURIComponent(companyId)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  )

  if (!response.ok) return { ok: false, status: response.status }

  const body = await response.json().catch(() => null)
  const updatedCount = body && typeof body === 'object' && typeof body.updated_count === 'number'
    ? body.updated_count
    : 0
  return { ok: true, updatedCount }
}
