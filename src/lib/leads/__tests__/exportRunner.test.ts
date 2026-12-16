import { describe, expect, it } from 'vitest'
import { buildExportColumns } from '../exportColumns'
import type { ExportLeadPageRow } from '../exportColumns'
import { ExportCancelledError, ExportIntegrityError, runLeadExport } from '../exportRunner'

const columns = buildExportColumns([{ id: 'late-field', field_label: 'Campo tardio', numeric_id: 1 }])
const selected = ['id', 'name', 'custom:late-field']

function lead(id: number, createdAt: string, hasMore: boolean): ExportLeadPageRow {
  return {
    id,
    created_at: createdAt,
    updated_at: null,
    has_more: hasMore,
    name: `Lead ${id}`,
    phone: null,
    email: null,
    interest: null,
    status: 'novo',
    origin: 'manual',
    responsible_user_id: null,
    tags: '',
    company_name: null,
    company_cnpj: null,
    company_razao_social: null,
    company_telefone: null,
    company_email: null,
    company_site: null,
    company_cep: null,
    company_endereco: null,
    company_cidade: null,
    company_estado: null,
    utm_source: null,
    utm_medium: null,
    campanha: null,
    conjunto_anuncio: null,
    anuncio: null,
    is_over_plan: false,
    custom_values: id === 1 ? { 'late-field': 'no último' } : {},
  }
}

function pager(total: number, pageSize = 500) {
  const stamps: string[] = []
  const rows = Array.from({ length: total }, (_, index) => {
    const id = total - index
    const stamp = new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString()
    stamps.push(stamp)
    return lead(id, stamp, false)
  })
  return async (cursor: { createdAt: string; id: number } | null) => {
    const start = cursor
      ? rows.findIndex((item) => item.created_at === cursor.createdAt && item.id === cursor.id) + 1
      : 0
    const page = rows.slice(start, start + pageSize)
    const hasMore = start + page.length < rows.length
    return page.map((item) => ({ ...item, has_more: hasMore }))
  }
}

async function exportTotal(total: number, pageSize = 500) {
  const seenCursors: Array<string | null> = []
  const fetchPage = pager(total, pageSize)
  const parts = await runLeadExport({
    total,
    asOf: '2026-12-16T18:00:00.123456+00:00',
    columns,
    selectedColumnIds: selected,
    responsibleNames: {},
    companyName: 'M4 Digital',
    exportedAt: new Date(2026, 11, 16),
    format: 'csv',
    signal: new AbortController().signal,
    partMaxRows: 20_000,
    fetchPage: async (cursor, asOf) => {
      expect(asOf).toBe('2026-12-16T18:00:00.123456+00:00')
      seenCursors.push(cursor ? `${cursor.createdAt}|${cursor.id}` : null)
      return fetchPage(cursor)
    },
    writePart: (selectedColumns, rows) => new Blob([`${selectedColumns.length}:${rows.length}`]),
  })
  return { parts, seenCursors }
}

describe('execução simulada da exportação', () => {
  it.each([
    [0, 0],
    [1, 1],
    [999, 1],
    [1000, 1],
    [1001, 1],
    [5000, 1],
    [10000, 1],
    [20000, 1],
    [20001, 2],
    [25000, 2],
    [50000, 3],
    [100000, 5],
  ])('exporta %i leads em %i arquivo(s)', async (total, files) => {
    const { parts } = await exportTotal(total)
    expect(parts).toHaveLength(files)
    expect(parts.reduce((sum, part) => sum + part.rowCount, 0)).toBe(total)
    if (files === 1 && total > 0) expect(parts[0]?.filename.endsWith('.csv')).toBe(true)
    if (files > 1) expect(parts[0]?.filename).toContain(`Parte-01-de-0${files}`)
  }, 30_000)

  it.each([
    ['csv' as const, 20_000, 1],
    ['csv' as const, 20_001, 2],
    ['csv' as const, 100_000, 5],
    ['xlsx' as const, 5_000, 1],
    ['xlsx' as const, 5_001, 2],
    ['xlsx' as const, 20_000, 4],
    ['xlsx' as const, 100_000, 20],
  ])('%s com %i leads gera %i arquivo(s) e preserva todas as linhas', async (format, total, files) => {
    const parts = await runLeadExport({
      total,
      asOf: '2026-12-16T18:00:00.123456+00:00',
      columns,
      selectedColumnIds: selected,
      responsibleNames: {},
      companyName: 'M4 Digital',
      exportedAt: new Date(2026, 11, 16),
      format,
      signal: new AbortController().signal,
      fetchPage: pager(total),
      writePart: (_columns, rows) => new Blob([String(rows.length)]),
    })
    expect(parts).toHaveLength(files)
    expect(parts.reduce((sum, part) => sum + part.rowCount, 0)).toBe(total)
    expect(parts.every((part) => part.rowCount <= (format === 'xlsx' ? 5_000 : 20_000))).toBe(true)
    const extension = format === 'xlsx' ? '.xlsx' : '.csv'
    expect(parts.every((part) => part.filename.endsWith(extension))).toBe(true)
  }, 30_000)

  it('continua quando um lote vem menor que 500 e has_more é verdadeiro', async () => {
    const rows = Array.from({ length: 600 }, (_, index) => lead(600 - index, new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(), false))
    const parts = await runLeadExport({
      total: 600,
      asOf: '2026-12-16T00:00:00.000000Z',
      columns,
      selectedColumnIds: ['id'],
      responsibleNames: {},
      companyName: 'Empresa',
      exportedAt: new Date(2026, 11, 16),
      format: 'csv',
      signal: new AbortController().signal,
      fetchPage: async (cursor) => {
        const start = cursor ? rows.findIndex((item) => item.id === cursor.id) + 1 : 0
        const size = start === 0 ? 100 : 500
        const page = rows.slice(start, start + size)
        const hasMore = start + page.length < rows.length
        return page.map((item) => ({ ...item, has_more: hasMore }))
      },
      writePart: (_columns, pageRows) => new Blob([String(pageRows.length)]),
    })
    expect(parts.reduce((sum, part) => sum + part.rowCount, 0)).toBe(600)
  })

  it('preserva o cursor exatamente como veio do banco', async () => {
    const stamp = '2026-12-16T15:04:05.123456+00:00'
    const cursors: Array<{ createdAt: string; id: number } | null> = []
    await runLeadExport({
      total: 2,
      asOf: stamp,
      columns,
      selectedColumnIds: ['id'],
      responsibleNames: {},
      companyName: 'Empresa',
      exportedAt: new Date(2026, 11, 16),
      format: 'csv',
      signal: new AbortController().signal,
      fetchPage: async (cursor) => {
        cursors.push(cursor)
        if (!cursor) return [lead(2, stamp, true)]
        return [lead(1, stamp, false)]
      },
      writePart: () => new Blob(['ok']),
    })
    expect(cursors[1]).toEqual({ createdAt: stamp, id: 2 })
  })

  it('interrompe cursor repetido, id duplicado, lote vazio e divergência', async () => {
    const base = {
      total: 2,
      asOf: '2026-12-16T00:00:00.000000Z',
      columns,
      selectedColumnIds: ['id'],
      responsibleNames: {},
      companyName: 'Empresa',
      exportedAt: new Date(2026, 11, 16),
      format: 'csv' as const,
      signal: new AbortController().signal,
      writePart: () => new Blob(['x']),
    }
    const same = lead(1, '2026-12-16T00:00:00.000000Z', true)
    await expect(runLeadExport({
      ...base,
      fetchPage: async () => [same],
    })).rejects.toBeInstanceOf(ExportIntegrityError)

    await expect(runLeadExport({
      ...base,
      total: 3,
      fetchPage: async (cursor) => cursor
        ? [lead(2, '2026-12-16T00:00:01.000000Z', true)]
        : [lead(2, '2026-12-16T00:00:01.000000Z', true), lead(1, '2026-12-16T00:00:00.000000Z', true)],
    })).rejects.toThrow('mais de uma vez')

    await expect(runLeadExport({
      ...base,
      fetchPage: async (cursor) => cursor ? [] : [lead(2, '2026-12-16T00:00:01.000000Z', true)],
    })).rejects.toThrow('lote veio vazio')

    await expect(runLeadExport({
      ...base,
      total: 3,
      fetchPage: async () => [lead(2, '2026-12-16T00:00:01.000000Z', false), lead(1, '2026-12-16T00:00:00.000000Z', false)],
    })).rejects.toThrow('não confere')
  })

  it('não devolve arquivo depois do cancelamento', async () => {
    const controller = new AbortController()
    await expect(runLeadExport({
      total: 2,
      asOf: '2026-12-16T00:00:00.000000Z',
      columns,
      selectedColumnIds: ['id'],
      responsibleNames: {},
      companyName: 'Empresa',
      exportedAt: new Date(2026, 11, 16),
      format: 'csv',
      signal: controller.signal,
      fetchPage: async (cursor) => {
        if (cursor) controller.abort()
        return [lead(cursor ? 1 : 2, '2026-12-16T00:00:01.000000Z', true)]
      },
      writePart: () => new Blob(['x']),
    })).rejects.toBeInstanceOf(ExportCancelledError)
  })

  it('não entrega a parte já montada quando a geração seguinte falha', async () => {
    let calls = 0
    await expect(runLeadExport({
      total: 2,
      asOf: '2026-12-16T00:00:00.000000Z',
      columns,
      selectedColumnIds: ['id'],
      responsibleNames: {},
      companyName: 'Empresa',
      exportedAt: new Date(2026, 11, 16),
      format: 'csv',
      signal: new AbortController().signal,
      partMaxRows: 1,
      fetchPage: async () => [lead(2, '2026-12-16T00:00:01.000000Z', false), lead(1, '2026-12-16T00:00:00.000000Z', false)],
      writePart: () => {
        calls += 1
        if (calls === 2) throw new Error('falha intermediária')
        return new Blob(['primeira'])
      },
    })).rejects.toThrow('falha intermediária')
  })
})
