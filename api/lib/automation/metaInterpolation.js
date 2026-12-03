// Contexto lido no disparo Meta. Reusa replaceVariables da Uazapi.
// A cópia local não substitui respostas nem dados históricos do gatilho.

import { replaceVariables, resolveOpportunity } from './whatsappSender.js'

const TOKEN = /\{\{([^{}]+)\}\}/g

function fail(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

async function loadLead(supabase, companyId, leadId) {
  if (!leadId) return null
  const { data, error } = await supabase
    .from('leads')
    .select('id, name, email, phone, company_name, cidade, estado')
    .eq('id', leadId)
    .eq('company_id', companyId)
    .maybeSingle()
  if (error) throw fail('template_variable_context_failed', 'Não foi possível ler o lead desta empresa.')
  return data ?? null
}

async function loadCustomVariables(supabase, companyId, leadId) {
  if (!leadId) return {}
  const { data, error } = await supabase
    .from('lead_custom_values')
    .select('value, lead_custom_fields(field_name, field_type, company_id)')
    .eq('lead_id', leadId)
  if (error) throw fail('template_variable_context_failed', 'Não foi possível ler os campos personalizados desta empresa.')
  const variables = {}
  for (const row of Array.isArray(data) ? data : []) {
    const field = row?.lead_custom_fields
    if (!field?.field_name || field.company_id !== companyId) continue
    let value = row.value ?? ''
    if (field.field_type === 'boolean') value = row.value === 'true' ? 'Sim' : 'Não'
    variables[`custom_${field.field_name}`] = value
  }
  return variables
}

export async function loadMetaInterpolation(supabase, context, leadId) {
  const lead = await loadLead(supabase, context.companyId, leadId)
  const opportunityId = context.opportunityId || context.triggerData?.opportunity_id || null
  let opportunity = null
  if (opportunityId) {
    opportunity = await resolveOpportunity(opportunityId, context.companyId, supabase, lead?.id || leadId)
  }
  const custom = await loadCustomVariables(supabase, context.companyId, lead?.id || leadId)
  const variables = { ...(context.variables || {}) }
  for (const key of Object.keys(variables)) {
    if (key.startsWith('custom_')) delete variables[key]
  }
  Object.assign(variables, custom)
  return { lead, opportunity, variables }
}

export function resolveMetaText(value, interpolation) {
  return replaceVariables(value, interpolation.lead, interpolation.opportunity, interpolation.variables)
}

export function assertResolvedText(original, interpolation, parameter) {
  const source = typeof original === 'string' ? original : ''
  const tokens = [...source.matchAll(TOKEN)].map((match) => match[1].trim()).filter(Boolean)
  for (const token of tokens) {
    const resolved = resolveMetaText(`{{${token}}}`, interpolation)
    if (resolved.includes('{{')) {
      throw fail(
        'template_variable_unresolved',
        `Parâmetro ${parameter}: a variável {{${token}}} não foi resolvida.`,
      )
    }
    if (!resolved.trim()) {
      throw fail(
        'template_variable_empty',
        `Parâmetro ${parameter}: a variável {{${token}}} está vazia.`,
      )
    }
  }
}

export function assertResolvedParameters(parameterValues, interpolation) {
  const values = parameterValues && typeof parameterValues === 'object' ? parameterValues : {}
  for (const section of ['header', 'body', 'url']) {
    const group = values[section]
    if (!group || typeof group !== 'object' || Array.isArray(group)) continue
    for (const [key, value] of Object.entries(group)) {
      if (typeof value !== 'string') continue
      assertResolvedText(value, interpolation, `${section}.${key}`)
    }
  }
}
