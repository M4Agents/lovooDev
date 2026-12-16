import { EXCEL_CELL_LIMIT, type ExportColumn } from './exportColumns'

const FORMULA_PREFIX = /^[=+\-@\t\r]/

export function exportCompanySlug(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'Empresa'
}

export function exportDateStamp(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function buildExportFilename(input: {
  companyName: string
  exportedAt: Date
  format: 'csv' | 'xlsx'
  partIndex: number
  partCount: number
}): string {
  const slug = exportCompanySlug(input.companyName)
  const stamp = exportDateStamp(input.exportedAt)
  const extension = input.format === 'csv' ? 'csv' : 'xlsx'
  const base = `Lovoo_Leads_${slug}_${stamp}`
  if (input.partCount <= 1) return `${base}.${extension}`
  const width = Math.max(2, String(input.partCount).length)
  const part = String(input.partIndex).padStart(width, '0')
  const total = String(input.partCount).padStart(width, '0')
  return `${base}_Parte-${part}-de-${total}.${extension}`
}

function guardFormula(value: string): string {
  return FORMULA_PREFIX.test(value) ? `'${value}` : value
}

export function buildCsvContent(
  columns: readonly ExportColumn[],
  rows: readonly (readonly string[])[],
): string {
  const header = columns.map((column) => csvCell(column.header, false)).join(';')
  const body = rows.map((row) => row.map((value, index) => csvCell(value, columns[index]?.text === true)).join(';'))
  return `\uFEFF${[header, ...body].join('\r\n')}`
}

function csvCell(value: string, forceText: boolean): string {
  let text = value ?? ''
  if (forceText && text !== '') text = `'${text}`
  else text = guardFormula(text)
  return `"${text.replace(/"/g, '""')}"`
}

export function buildCsvBlob(
  columns: readonly ExportColumn[],
  rows: readonly (readonly string[])[],
): Blob {
  return new Blob([buildCsvContent(columns, rows)], { type: 'text/csv;charset=utf-8' })
}

export async function buildXlsxBlob(
  columns: readonly ExportColumn[],
  rows: readonly (readonly string[])[],
): Promise<Blob> {
  for (const row of rows) {
    for (const value of row) {
      if (value.length > EXCEL_CELL_LIMIT) {
        throw new Error('Uma célula excede o limite de 32.767 caracteres do Excel.')
      }
    }
  }
  const XLSX = await import('xlsx')
  const sheet = XLSX.utils.aoa_to_sheet([
    columns.map((column) => column.header),
    ...rows.map((row) => [...row]),
  ])
  rows.forEach((row, rowIndex) => {
    row.forEach((value, columnIndex) => {
      const textColumn = columns[columnIndex]?.text === true
      const risky = FORMULA_PREFIX.test(value)
      if (!textColumn && !risky) return
      if (value === '') return
      const address = XLSX.utils.encode_cell({ r: rowIndex + 1, c: columnIndex })
      const cell = sheet[address]
      if (!cell) return
      cell.t = 's'
      cell.v = risky ? `'${value}` : value
      cell.z = '@'
      delete cell.w
    })
  })
  sheet['!cols'] = columns.map((column) => ({
    wch: Math.min(40, Math.max(12, column.header.length + 2)),
  }))
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'Leads')
  const bytes = XLSX.write(book, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer
  return new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}

export function downloadExportBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  // A URL temporária sai depois do clique. O Blob permanece com quem chamou,
  // para o mesmo arquivo poder ser baixado outra vez sem nova consulta.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
