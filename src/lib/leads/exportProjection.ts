import type { ExportColumn, ExportLeadPageRow } from './exportColumns'

const STATUS_LABELS: Record<string, string> = {
  novo: 'Novo',
  em_qualificacao: 'Em Qualificação',
  convertido: 'Convertido',
  perdido: 'Perdido',
}

const ORIGIN_LABELS: Record<string, string> = {
  landing_page: 'Landing Page',
  whatsapp: 'WhatsApp',
  manual: 'Manual',
  import: 'Importação',
  api: 'API Externa',
  webhook_ultra_simples: 'Webhook',
  nuvemshop: 'Nuvemshop',
  nuvemshop_abandoned: 'Carrinho Abandonado (NS)',
}

function cellText(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function firstFilled(...values: unknown[]): string {
  for (const value of values) {
    const text = cellText(value)
    if (text !== '') return text
  }
  return ''
}

export function formatExportDate(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function masked(overPlan: boolean, value: string): string {
  return overPlan ? '' : value
}

function responsibleLabel(
  userId: string | null,
  responsibleNames: Readonly<Record<string, string>>,
): string {
  if (!userId) return ''
  const name = responsibleNames[userId]?.trim()
  return name || 'Responsável indisponível'
}

export function projectExportRow(
  row: ExportLeadPageRow,
  columns: readonly ExportColumn[],
  responsibleNames: Readonly<Record<string, string>>,
): string[] {
  const overPlan = row.is_over_plan === true
  const values: Record<string, string> = {
    id: String(row.id),
    name: cellText(row.name),
    phone: masked(overPlan, cellText(row.phone)),
    email: masked(overPlan, cellText(row.email)),
    interest: cellText(row.interest),
    status: STATUS_LABELS[cellText(row.status)] ?? cellText(row.status),
    origin: ORIGIN_LABELS[cellText(row.origin)] ?? cellText(row.origin),
    responsible: responsibleLabel(row.responsible_user_id, responsibleNames),
    tags: cellText(row.tags),
    created_at: formatExportDate(row.created_at),
    updated_at: formatExportDate(row.updated_at),
    company_name: cellText(row.company_name),
    company_cnpj: masked(overPlan, cellText(row.company_cnpj)),
    company_razao_social: firstFilled(row.company_razao_social, row.company_legal_name),
    company_telefone: masked(overPlan, firstFilled(row.company_telefone, row.company_phone)),
    company_email: masked(overPlan, cellText(row.company_email)),
    company_site: firstFilled(row.company_site, row.company_website),
    company_cep: cellText(row.company_cep),
    company_endereco: firstFilled(row.company_endereco, row.company_address),
    company_cidade: firstFilled(row.company_cidade, row.company_city),
    company_estado: firstFilled(row.company_estado, row.company_state),
    utm_source: cellText(row.utm_source),
    utm_medium: cellText(row.utm_medium),
    utm_campaign: cellText(row.campanha),
    utm_content: cellText(row.conjunto_anuncio),
    utm_term: cellText(row.anuncio),
  }
  return columns.map((column) => {
    if (column.id.startsWith('custom:')) {
      const fieldId = column.id.slice('custom:'.length)
      return cellText(row.custom_values?.[fieldId])
    }
    return values[column.id] ?? ''
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function optionalText(value: unknown): string | null {
  if (value == null) return null
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

export function normalizeExportPageRow(value: unknown): ExportLeadPageRow {
  if (!isRecord(value) || typeof value.id !== 'number' || typeof value.created_at !== 'string') {
    throw new Error('Resposta de exportação inconsistente')
  }
  if (typeof value.has_more !== 'boolean') {
    throw new Error('Resposta de exportação inconsistente')
  }
  const customValues: Record<string, string | null> = {}
  if (isRecord(value.custom_values)) {
    for (const [key, fieldValue] of Object.entries(value.custom_values)) {
      customValues[key] = optionalText(fieldValue)
    }
  }
  return {
    id: value.id,
    created_at: value.created_at,
    updated_at: optionalText(value.updated_at),
    has_more: value.has_more,
    name: optionalText(value.name),
    phone: optionalText(value.phone),
    email: optionalText(value.email),
    interest: optionalText(value.interest),
    status: optionalText(value.status),
    origin: optionalText(value.origin),
    responsible_user_id: optionalText(value.responsible_user_id),
    tags: optionalText(value.tags),
    company_name: optionalText(value.company_name),
    company_cnpj: optionalText(value.company_cnpj),
    company_razao_social: optionalText(value.company_razao_social),
    company_telefone: optionalText(value.company_telefone),
    company_email: optionalText(value.company_email),
    company_site: optionalText(value.company_site),
    company_cep: optionalText(value.company_cep),
    company_endereco: optionalText(value.company_endereco),
    company_cidade: optionalText(value.company_cidade),
    company_estado: optionalText(value.company_estado),
    utm_source: optionalText(value.utm_source),
    utm_medium: optionalText(value.utm_medium),
    campanha: optionalText(value.campanha),
    conjunto_anuncio: optionalText(value.conjunto_anuncio),
    anuncio: optionalText(value.anuncio),
    is_over_plan: value.is_over_plan === true,
    custom_values: customValues,
    company_legal_name: optionalText(value.company_legal_name),
    company_phone: optionalText(value.company_phone),
    company_website: optionalText(value.company_website),
    company_address: optionalText(value.company_address),
    company_city: optionalText(value.company_city),
    company_state: optionalText(value.company_state),
  }
}
