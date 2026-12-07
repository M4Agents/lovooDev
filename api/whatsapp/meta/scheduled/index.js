import { getSupabaseAdmin } from '../../../lib/automation/supabaseAdmin.js'
import { validateMetaCaller, META_SEND_ROLES } from '../../../lib/meta-whatsapp/validateMetaCaller.js'
import {
  cancelMetaSchedule,
  createMetaSchedule,
  listMetaSchedules,
  readScheduleInput,
  reviseMetaSchedule,
} from '../../../lib/meta-whatsapp/metaScheduleStore.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function text(value) {
  return typeof value === 'string' ? value : ''
}

export default async function handler(req, res) {
  try {
    const body = req.body ?? {}
    const companyId = text(req.method === 'GET' ? req.query?.company_id : body.company_id)
    const instanceId = text(req.method === 'GET' ? req.query?.instance_id : body.instance_id)
    const conversationId = text(req.method === 'GET' ? req.query?.conversation_id : body.conversation_id)
    if (!UUID_RE.test(companyId) || !UUID_RE.test(instanceId) || !UUID_RE.test(conversationId)) {
      return res.status(400).json({ error: 'invalid_request', message: 'A conversa selecionada não pode receber o agendamento.' })
    }
    const svc = getSupabaseAdmin()
    const auth = await validateMetaCaller(req, svc, companyId, { roles: META_SEND_ROLES })
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error })

    if (req.method === 'GET') {
      const listed = await listMetaSchedules(svc, auth, conversationId, instanceId)
      if (!listed.ok) return res.status(listed.status).json({ error: listed.error })
      return res.status(200).json({ ok: true, messages: listed.rows })
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' })
    const input = readScheduleInput(body)
    if (!input.ok) return res.status(400).json({ error: input.error, message: input.message })
    const created = await createMetaSchedule(svc, auth, { conversationId, instanceId, value: input.value })
    if (!created.ok) return res.status(created.status).json({ error: created.error, message: created.message })
    return res.status(200).json({ ok: true, id: created.id })
  } catch {
    return res.status(500).json({ error: 'internal_error' })
  }
}

export async function patchScheduledMessage(req, res, id) {
  try {
    const body = req.body ?? {}
    const companyId = text(body.company_id)
    const instanceId = text(body.instance_id)
    const conversationId = text(body.conversation_id)
    if (!UUID_RE.test(id) || !UUID_RE.test(companyId) || !UUID_RE.test(instanceId) || !UUID_RE.test(conversationId)) {
      return res.status(400).json({ error: 'invalid_request', message: 'A conversa selecionada não pode receber o agendamento.' })
    }
    const svc = getSupabaseAdmin()
    const auth = await validateMetaCaller(req, svc, companyId, { roles: META_SEND_ROLES })
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error })
    if (req.method === 'DELETE') {
      const cancelled = await cancelMetaSchedule(svc, auth, id, conversationId, instanceId, body.reason)
      if (!cancelled.ok) return res.status(cancelled.status).json({ error: cancelled.error })
      return res.status(200).json({ ok: true, result: cancelled.result })
    }
    if (req.method !== 'PATCH') return res.status(405).json({ error: 'method_not_allowed' })
    const input = readScheduleInput(body)
    if (!input.ok) return res.status(400).json({ error: input.error, message: input.message })
    const revised = await reviseMetaSchedule(svc, auth, id, { conversationId, instanceId, value: input.value })
    if (!revised.ok) return res.status(revised.status).json({ error: revised.error, message: revised.message || 'Não foi possível atualizar o agendamento.' })
    return res.status(200).json({ ok: true })
  } catch {
    return res.status(500).json({ error: 'internal_error' })
  }
}
