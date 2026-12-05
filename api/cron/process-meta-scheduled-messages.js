import { getSupabaseAdmin } from '../lib/automation/supabaseAdmin.js'
import { metaScheduleRuntime } from '../lib/meta-whatsapp/metaScheduleRuntime.js'
import { processMetaScheduledRow } from '../lib/meta-whatsapp/metaScheduleDispatch.js'

export default async function handler(req, res) {
  if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized' })
  }
  try {
    const svc = getSupabaseAdmin()
    const runtime = metaScheduleRuntime()
    const { data, error } = await svc.rpc('claim_meta_scheduled_messages', {
      p_runtime: runtime,
      p_limit: 20,
    })
    if (error) return res.status(500).json({ ok: false })
    const rows = data || []
    const results = []
    for (const row of rows) {
      try {
        results.push(await processMetaScheduledRow(svc, row))
      } catch {
        results.push('error')
      }
    }
    return res.status(200).json({ ok: true, runtime, processed: rows.length, results })
  } catch {
    return res.status(500).json({ ok: false })
  }
}
