// Consentimento exclusivo da API Oficial. Não lê marketing_opt_in.

import { normalizeLeadPhone } from './ensureMetaOutboundConversation.js'
import { META_PROACTIVE_MESSAGE, META_PROACTIVE_NOT_AUTHORIZED } from './metaProactiveGate.js'

function deny(code = META_PROACTIVE_NOT_AUTHORIZED) {
  const error = new Error(code === META_PROACTIVE_NOT_AUTHORIZED ? META_PROACTIVE_MESSAGE : code)
  error.code = code
  return error
}

function sameLead(rowLead, leadId) {
  const left = Number(rowLead)
  const right = Number(leadId)
  if (Number.isInteger(left) && Number.isInteger(right)) return left === right
  return String(rowLead) === String(leadId)
}

function eventTime(row) {
  const stamp = Date.parse(row.revoked_at || row.granted_at || '')
  return Number.isFinite(stamp) ? stamp : 0
}

export function decideMetaProactiveConsent({ leadId, phone, rows }) {
  const relevant = (rows || []).filter((row) => row.phone_digits === phone)
  relevant.sort((left, right) => {
    const delta = eventTime(right) - eventTime(left)
    if (delta) return delta
    if (left.status === 'revoked' && right.status !== 'revoked') return -1
    if (right.status === 'revoked' && left.status !== 'revoked') return 1
    return 0
  })
  const latest = relevant[0]
  if (!latest || latest.status !== 'granted' || !sameLead(latest.lead_id, leadId)) {
    return { ok: false, code: META_PROACTIVE_NOT_AUTHORIZED }
  }
  return { ok: true }
}

export async function assertMetaProactiveConsent(supabase, { companyId, leadId, phone }) {
  const current = normalizeLeadPhone(phone, null)
  if (!current) throw deny('recipient_unavailable')

  const { data: lead, error: leadError } = await supabase
    .from('leads')
    .select('id, phone, phone_normalized')
    .eq('id', Number(leadId))
    .eq('company_id', companyId)
    .maybeSingle()
  if (leadError || !lead) throw deny('recipient_unavailable')
  if (normalizeLeadPhone(lead.phone, lead.phone_normalized) !== current) throw deny()

  const { data, error } = await supabase
    .from('lead_whatsapp_consents')
    .select('lead_id, phone_digits, status, granted_at, revoked_at')
    .eq('company_id', companyId)
    .eq('phone_digits', current)
  if (error || !Array.isArray(data)) throw deny()

  const decision = decideMetaProactiveConsent({ leadId, phone: current, rows: data })
  if (!decision.ok) throw deny(decision.code)
  return current
}
