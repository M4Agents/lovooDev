import { exportPartMaxRows } from '../../lib/leads/exportColumns'
import type { ExportPartFile, ExportProgress } from '../../lib/leads/exportRunner'
import { downloadExportBlob } from '../../lib/leads/exportFiles'

const numberFormat = new Intl.NumberFormat('pt-BR')

export type ExportScope = 'all' | 'filtered'
export type ExportPhase = 'setup' | 'running' | 'done' | 'empty' | 'cancelled' | 'error'

interface ScopeProps {
  scope: ExportScope | null
  allCount: number | null | undefined
  filteredCount: number
  filteredReady: boolean
  filtersActive: boolean
  listLoading: boolean
  listFailed: boolean
  onScope: (scope: ExportScope) => void
}

export function ExportScopeSection(props: ScopeProps) {
  const filteredDisabled = !props.filteredReady || props.filteredCount === 0
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium text-gray-800">Leads para exportação</legend>
      <ScopeOption
        checked={props.scope === 'all'}
        name="Todos os leads disponíveis"
        description="Exportar todos os leads que você possui permissão para visualizar e exportar nesta empresa."
        count={props.allCount}
        onSelect={() => props.onScope('all')}
      />
      {props.filtersActive && (
        <ScopeOption
          checked={props.scope === 'filtered'}
          disabled={filteredDisabled}
          name="Somente resultados filtrados"
          description={filteredDescription(props)}
          count={props.filteredReady ? props.filteredCount : undefined}
          onSelect={() => props.onScope('filtered')}
        />
      )}
    </fieldset>
  )
}

export function ExportFormatSection({
  format, count, onFormat,
}: {
  format: 'csv' | 'xlsx'
  count: number | null
  onFormat: (format: 'csv' | 'xlsx') => void
}) {
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium text-gray-800">Formato do arquivo</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormatOption current={format} value="xlsx" label="Excel (.xlsx)" onFormat={onFormat} />
        <FormatOption current={format} value="csv" label="CSV (.csv)" onFormat={onFormat} />
      </div>
      {count != null && count > exportPartMaxRows(format) && (
        <p className="text-sm text-gray-500">
          Este volume será dividido em partes de até {numberFormat.format(exportPartMaxRows(format))} leads.
          Cada parte tem o próprio botão de download e pode ser baixada de novo até o fechamento desta janela.
        </p>
      )}
    </fieldset>
  )
}

export function ExportProgressBody({
  phase, progress, percent, errorMessage, parts, countNotice, onRestart,
}: {
  phase: ExportPhase
  progress: ExportProgress
  percent: number
  errorMessage: string
  parts: readonly ExportPartFile[]
  countNotice?: string
  onRestart?: () => void
}) {
  if (phase === 'running') {
    return (
      <div className="space-y-3">
        <p className="text-sm text-gray-700">
          {progress.phase === 'preparing' || progress.total === 0
            ? 'Preparando sua exportação...'
            : progress.phase === 'writing'
              ? 'Gerando arquivo...'
              : `${numberFormat.format(progress.processed)} de ${numberFormat.format(progress.total)} leads processados`}
        </p>
        <div className="h-2 overflow-hidden rounded-full bg-gray-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <div className="h-full bg-green-600" style={{ width: `${percent}%` }} />
        </div>
        <p className="text-sm text-gray-500">{percent}% concluído</p>
        {progress.part > 0 && <p className="text-sm text-gray-500">Parte {progress.part}</p>}
        <p className="text-sm text-gray-500">Mantenha esta aba aberta até a conclusão. O arquivo é gerado neste navegador.</p>
        {countNotice && <p className="text-sm text-amber-700">{countNotice}</p>}
      </div>
    )
  }
  if (phase === 'done') {
    return (
      <div className="space-y-3">
        <p className="text-sm text-gray-800">
          Exportação concluída. Cada botão baixa uma parte. O arquivo continua disponível para baixar de novo até fechar esta janela.
        </p>
        {countNotice && <p className="text-sm text-amber-700">{countNotice}</p>}
        {parts.map((part) => (
          <button
            key={part.filename}
            type="button"
            className="block w-full rounded-lg border border-gray-300 px-3 py-2 text-left text-sm text-gray-800 hover:bg-gray-50"
            onClick={() => downloadExportBlob(part.blob, part.filename)}
          >
            Baixar {part.filename}
          </button>
        ))}
      </div>
    )
  }
  if (phase === 'empty') return <p className="text-sm text-gray-700">Nenhum lead corresponde a esta exportação.</p>
  if (phase === 'cancelled') {
    return (
      <div className="space-y-3">
        <p className="text-sm text-gray-700">Exportação cancelada. Nenhum arquivo foi gerado.</p>
        <button type="button" className="rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-800" onClick={onRestart}>
          Nova exportação
        </button>
      </div>
    )
  }
  return <p className="text-sm text-red-700">{errorMessage}</p>
}

function ScopeOption({
  checked, disabled = false, name, description, count, onSelect,
}: {
  checked: boolean
  disabled?: boolean
  name: string
  description: string
  count: number | null | undefined
  onSelect: () => void
}) {
  const label = typeof count === 'number' ? `${name} (${numberFormat.format(count)})` : name
  return (
    <label className={`flex items-start gap-3 rounded-lg border p-3 ${disabled ? 'border-gray-200 opacity-60' : 'border-gray-300'}`}>
      <input type="radio" name="export-scope" className="mt-1" checked={checked} disabled={disabled} onChange={onSelect} />
      <span>
        <span className="block text-sm font-medium text-gray-900">{label}</span>
        <span className="mt-1 block text-sm text-gray-500">{description}</span>
      </span>
    </label>
  )
}

function FormatOption({
  current, value, label, onFormat,
}: {
  current: 'csv' | 'xlsx'
  value: 'csv' | 'xlsx'
  label: string
  onFormat: (format: 'csv' | 'xlsx') => void
}) {
  return (
    <label className="flex items-center gap-2 rounded-lg border border-gray-300 p-3 text-sm text-gray-800">
      <input type="radio" name="export-format" checked={current === value} onChange={() => onFormat(value)} />
      {label}
    </label>
  )
}

function filteredDescription(props: Pick<ScopeProps, 'listLoading' | 'listFailed' | 'filteredCount'>): string {
  if (props.listLoading) return 'A lista ainda está sendo atualizada.'
  if (props.listFailed) return 'A última filtragem não foi concluída. Aplique os filtros novamente para exportar só esse resultado.'
  if (props.filteredCount === 0) return 'Não há resultados para os filtros aplicados.'
  return 'Exportar somente os leads correspondentes aos filtros atualmente aplicados.'
}
