// POST /api/whatsapp/meta/media/import
// Autentica o chamador e reutiliza a importação idempotente compartilhada.

import { getSupabaseAdmin } from '../../../lib/automation/supabaseAdmin.js'
import { validateMetaCaller, META_SEND_ROLES } from '../../../lib/meta-whatsapp/validateMetaCaller.js'
import { UUID_RE } from '../../../lib/meta-whatsapp/mediaConstants.js'
import { importLeadMediaToLibrary } from '../../../lib/meta-whatsapp/importLeadMedia.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'method_not_allowed' })
  }

  let svc
  try {
    svc = getSupabaseAdmin()
  } catch {
    return res.status(500).json({ error: 'internal_error' })
  }

  try {
    const { company_id: bodyCompanyId, source_id: sourceId } = req.body ?? {}
    const auth = await validateMetaCaller(req, svc, bodyCompanyId, { roles: META_SEND_ROLES })
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error })
    if (!sourceId || !UUID_RE.test(sourceId)) return res.status(400).json({ error: 'invalid_request' })

    const imported = await importLeadMediaToLibrary({
      svc,
      companyId: auth.companyId,
      sourceId,
      createdBy: auth.userId,
    })
    if (!imported.ok) return res.status(imported.status).json({ error: imported.error })
    return res.status(200).json({ id: imported.id })
  } catch (err) {
    console.error('[meta/media/import] unexpected-error', { message: err.message })
    return res.status(500).json({ error: 'internal_error' })
  }
}
