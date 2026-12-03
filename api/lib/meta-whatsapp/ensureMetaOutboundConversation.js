// Cria ou reutiliza a conversa pela chave company_id + instance_id + wa_id.
// Não usa a RPC de entrada e não grava mensagem.

function fail(code) {
  const error = new Error(code)
  error.code = code
  return error
}

export function normalizeLeadPhone(phone, phoneNormalized) {
  const digits = String(phoneNormalized || phone || '').replace(/\D/g, '')
  return /^[1-9][0-9]{7,14}$/.test(digits) ? digits : null
}

async function otherLeadOwnsPhone(supabase, companyId, leadId, phone) {
  const { data, error } = await supabase
    .from('leads')
    .select('id')
    .eq('company_id', companyId)
    .neq('id', leadId)
    .or(`phone_normalized.eq.${phone},phone.eq.${phone}`)
    .limit(1)
  if (error) throw fail('recipient_unavailable')
  return Array.isArray(data) && data.length > 0
}

function classify(row, leadId) {
  if (!row) return 'missing'
  if (row.lead_id == null) return 'unlinked'
  if (Number(row.lead_id) === Number(leadId)) return 'same'
  return 'conflict'
}

async function loadConversation(supabase, companyId, instanceId, phone) {
  const { data, error } = await supabase
    .from('meta_conversations')
    .select('id, wa_id, instance_id, company_id, lead_id')
    .eq('company_id', companyId)
    .eq('instance_id', instanceId)
    .eq('wa_id', phone)
    .maybeSingle()
  if (error) throw fail('recipient_unavailable')
  return data ?? null
}

export async function ensureMetaOutboundConversation(supabase, { companyId, instanceId, leadId }) {
  const { data: lead, error: leadError } = await supabase
    .from('leads')
    .select('id, name, phone, phone_normalized')
    .eq('id', Number(leadId))
    .eq('company_id', companyId)
    .maybeSingle()
  if (leadError || !lead) throw fail('recipient_unavailable')

  const phone = normalizeLeadPhone(lead.phone, lead.phone_normalized)
  if (!phone) throw fail('recipient_unavailable')

  const existing = await loadConversation(supabase, companyId, instanceId, phone)
  const linked = await reuseOrAttach(supabase, existing, companyId, instanceId, lead, phone)
  if (linked) return linked

  const { data, error } = await supabase
    .from('meta_conversations')
    .insert({
      company_id: companyId,
      instance_id: instanceId,
      wa_id: phone,
      lead_id: lead.id,
      contact_name: lead.name ?? null,
      status: 'active',
    })
    .select('id, wa_id, instance_id, company_id, lead_id')
    .maybeSingle()
  if (!error && data) return data
  if (error?.code !== '23505') throw fail('recipient_unavailable')

  const raced = await loadConversation(supabase, companyId, instanceId, phone)
  const recovered = await reuseOrAttach(supabase, raced, companyId, instanceId, lead, phone)
  if (recovered) return recovered
  throw fail('recipient_conflict')
}

async function reuseOrAttach(supabase, row, companyId, instanceId, lead, phone) {
  const kind = classify(row, lead.id)
  if (kind === 'missing') return null
  if (kind === 'same') return row
  if (kind === 'conflict') throw fail('recipient_conflict')
  if (await otherLeadOwnsPhone(supabase, companyId, lead.id, phone)) throw fail('recipient_conflict')
  const { data, error } = await supabase
    .from('meta_conversations')
    .update({ lead_id: lead.id, contact_name: lead.name ?? null })
    .eq('id', row.id)
    .eq('company_id', companyId)
    .eq('instance_id', instanceId)
    .is('lead_id', null)
    .select('id, wa_id, instance_id, company_id, lead_id')
    .maybeSingle()
  if (error) throw fail('recipient_unavailable')
  if (data) return data
  const current = await loadConversation(supabase, companyId, instanceId, phone)
  if (classify(current, lead.id) === 'same') return current
  throw fail('recipient_conflict')
}
