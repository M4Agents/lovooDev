import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import {
  buildExportColumns,
  type ExportColumn,
  type ExportLeadPageRow,
} from '../exportColumns'
import { runLeadExport, type ExportPartFile } from '../exportRunner'

const enabled = process.env.EXPORT_EXCEL_AUDIT === '1'
const volume = Number(process.env.EXPORT_AUDIT_VOLUME ?? 20_000)
const partCap = Number(process.env.EXPORT_PART_CAP ?? 20_000)
const reread = process.env.EXPORT_AUDIT_REREAD === '1'
const CUSTOM_A = '11111111-1111-4111-8111-111111111111'
const CUSTOM_B = '22222222-2222-4222-8222-222222222222'
const NOTE = 'Observação comercial com acentuação, tamanho representativo e ponto e vírgula; para medir o arquivo gerado.'

function mb(bytes: number): number {
  return Math.round(bytes / (1024 * 1024))
}

function stamp(id: number): string {
  return `2026-06-01T12:00:00.${String(id).padStart(6, '0')}+00:00`
}

function page(total: number, cursor: { id: number } | null): ExportLeadPageRow[] {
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
    interest: NOTE,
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
    custom_values: { [CUSTOM_A]: NOTE, [CUSTOM_B]: `complemento ${id}` },
  }))
}

async function readPart(file: ExportPartFile): Promise<string[][]> {
  const book = XLSX.read(await file.blob.arrayBuffer(), { type: 'array' })
  const sheet = book.Sheets[book.SheetNames[0] ?? '']
  if (!sheet) return []
  return (XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false }) as unknown[][]).map((line) =>
    line.map((value) => (value == null ? '' : String(value))),
  )
}

describe.skipIf(!enabled)('auditoria de Excel ampliado', () => {
  it('mede o teto informado e, quando pedido, relê uma parte por vez', async () => {
    const columns: ExportColumn[] = buildExportColumns([
      { id: CUSTOM_A, field_label: 'Observação', numeric_id: 1 },
      { id: CUSTOM_B, field_label: 'Complemento', numeric_id: 2 },
    ])
    const selected = columns.map((column) => column.id)
    const gc = (globalThis as { gc?: () => void }).gc
    gc?.()
    let peakRss = process.memoryUsage().rss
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
        selectedColumnIds: selected,
        responsibleNames: { '33333333-3333-4333-8333-333333333333': 'Responsável Sintético' },
        companyName: 'Empresa Sintética',
        exportedAt: new Date(2026, 11, 16, 12, 0, 0),
        format: 'xlsx',
        signal: new AbortController().signal,
        partMaxRows: partCap,
        fetchPage: async (cursor) => page(volume, cursor),
      })
      const generationMs = Math.round(performance.now() - started)
      const bytes = files.reduce((sum, file) => sum + file.blob.size, 0)
      let rows = 0
      let duplicateIds = 0
      let headersConsistent = true
      let continuity = true
      let customOk = true
      let previousId = volume + 1
      const expectedHeader = columns.map((column) => column.header).join('|')
      const observationIndex = columns.findIndex((column) => column.header === 'Observação')
      const complementIndex = columns.findIndex((column) => column.header === 'Complemento')
      if (reread) {
        const seen = new Set<string>()
        for (const file of files) {
          const matrix = await readPart(file)
          const [header, ...body] = matrix
          if (!header || header.join('|') !== expectedHeader) headersConsistent = false
          for (const line of body) {
            const id = Number(line[0])
            const key = line[0] ?? ''
            if (seen.has(key)) duplicateIds += 1
            seen.add(key)
            if (id !== previousId - 1) continuity = false
            previousId = id
            if (line[observationIndex] !== NOTE || line[complementIndex] !== `complemento ${id}`) customOk = false
            rows += 1
          }
        }
        expect(rows).toBe(volume)
        expect(duplicateIds).toBe(0)
        expect(headersConsistent).toBe(true)
        expect(continuity).toBe(true)
        expect(customOk).toBe(true)
        expect(files.reduce((sum, file) => sum + file.rowCount, 0)).toBe(volume)
      }
      console.log(`EXCEL_AUDIT ${JSON.stringify({
        volume,
        partCap,
        reread,
        milliseconds: generationMs,
        files: files.length,
        bytes,
        blobMb: mb(bytes),
        peakHeapMb: mb(peakHeap),
        peakRssMb: mb(peakRss),
        rows: reread ? rows : files.reduce((sum, file) => sum + file.rowCount, 0),
        columns: columns.length,
        duplicateIds: reread ? duplicateIds : null,
        headersConsistent: reread ? headersConsistent : null,
        continuity: reread ? continuity : null,
        customOk: reread ? customOk : null,
      })}`)
      expect(files.reduce((sum, file) => sum + file.rowCount, 0)).toBe(volume)
    } finally {
      clearInterval(timer)
      files = []
      gc?.()
    }
  }, 300_000)
})
