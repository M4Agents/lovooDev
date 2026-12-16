import { describe, expect, it } from 'vitest'
import { exportLeadsDeniedByStoredPermission } from '../exportAccess'
import {
  buildExportColumns,
  defaultExportColumnIds,
  orderedExportColumns,
  toggleCategorySelection,
} from '../exportColumns'
import type { ExportLeadPageRow } from '../exportColumns'
import { projectExportRow } from '../exportProjection'

function row(overrides: Partial<ExportLeadPageRow> = {}): ExportLeadPageRow {
  return {
    id: 7,
    created_at: '2026-12-16T15:04:05.123Z',
    updated_at: null,
    has_more: false,
    name: 'Ana',
    phone: '011999999999',
    email: 'ana@example.com',
    interest: null,
    status: 'novo',
    origin: 'whatsapp',
    responsible_user_id: 'user-1',
    tags: 'Cliente, Interessado',
    company_name: 'M4',
    company_cnpj: '01234567000199',
    company_razao_social: 'M4 Digital Ltda',
    company_telefone: '01133334444',
    company_email: 'financeiro@m4.example',
    company_site: 'https://m4.example',
    company_cep: '01310100',
    company_endereco: 'Rua A',
    company_cidade: 'São Paulo',
    company_estado: 'SP',
    utm_source: 'google',
    utm_medium: 'cpc',
    campanha: 'campanha-a',
    conjunto_anuncio: 'conteudo-a',
    anuncio: 'termo-a',
    is_over_plan: false,
    custom_values: {},
    ...overrides,
  }
}

describe('colunas da exportação', () => {
  const columns = buildExportColumns([
    { id: 'field-b', field_label: 'Observação interna', numeric_id: 2 },
    { id: 'field-a', field_label: 'Origem extra', numeric_id: 1 },
    { id: 'field-a', field_label: 'Duplicado', numeric_id: 9 },
  ])

  it('não oferece setor e mantém a ordem padrão', () => {
    expect(columns.map((column) => column.header)).not.toContain('Setor')
    expect(defaultExportColumnIds(columns)).toEqual([
      'id', 'name', 'phone', 'email', 'status', 'origin', 'responsible', 'tags', 'created_at', 'company_name',
    ])
    expect(columns.filter((column) => column.category === 'custom').map((column) => column.id)).toEqual([
      'custom:field-a',
      'custom:field-b',
    ])
  })

  it('seleciona, limpa e restaura sem depender da ordem dos cliques', () => {
    const cleared = orderedExportColumns(columns, [])
    expect(cleared).toHaveLength(0)
    const customFirst = orderedExportColumns(columns, ['custom:field-b', 'name', 'id'])
    expect(customFirst.map((column) => column.id)).toEqual(['id', 'name', 'custom:field-b'])
    const restored = defaultExportColumnIds(columns)
    expect(restored).toContain('phone')
    const companyIds = columns.filter((column) => column.category === 'company').map((column) => column.id)
    expect(toggleCategorySelection(columns, companyIds, 'company')).not.toContain('company_name')
  })

  it('corrige os campos empresariais e preserva um nome legado só quando o atual está vazio', () => {
    const selected = orderedExportColumns(columns, [
      'company_razao_social', 'company_telefone', 'company_site', 'company_endereco', 'company_cidade', 'company_estado',
    ])
    expect(projectExportRow(row(), selected, {})).toEqual([
      'M4 Digital Ltda', '01133334444', 'https://m4.example', 'Rua A', 'São Paulo', 'SP',
    ])
    expect(projectExportRow(row({
      company_razao_social: '',
      company_telefone: null,
      company_site: null,
      company_endereco: null,
      company_cidade: null,
      company_estado: null,
      company_legal_name: 'Razão antiga',
      company_phone: '01122223333',
      company_website: 'https://antiga.example',
      company_address: 'Rua antiga',
      company_city: 'Curitiba',
      company_state: 'PR',
    }), selected, {})).toEqual([
      'Razão antiga', '01122223333', 'https://antiga.example', 'Rua antiga', 'Curitiba', 'PR',
    ])
  })

  it('não deixa a seleção contornar o plano e lê UTM das colunas do lead', () => {
    const selected = orderedExportColumns(columns, [
      'phone', 'email', 'company_cnpj', 'company_telefone', 'company_email', 'company_name', 'utm_campaign', 'utm_content', 'utm_term',
    ])
    expect(projectExportRow(row({ is_over_plan: true }), selected, {})).toEqual([
      '', '', 'M4', '', '', '', 'campanha-a', 'conteudo-a', 'termo-a',
    ])
  })

  it('preenche campo personalizado ausente nas primeiras linhas', () => {
    const selected = orderedExportColumns(columns, ['custom:field-b'])
    expect(projectExportRow(row(), selected, {})).toEqual([''])
    expect(projectExportRow(row({ custom_values: { 'field-b': 'só no fim' } }), selected, {})).toEqual(['só no fim'])
  })

  it('diferencia lead sem responsável de responsável fora da lista ativa', () => {
    const selected = orderedExportColumns(columns, ['responsible'])
    expect(projectExportRow(row({ responsible_user_id: null }), selected, {})).toEqual([''])
    expect(projectExportRow(row(), selected, { 'user-1': 'João' })).toEqual(['João'])
    expect(projectExportRow(row(), selected, {})).toEqual(['Responsável indisponível'])
  })

  it('trata a permissão armazenada sem bloquear chave ausente', () => {
    expect(exportLeadsDeniedByStoredPermission(undefined)).toBe(false)
    expect(exportLeadsDeniedByStoredPermission(null)).toBe(false)
    expect(exportLeadsDeniedByStoredPermission({})).toBe(false)
    expect(exportLeadsDeniedByStoredPermission({ export_leads: true })).toBe(false)
    expect(exportLeadsDeniedByStoredPermission({ export_leads: false })).toBe(true)
  })
})
