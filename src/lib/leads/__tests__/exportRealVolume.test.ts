import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import {
  buildExportColumns,
  defaultExportColumnIds,
  type ExportColumn,
  type ExportLeadPageRow,
} from '../exportColumns'
import { runLeadExport, type ExportPartFile } from '../exportRunner'

const VOLUMES = [1001, 5000, 10_000, 20_000, 20_001, 50_000, 100_000]
const RSS_SKIP_BYTES = 1_500 * 1024 * 1024
const HEAP_SKIP_BYTES = 700 * 1024 * 1024
const CUSTOM_A = '11111111-1111-4111-8111-111111111111'
const CUSTOM_B = '22222222-2222-4222-8222-222222222222'
const NOTE = 'Observação comercial com acentuação, tamanho representativo e ponto e vírgula; para medir o arquivo gerado.'

interface VolumeResult {
  volume: number
  profile: 'padrao' | 'ampliado'
  format: 'csv' | 'xlsx'
  status: 'medido' | 'ignorado'
  reason?: string
  milliseconds?: number
  files?: number
  bytes?: number
  rows?: number
  columns?: number
  peakRssMb?: number
  peakHeapMb?: number
  reread?: boolean
  firstId?: string
  lastId?: string
  duplicateIds?: number
  headersConsistent?: boolean | null
}

const results: VolumeResult[] = []

function mb(bytes: number): number {
  return Math.round(bytes / (1024 * 1024))
}

function stamp(id: number): string {
  return `2026-06-01T12:00:00.${String(id).padStart(6, '0')}+00:00`
}

function syntheticPage(
  total: number,
  cursor: { createdAt: string; id: number } | null,
  profile: 'padrao' | 'ampliado',
): ExportLeadPageRow[] {
  const start = cursor ? cursor.id - 1 : total
  const ids: number[] = []
  for (let id = start; id >= 1 && ids.length < 500; id -= 1) ids.push(id)
  const last = ids[ids.length - 1] ?? 1
  return ids.map((id) => ({
    id,
    created_at: stamp(id),
    updated_at: stamp(id),
    has_more: last > 1,
    name: `Lead ${id}`,
    phone: `119${String(id).padStart(8, '0')}`,
    email: `lead${id}@example.test`,
    interest: profile === 'ampliado' ? NOTE : null,
    status: 'novo',
    origin: 'manual',
    responsible_user_id: '33333333-3333-4333-8333-333333333333',
    tags: 'Cliente, Prioridade',
    company_name: 'Empresa Sintética',
    company_cnpj: '12345678000199',
    company_razao_social: 'Empresa Sintética Ltda',
    company_telefone: '1133334444',
    company_email: 'contato@example.test',
    company_site: 'https://example.test',
    company_cep: '01310100',
    company_endereco: 'Rua Sintética, 100',
    company_cidade: 'São Paulo',
    company_estado: 'SP',
    utm_source: 'google',
    utm_medium: 'cpc',
    campanha: 'campanha-sintetica',
    conjunto_anuncio: 'conjunto-sintetico',
    anuncio: 'anuncio-sintetico',
    is_over_plan: false,
    custom_values: profile === 'ampliado'
      ? { [CUSTOM_A]: NOTE, [CUSTOM_B]: `complemento ${id}` }
      : {},
  }))
}

function parseCsv(content: string): string[][] {
  const text = content.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        cell += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === ';') {
      row.push(cell)
      cell = ''
    } else if (char === '\n') {
      row.push(cell.endsWith('\r') ? cell.slice(0, -1) : cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += char
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

async function readMatrix(file: ExportPartFile, format: 'csv' | 'xlsx'): Promise<string[][]> {
  if (format === 'csv') return parseCsv(await file.blob.text())
  const book = XLSX.read(await file.blob.arrayBuffer(), { type: 'array' })
  const sheet = book.Sheets[book.SheetNames[0] ?? '']
  if (!sheet) return []
  return (XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false }) as unknown[][]).map((line) =>
    line.map((value) => (value == null ? '' : String(value))),
  )
}

async function measure(
  volume: number,
  profile: 'padrao' | 'ampliado',
  format: 'csv' | 'xlsx',
  columns: ExportColumn[],
  selectedIds: string[],
): Promise<void> {
  const gc = (globalThis as { gc?: () => void }).gc
  gc?.()
  const before = process.memoryUsage()
  if (before.rss > RSS_SKIP_BYTES || before.heapUsed > HEAP_SKIP_BYTES) {
    const skipped: VolumeResult = {
      volume,
      profile,
      format,
      status: 'ignorado',
      reason: `Antes do caso, RSS ${mb(before.rss)} MB e heap ${mb(before.heapUsed)} MB`,
    }
    results.push(skipped)
    console.log(`EXPORT_VOLUME_CASE ${JSON.stringify(skipped)}`)
    return
  }

  let peakRss = before.rss
  let peakHeap = process.memoryUsage().heapUsed
  const timer = setInterval(() => {
    const usage = process.memoryUsage()
    peakRss = Math.max(peakRss, usage.rss)
    peakHeap = Math.max(peakHeap, usage.heapUsed)
  }, 200)
  const started = performance.now()
  let files: ExportPartFile[] = []
  try {
    files = await runLeadExport({
      total: volume,
      asOf: '2026-06-02T00:00:00.000000+00:00',
      columns,
      selectedColumnIds: selectedIds,
      responsibleNames: { '33333333-3333-4333-8333-333333333333': 'Responsável Sintético' },
      companyName: 'Empresa Sintética',
      exportedAt: new Date(2026, 11, 16, 12, 0, 0),
      format,
      signal: new AbortController().signal,
      fetchPage: async (cursor) => syntheticPage(volume, cursor, profile),
    })
    const milliseconds = Math.round(performance.now() - started)
    const bytes = files.reduce((sum, file) => sum + file.blob.size, 0)
    const afterWrite = process.memoryUsage()
    const reread = volume <= 20_001 || afterWrite.heapUsed < 350 * 1024 * 1024
    let rows = 0
    let columnsCount = selectedIds.length
    let firstId = ''
    let lastId = ''
    let duplicateIds = 0
    let headersConsistent = true
    if (reread) {
      const seen = new Set<string>()
      const expectedHeader = columns.filter((column) => selectedIds.includes(column.id)).map((column) => column.header)
      for (const file of files) {
        const matrix = await readMatrix(file, format)
        const [header, ...body] = matrix
        if (!header || header.join('|') !== expectedHeader.join('|')) headersConsistent = false
        columnsCount = header?.length ?? 0
        for (const line of body) {
          const id = line[0] ?? ''
          if (seen.has(id)) duplicateIds += 1
          seen.add(id)
          if (!firstId) firstId = id
          lastId = id
          rows += 1
        }
      }
      expect(rows).toBe(volume)
      expect(duplicateIds).toBe(0)
      expect(headersConsistent).toBe(true)
      expect(firstId).toBe(String(volume))
      expect(lastId).toBe('1')
      expect(files.reduce((sum, file) => sum + file.rowCount, 0)).toBe(volume)
    }
    const measured: VolumeResult = {
      volume,
      profile,
      format,
      status: 'medido',
      milliseconds,
      files: files.length,
      bytes,
      rows: reread ? rows : files.reduce((sum, file) => sum + file.rowCount, 0),
      columns: columnsCount,
      peakRssMb: mb(peakRss),
      peakHeapMb: mb(peakHeap),
      reread,
      firstId,
      lastId,
      duplicateIds,
      headersConsistent: reread ? headersConsistent : null,
    }
    results.push(measured)
    console.log(`EXPORT_VOLUME_CASE ${JSON.stringify(measured)}`)
  } finally {
    clearInterval(timer)
    files = []
    gc?.()
  }
}

describe('geração real de arquivos sintéticos', () => {
  it('mede CSV e Excel sem gravar arquivos no projeto', async () => {
    const columns = buildExportColumns([
      { id: CUSTOM_A, field_label: 'Observação', numeric_id: 1 },
      { id: CUSTOM_B, field_label: 'Complemento', numeric_id: 2 },
    ])
    const standard = defaultExportColumnIds(columns)
    const expanded = columns.map((column) => column.id)
    const selectedFormat = process.env.EXPORT_VOLUME_FORMAT
    const selectedProfile = process.env.EXPORT_VOLUME_PROFILE
    const formats = (selectedFormat === 'csv' || selectedFormat === 'xlsx')
      ? [selectedFormat]
      : (['csv', 'xlsx'] as const)
    const profiles = (selectedProfile === 'padrao' || selectedProfile === 'ampliado')
      ? [selectedProfile]
      : (['padrao', 'ampliado'] as const)
    for (const format of formats) {
      for (const profile of profiles) {
        for (const volume of VOLUMES) {
          await measure(
            volume,
            profile,
            format,
            columns,
            profile === 'padrao' ? standard : expanded,
          )
        }
      }
    }
    const payload = {
      runtime: `node ${process.version}`,
      note: 'Medição no processo do Vitest. Não é consumo de um navegador.',
      results,
    }
    writeFileSync(join(tmpdir(), 'lovoo-export-volume.json'), JSON.stringify(payload, null, 2))
    console.log(`EXPORT_VOLUME ${JSON.stringify(payload)}`)
    expect(results.some((item) => item.status === 'medido' && item.volume === 1001)).toBe(true)
  }, 600_000)
})

afterAll(() => {
  console.log(`EXPORT_VOLUME_SUMMARY ${JSON.stringify(results)}`)
})
