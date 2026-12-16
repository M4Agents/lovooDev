import {
  EXPORT_PAGE_SIZE,
  EXPORT_PART_MAX_CHARS,
  exportPartMaxRows,
  orderedExportColumns,
  type ExportColumn,
  type ExportLeadPageRow,
} from './exportColumns'
import { projectExportRow } from './exportProjection'
import { buildCsvBlob, buildExportFilename, buildXlsxBlob } from './exportFiles'
import { ExportCancelledError, ExportIntegrityError, isRequestAbort } from './exportErrors'

export { ExportCancelledError, ExportIntegrityError }

export interface ExportProgress {
  phase: 'preparing' | 'reading' | 'writing'
  processed: number
  total: number
  part: number
}

export interface ExportPartFile {
  filename: string
  blob: Blob
  rowCount: number
}

export interface RunLeadExportInput {
  total: number
  asOf: string
  columns: readonly ExportColumn[]
  selectedColumnIds: readonly string[]
  responsibleNames: Readonly<Record<string, string>>
  companyName: string
  exportedAt: Date
  format: 'csv' | 'xlsx'
  signal: AbortSignal
  fetchPage: (
    cursor: { createdAt: string; id: number } | null,
    asOf: string,
  ) => Promise<ExportLeadPageRow[]>
  onProgress?: (progress: ExportProgress) => void
  partMaxRows?: number
  partMaxChars?: number
  writePart?: (
    columns: readonly ExportColumn[],
    rows: readonly (readonly string[])[],
  ) => Blob | Promise<Blob>
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new ExportCancelledError()
}

async function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  throwIfAborted(signal)
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new ExportCancelledError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) reject(new ExportCancelledError())
        else resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(signal.aborted || isRequestAbort(error) ? new ExportCancelledError() : error)
      },
    )
  })
}

export async function runLeadExport(input: RunLeadExportInput): Promise<ExportPartFile[]> {
  throwIfAborted(input.signal)
  const columns = orderedExportColumns(input.columns, input.selectedColumnIds)
  if (columns.length === 0) {
    throw new ExportIntegrityError('Selecione ao menos uma coluna.')
  }
  if (!input.asOf) {
    throw new ExportIntegrityError('A exportação não recebeu o instante de referência.')
  }
  if (input.total === 0) return []

  const partMaxRows = input.partMaxRows ?? exportPartMaxRows(input.format)
  const partMaxChars = input.partMaxChars ?? EXPORT_PART_MAX_CHARS
  const writePart = input.writePart ?? ((selected, rows) => (
    input.format === 'csv' ? buildCsvBlob(selected, rows) : buildXlsxBlob(selected, rows)
  ))
  const seen = new Set<number>()
  const partRowCounts: number[] = []
  const blobs: Blob[] = []
  let partRows: string[][] = []
  let partChars = 0
  let processed = 0
  let cursor: { createdAt: string; id: number } | null = null
  let iterations = 0

  const flush = async () => {
    if (partRows.length === 0) return
    input.onProgress?.({
      phase: 'writing',
      processed,
      total: input.total,
      part: blobs.length + 1,
    })
    const blob = await writePart(columns, partRows)
    blobs.push(blob)
    partRowCounts.push(partRows.length)
    partRows = []
    partChars = 0
  }

  while (processed < input.total) {
    throwIfAborted(input.signal)
    iterations += 1
    if (iterations > input.total + 1) {
      throw new ExportIntegrityError('A exportação foi interrompida porque o lote não avançou.')
    }
    const page = await withAbort(input.fetchPage(cursor, input.asOf), input.signal)
    if (page.length === 0) {
      throw new ExportIntegrityError('A exportação foi interrompida porque um lote veio vazio antes do fim.')
    }
    if (page.length > EXPORT_PAGE_SIZE) {
      throw new ExportIntegrityError('A exportação foi interrompida porque a resposta do servidor veio inconsistente.')
    }
    const hasMore = page[page.length - 1]?.has_more
    if (page.some((row) => row.has_more !== hasMore)) {
      throw new ExportIntegrityError('A exportação foi interrompida porque a resposta do servidor veio inconsistente.')
    }
    if (cursor && page[0]?.created_at === cursor.createdAt && page[0]?.id === cursor.id) {
      throw new ExportIntegrityError('A exportação foi interrompida porque o lote não avançou.')
    }

    for (const row of page) {
      if (seen.has(row.id)) {
        throw new ExportIntegrityError('A exportação foi interrompida porque um lead apareceu mais de uma vez.')
      }
      seen.add(row.id)
      const cells = projectExportRow(row, columns, input.responsibleNames)
      const weight = cells.reduce((sum, cell) => sum + cell.length, 0)
      if (partRows.length > 0 && (partRows.length >= partMaxRows || partChars + weight > partMaxChars)) {
        await flush()
      }
      partRows.push(cells)
      partChars += weight
      processed += 1
      if (processed > input.total) {
        throw new ExportIntegrityError('A exportação foi interrompida porque a quantidade lida não confere com a contagem inicial.')
      }
    }

    const last = page[page.length - 1]
    if (!last || (cursor && last.created_at === cursor.createdAt && last.id === cursor.id)) {
      throw new ExportIntegrityError('A exportação foi interrompida porque o lote não avançou.')
    }
    cursor = { createdAt: last.created_at, id: last.id }
    input.onProgress?.({
      phase: 'reading',
      processed,
      total: input.total,
      part: blobs.length + (partRows.length > 0 ? 1 : 0),
    })
    if (!hasMore) break
    if (processed >= input.total) {
      throw new ExportIntegrityError('A exportação foi interrompida porque a quantidade lida não confere com a contagem inicial.')
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  if (processed !== input.total || seen.size !== processed) {
    throw new ExportIntegrityError('A exportação foi interrompida porque a quantidade lida não confere com a contagem inicial.')
  }
  await flush()
  const written = partRowCounts.reduce((sum, count) => sum + count, 0)
  if (written !== input.total || blobs.length !== partRowCounts.length) {
    throw new ExportIntegrityError('A exportação foi interrompida porque a quantidade lida não confere com a contagem inicial.')
  }

  return blobs.map((blob, index) => ({
    blob,
    rowCount: partRowCounts[index] ?? 0,
    filename: buildExportFilename({
      companyName: input.companyName,
      exportedAt: input.exportedAt,
      format: input.format,
      partIndex: index + 1,
      partCount: blobs.length,
    }),
  }))
}
