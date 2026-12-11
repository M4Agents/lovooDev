import type { MetaTemplateParameterValues } from '../../types/meta-whatsapp'

export type MetaAutomationVariable = {
  key: string
  label: string
  category: string
}

export const META_AUTOMATION_VARIABLES: MetaAutomationVariable[] = [
  { key: 'lead.nome', label: 'Nome do lead', category: 'Lead' },
  { key: 'lead.email', label: 'E-mail do lead', category: 'Lead' },
  { key: 'lead.telefone', label: 'Telefone do lead', category: 'Lead' },
  { key: 'lead.empresa', label: 'Empresa do lead', category: 'Lead' },
  { key: 'lead.cidade', label: 'Cidade do lead', category: 'Lead' },
  { key: 'lead.estado', label: 'Estado do lead', category: 'Lead' },
  { key: 'oportunidade.titulo', label: 'Título da oportunidade', category: 'Oportunidade' },
  { key: 'oportunidade.descricao', label: 'Descrição da oportunidade', category: 'Oportunidade' },
  { key: 'oportunidade.valor', label: 'Valor da oportunidade', category: 'Oportunidade' },
  { key: 'oportunidade.etapa', label: 'Etapa da oportunidade', category: 'Oportunidade' },
  { key: 'oportunidade.status', label: 'Status da oportunidade', category: 'Oportunidade' },
  { key: 'oportunidade.probabilidade', label: 'Probabilidade da oportunidade', category: 'Oportunidade' },
  { key: 'oportunidade.previsao', label: 'Previsão da oportunidade', category: 'Oportunidade' },
  { key: 'data.hoje', label: 'Data do disparo', category: 'Data' },
  { key: 'data.hora', label: 'Hora do disparo', category: 'Data' },
  { key: 'atividade.titulo', label: 'Título do agendamento', category: 'Agendamento' },
  { key: 'atividade.tipo', label: 'Tipo do agendamento', category: 'Agendamento' },
  { key: 'atividade.data', label: 'Data do agendamento', category: 'Agendamento' },
  { key: 'atividade.hora', label: 'Hora do agendamento', category: 'Agendamento' },
  { key: 'atividade.prioridade', label: 'Prioridade do agendamento', category: 'Agendamento' },
  { key: 'atividade.responsavel_id', label: 'Identificador do responsável', category: 'Agendamento' },
  { key: 'nuvemshop.checkout_url', label: 'Link do carrinho', category: 'Nuvemshop' },
  { key: 'nuvemshop.cart_total', label: 'Total do carrinho', category: 'Nuvemshop' },
  { key: 'nuvemshop.checkout_id', label: 'ID do carrinho', category: 'Nuvemshop' },
  { key: 'nuvemshop.order_id', label: 'ID do pedido', category: 'Nuvemshop' },
  { key: 'nuvemshop.order_number', label: 'Número do pedido', category: 'Nuvemshop' },
  { key: 'nuvemshop.order_status', label: 'Status do pedido', category: 'Nuvemshop' },
  { key: 'nuvemshop.order_items', label: 'Itens do pedido', category: 'Nuvemshop' },
]

const TOKEN = /^\{\{([^{}]+)\}\}$/

export function variableGroups(variables: MetaAutomationVariable[]) {
  const groups: Array<{ category: string; items: MetaAutomationVariable[] }> = []
  for (const item of variables) {
    const group = groups.find((entry) => entry.category === item.category)
    if (group) group.items.push(item)
    else groups.push({ category: item.category, items: [item] })
  }
  return groups
}

export function knownVariable(value: string, variables: MetaAutomationVariable[]) {
  const match = value.match(TOKEN)
  if (!match) return null
  return variables.find((item) => item.key === match[1]) ?? null
}

export function previewParameterValue(value: string, variables: MetaAutomationVariable[]) {
  const variable = knownVariable(value, variables)
  return variable ? `[${variable.label}]` : value
}

export function applySavedParameters(
  base: MetaTemplateParameterValues,
  saved?: MetaTemplateParameterValues | null,
): MetaTemplateParameterValues {
  if (!saved) return base
  const next: MetaTemplateParameterValues = {
    ...base,
    body: { ...base.body },
  }
  for (const key of Object.keys(next.body)) {
    if (typeof saved.body?.[key] === 'string') next.body[key] = saved.body[key]
  }
  if (base.header) {
    next.header = { ...base.header }
    for (const key of Object.keys(next.header)) {
      if (typeof saved.header?.[key] === 'string') next.header[key] = saved.header[key]
    }
  }
  if (base.url) {
    next.url = { ...base.url }
    for (const key of Object.keys(next.url)) {
      if (typeof saved.url?.[key] === 'string') next.url[key] = saved.url[key]
    }
  }
  if (base.coupon) {
    next.coupon = { ...base.coupon }
    for (const key of Object.keys(next.coupon)) {
      if (typeof saved.coupon?.[key] === 'string') next.coupon[key] = saved.coupon[key]
    }
  }
  return next
}
