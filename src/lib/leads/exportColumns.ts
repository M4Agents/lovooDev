export const EXPORT_PAGE_SIZE = 500
export const EXPORT_CSV_PART_MAX_ROWS = 20_000
export const EXPORT_XLSX_PART_MAX_ROWS = 5_000
export const EXPORT_PART_MAX_CHARS = 8_000_000
export const EXCEL_CELL_LIMIT = 32_767

export function exportPartMaxRows(format: 'csv' | 'xlsx'): number {
  return format === 'xlsx' ? EXPORT_XLSX_PART_MAX_ROWS : EXPORT_CSV_PART_MAX_ROWS
}

export type ExportColumnCategory =
  | 'lead'
  | 'commercial'
  | 'company'
  | 'marketing'
  | 'custom'

export interface ExportColumn {
  id: string
  header: string
  category: ExportColumnCategory
  defaultSelected: boolean
  text: boolean
}

export interface ExportCustomField {
  id: string
  field_label?: string | null
  field_name?: string | null
  numeric_id?: number | null
}

export interface ExportLeadPageRow {
  id: number
  created_at: string
  updated_at: string | null
  has_more: boolean
  name: string | null
  phone: string | null
  email: string | null
  interest: string | null
  status: string | null
  origin: string | null
  responsible_user_id: string | null
  tags: string | null
  company_name: string | null
  company_cnpj: string | null
  company_razao_social: string | null
  company_telefone: string | null
  company_email: string | null
  company_site: string | null
  company_cep: string | null
  company_endereco: string | null
  company_cidade: string | null
  company_estado: string | null
  utm_source: string | null
  utm_medium: string | null
  campanha: string | null
  conjunto_anuncio: string | null
  anuncio: string | null
  is_over_plan: boolean | null
  custom_values: Record<string, string | null>
  company_legal_name?: string | null
  company_phone?: string | null
  company_website?: string | null
  company_address?: string | null
  company_city?: string | null
  company_state?: string | null
}

/**
 * Não existe coluna de setor no lead. UTM de campanha, conteúdo e termo
 * já estão consolidados no lead: campanha, conjunto_anuncio e anuncio.
 * A exportação não consulta visitas para escolher a primeira ou a última.
 */
const BUILTIN_COLUMNS: ExportColumn[] = [
  { id: 'id', header: 'ID do lead', category: 'lead', defaultSelected: true, text: false },
  { id: 'name', header: 'Nome', category: 'lead', defaultSelected: true, text: false },
  { id: 'phone', header: 'Telefone', category: 'lead', defaultSelected: true, text: true },
  { id: 'email', header: 'E-mail', category: 'lead', defaultSelected: true, text: false },
  { id: 'interest', header: 'Interesse', category: 'lead', defaultSelected: false, text: false },
  { id: 'status', header: 'Status', category: 'commercial', defaultSelected: true, text: false },
  { id: 'origin', header: 'Origem', category: 'commercial', defaultSelected: true, text: false },
  { id: 'responsible', header: 'Responsável', category: 'commercial', defaultSelected: true, text: false },
  { id: 'tags', header: 'Tags', category: 'commercial', defaultSelected: true, text: false },
  { id: 'created_at', header: 'Data de criação', category: 'commercial', defaultSelected: true, text: false },
  { id: 'updated_at', header: 'Data da última atualização', category: 'commercial', defaultSelected: false, text: false },
  { id: 'company_name', header: 'Empresa', category: 'company', defaultSelected: true, text: false },
  { id: 'company_cnpj', header: 'CNPJ', category: 'company', defaultSelected: false, text: true },
  { id: 'company_razao_social', header: 'Razão social', category: 'company', defaultSelected: false, text: false },
  { id: 'company_telefone', header: 'Telefone da empresa', category: 'company', defaultSelected: false, text: true },
  { id: 'company_email', header: 'E-mail da empresa', category: 'company', defaultSelected: false, text: false },
  { id: 'company_site', header: 'Website', category: 'company', defaultSelected: false, text: false },
  { id: 'company_cep', header: 'CEP', category: 'company', defaultSelected: false, text: true },
  { id: 'company_endereco', header: 'Endereço', category: 'company', defaultSelected: false, text: false },
  { id: 'company_cidade', header: 'Cidade', category: 'company', defaultSelected: false, text: false },
  { id: 'company_estado', header: 'Estado', category: 'company', defaultSelected: false, text: false },
  { id: 'utm_source', header: 'UTM Source', category: 'marketing', defaultSelected: false, text: false },
  { id: 'utm_medium', header: 'UTM Medium', category: 'marketing', defaultSelected: false, text: false },
  { id: 'utm_campaign', header: 'Campanha', category: 'marketing', defaultSelected: false, text: false },
  { id: 'utm_content', header: 'Conjunto de anúncio', category: 'marketing', defaultSelected: false, text: false },
  { id: 'utm_term', header: 'Anúncio', category: 'marketing', defaultSelected: false, text: false },
]

export const EXPORT_CATEGORY_LABELS: Record<ExportColumnCategory, string> = {
  lead: 'Dados do lead',
  commercial: 'Informações comerciais',
  company: 'Dados empresariais',
  marketing: 'Marketing e atribuição',
  custom: 'Campos personalizados',
}

export function buildExportColumns(customFields: readonly ExportCustomField[]): ExportColumn[] {
  const usedHeaders = new Set(BUILTIN_COLUMNS.map((column) => column.header))
  const seen = new Set<string>()
  const custom = [...customFields]
    .filter((field) => {
      if (!field.id || seen.has(field.id)) return false
      seen.add(field.id)
      return true
    })
    .sort((left, right) => {
      const leftNumber = left.numeric_id ?? Number.MAX_SAFE_INTEGER
      const rightNumber = right.numeric_id ?? Number.MAX_SAFE_INTEGER
      if (leftNumber !== rightNumber) return leftNumber - rightNumber
      return left.id.localeCompare(right.id)
    })
    .map((field) => {
      const base = field.field_label?.trim() || field.field_name?.trim() || 'Campo personalizado'
      let header = base
      if (usedHeaders.has(header)) header = `${base} (${field.id.slice(0, 8)})`
      usedHeaders.add(header)
      return {
        id: `custom:${field.id}`,
        header,
        category: 'custom' as const,
        defaultSelected: false,
        text: false,
      }
    })
  return [...BUILTIN_COLUMNS, ...custom]
}

export function defaultExportColumnIds(columns: readonly ExportColumn[]): string[] {
  return columns.filter((column) => column.defaultSelected).map((column) => column.id)
}

export function orderedExportColumns(
  columns: readonly ExportColumn[],
  selectedIds: readonly string[],
): ExportColumn[] {
  const selected = new Set(selectedIds)
  return columns.filter((column) => selected.has(column.id))
}

export function categorySelectionState(
  columns: readonly ExportColumn[],
  selectedIds: readonly string[],
  category: ExportColumnCategory,
): 'all' | 'some' | 'none' {
  const inCategory = columns.filter((column) => column.category === category)
  const selected = inCategory.filter((column) => selectedIds.includes(column.id)).length
  if (selected === 0) return 'none'
  if (selected === inCategory.length) return 'all'
  return 'some'
}

export function toggleCategorySelection(
  columns: readonly ExportColumn[],
  selectedIds: readonly string[],
  category: ExportColumnCategory,
): string[] {
  const state = categorySelectionState(columns, selectedIds, category)
  const categoryIds = new Set(
    columns.filter((column) => column.category === category).map((column) => column.id),
  )
  if (state === 'all') return selectedIds.filter((id) => !categoryIds.has(id))
  return [...new Set([...selectedIds, ...categoryIds])]
}
