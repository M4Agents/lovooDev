import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const exportSql = readFileSync(
  new URL('../../../../supabase/migrations/20261216211354_add_lead_export_v2.sql', import.meta.url),
  'utf8',
)

const PAGE_COLUMNS = [
  ['id', 'integer'],
  ['created_at', 'timestamptz'],
  ['updated_at', 'timestamptz'],
  ['has_more', 'boolean'],
  ['name', 'text'],
  ['phone', 'text'],
  ['email', 'text'],
  ['interest', 'text'],
  ['status', 'text'],
  ['origin', 'text'],
  ['responsible_user_id', 'uuid'],
  ['tags', 'text'],
  ['company_name', 'text'],
  ['company_cnpj', 'text'],
  ['company_razao_social', 'text'],
  ['company_telefone', 'text'],
  ['company_email', 'text'],
  ['company_site', 'text'],
  ['company_cep', 'text'],
  ['company_endereco', 'text'],
  ['company_cidade', 'text'],
  ['company_estado', 'text'],
  ['utm_source', 'text'],
  ['utm_medium', 'text'],
  ['campanha', 'text'],
  ['conjunto_anuncio', 'text'],
  ['anuncio', 'text'],
  ['is_over_plan', 'boolean'],
  ['custom_values', 'jsonb'],
] as const

function splitSqlList(body: string): string[] {
  const items: string[] = []
  let current = ''
  let depth = 0
  for (const char of body) {
    if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    if (char === ',' && depth === 0) {
      items.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  if (current.trim()) items.push(current.trim())
  return items
}

function pageFunction(): string {
  const start = exportSql.indexOf('CREATE OR REPLACE FUNCTION public.export_leads_page_v2')
  const end = exportSql.indexOf('COMMENT ON FUNCTION public.export_leads_count_v2')
  return exportSql.slice(start, end)
}

function returnedNames(selectList: string): string[] {
  return splitSqlList(selectList).map((item) => {
    if (item.startsWith('EXISTS')) return 'has_more'
    const named = item.match(/AS\s+([a-z_]+)\s*$/i)
    if (named) return named[1]
    const dotted = item.match(/\.([a-z_]+)$/i)
    if (dotted) return dotted[1]
    return item
  })
}

describe('contrato SQL da exportação', () => {
  it('devolve company_name na mesma posição declarada', () => {
    const source = pageFunction()
    const declared = splitSqlList(source.match(/RETURNS TABLE \(([\s\S]*?)\)\s*LANGUAGE/)?.[1] ?? '')
      .map((item) => item.split(/\s+/))
    const selectStart = source.lastIndexOf('SELECT\n    numbered.id')
    const selectEnd = source.lastIndexOf('\n  FROM numbered\n')
    const selectList = source.slice(selectStart + 'SELECT'.length, selectEnd)
    const returned = returnedNames(selectList)

    expect(declared.map(([name, type]) => [name, type])).toEqual(PAGE_COLUMNS.map(([name, type]) => [name, type]))
    expect(returned).toEqual(PAGE_COLUMNS.map(([name]) => name))
    expect(returned[12]).toBe('company_name')
    expect(returned[13]).toBe('company_cnpj')
  })

  it('restringe campo personalizado à empresa do lead e converte os varchar de UTM', () => {
    expect(exportSql).toContain('field.company_id = lead.company_id')
    expect(exportSql).toContain('lead.utm_source::text')
    expect(exportSql).toContain('lead.utm_medium::text')
    expect(exportSql).toContain('GRANT EXECUTE ON FUNCTION public.export_leads_page_v2(')
    expect(exportSql).toContain('integer, integer, boolean, boolean')
  })
})
