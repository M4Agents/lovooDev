import { describe, expect, it } from 'vitest'
import { buildExportColumns, orderedExportColumns } from '../exportColumns'
import { buildCsvContent, buildExportFilename, buildXlsxBlob } from '../exportFiles'
import { projectExportRow } from '../exportProjection'
import type { ExportLeadPageRow } from '../exportColumns'

const columns = orderedExportColumns(
  buildExportColumns([]),
  ['name', 'phone', 'company_cnpj', 'company_cep', 'company_cidade'],
)

const lead: ExportLeadPageRow = {
  id: 1,
  created_at: '2026-12-16T15:04:05.000Z',
  updated_at: null,
  has_more: false,
  name: '=CMD()\nSão Paulo',
  phone: '011999999999',
  email: null,
  interest: null,
  status: null,
  origin: null,
  responsible_user_id: null,
  tags: null,
  company_name: null,
  company_cnpj: '01234567000199',
  company_razao_social: null,
  company_telefone: null,
  company_email: null,
  company_site: null,
  company_cep: '01310100',
  company_endereco: null,
  company_cidade: 'São Paulo; Centro',
  company_estado: null,
  utm_source: null,
  utm_medium: null,
  campanha: null,
  conjunto_anuncio: null,
  anuncio: null,
  is_over_plan: false,
  custom_values: {},
}

describe('arquivos gerados da exportação', () => {
  const cells = [projectExportRow(lead, columns, {})]

  it('nomeia uma parte sem sufixo e várias partes com o total real', () => {
    const exportedAt = new Date(2026, 11, 16)
    expect(buildExportFilename({
      companyName: 'M4 Digital',
      exportedAt,
      format: 'xlsx',
      partIndex: 1,
      partCount: 1,
    })).toBe('Lovoo_Leads_M4-Digital_2026-12-16.xlsx')
    expect(buildExportFilename({
      companyName: 'M4 Digital',
      exportedAt,
      format: 'xlsx',
      partIndex: 2,
      partCount: 3,
    })).toBe('Lovoo_Leads_M4-Digital_2026-12-16_Parte-02-de-03.xlsx')
  })

  it('gera CSV com BOM, ponto e vírgula e proteção de fórmula', () => {
    const csv = buildCsvContent(columns, cells)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('São Paulo')
    expect(csv).toContain('"\'011999999999"')
    expect(csv).toContain('"\'01234567000199"')
    expect(csv).toContain('"\'01310100"')
    expect(csv).toContain('"\'=CMD()')
    expect(csv).toContain('São Paulo; Centro')
    expect(csv.split(';').length).toBeGreaterThan(4)
  })

  it('gera Excel com telefone, CNPJ e CEP em texto e fórmula neutralizada', async () => {
    const blob = await buildXlsxBlob(columns, cells)
    const XLSX = await import('xlsx')
    const book = XLSX.read(await blob.arrayBuffer(), { type: 'array' })
    const sheet = book.Sheets.Leads
    const rows = XLSX.utils.sheet_to_json<(string | number)[]>(sheet, { header: 1, raw: true })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual(['Nome', 'Telefone', 'CNPJ', 'CEP', 'Cidade'])
    expect(rows[1]?.[1]).toBe('011999999999')
    expect(rows[1]?.[2]).toBe('01234567000199')
    expect(rows[1]?.[3]).toBe('01310100')
    expect(String(rows[1]?.[0])).toContain('São Paulo')
    expect(String(rows[1]?.[0]).startsWith("'")).toBe(true)
    const phone = sheet?.B2
    expect(phone?.t).toBe('s')
    expect(phone?.v).toBe('011999999999')
  })

  it('recusa célula maior que o limite do Excel', async () => {
    await expect(buildXlsxBlob(columns, [['x'.repeat(32_768), '', '', '', '']]))
      .rejects.toThrow('32.767')
  })
})
