import { useEffect, useRef, useState } from 'react'
import type { AppliedLeadListCriteria } from '../../lib/leads/appliedLeadFilters'
import type { ExportCustomField } from '../../lib/leads/exportColumns'
import {
  ExportCancelledError,
  ExportIntegrityError,
  runLeadExport,
  type ExportPartFile,
  type ExportProgress,
} from '../../lib/leads/exportRunner'
import { api } from '../../services/api'
import { ExportColumnPicker, useExportColumnSelection } from './ExportColumnPicker'
import {
  ExportFormatSection,
  ExportProgressBody,
  ExportScopeSection,
  type ExportPhase,
  type ExportScope,
} from './ExportLeadsModalView'

interface ExportLeadsModalProps {
  companyId: string
  companyName: string
  criteria: AppliedLeadListCriteria | null
  filteredCount: number
  listLoading: boolean
  listFailed: boolean
  filtersActive: boolean
  customFields: readonly ExportCustomField[]
  responsibleNames: Readonly<Record<string, string>>
  onClose: () => void
}

export function ExportLeadsModal(props: ExportLeadsModalProps) {
  const { columns, selectedIds, setSelectedIds } = useExportColumnSelection(props.customFields)
  const [format, setFormat] = useState<'csv' | 'xlsx'>('xlsx')
  const [scope, setScope] = useState<ExportScope | null>(() => initialScope(props))
  const [allCount, setAllCount] = useState<number | null | undefined>(undefined)
  const [phase, setPhase] = useState<ExportPhase>('setup')
  const [progress, setProgress] = useState<ExportProgress>({ phase: 'preparing', processed: 0, total: 0, part: 1 })
  const [parts, setParts] = useState<ExportPartFile[]>([])
  const [errorMessage, setErrorMessage] = useState('')
  const [countNotice, setCountNotice] = useState('')
  const lockRef = useRef(false)
  const abortRef = useRef<AbortController | null>(null)
  const generationRef = useRef(0)
  const mountedRef = useRef(true)
  const scopeTouched = useRef(false)
  const companyRef = useRef(props.companyId)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [])

  useEffect(() => {
    if (companyRef.current !== props.companyId) {
      generationRef.current += 1
      abortRef.current?.abort()
      abortRef.current = null
      setParts([])
      props.onClose()
    }
  }, [props.companyId, props.onClose])

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    api.countVisibleLeads(props.companyId, controller.signal)
      .then((count) => { if (active) setAllCount(count) })
      .catch(() => { if (active && !controller.signal.aborted) setAllCount(null) })
    return () => {
      active = false
      controller.abort()
    }
  }, [props.companyId])

  useEffect(() => {
    if (scopeTouched.current || phase !== 'setup') return
    setScope(initialScope(props))
  }, [props.filtersActive, props.listLoading, props.listFailed, props.filteredCount, phase])

  const filteredReady = !props.listLoading && !props.listFailed
  const chosenCount = scope === 'filtered' ? props.filteredCount : scope === 'all' ? allCount : undefined
  const startDisabled = selectedIds.length === 0
    || scope == null
    || (scope === 'filtered' && (!filteredReady || props.filteredCount === 0))
    || (scope === 'all' && allCount === 0)
    || phase === 'running'

  function isCurrent(generation: number): boolean {
    return mountedRef.current && generationRef.current === generation
  }

  async function startExport() {
    if (lockRef.current || startDisabled || scope == null) return
    const generation = generationRef.current + 1
    generationRef.current = generation
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const signal = controller.signal
    lockRef.current = true
    const frozenCriteria = scope === 'filtered' ? cloneCriteria(props.criteria) : null
    const frozenIds = [...selectedIds]
    const includeTags = frozenIds.includes('tags')
    const includeCustom = frozenIds.some((id) => id.startsWith('custom:'))
    const frozenNames = { ...props.responsibleNames }
    const frozenFormat = format
    const exportedAt = new Date()
    const preview = scope === 'filtered' ? props.filteredCount : allCount
    setParts([])
    setErrorMessage('')
    setCountNotice('')
    setPhase('running')
    setProgress({ phase: 'preparing', processed: 0, total: 0, part: 1 })
    try {
      const counted = await api.exportLeadsCount(props.companyId, frozenCriteria, signal)
      if (!isCurrent(generation) || signal.aborted) throw new ExportCancelledError()
      if (typeof preview === 'number' && preview !== counted.total) {
        setCountNotice(
          `A lista indicava ${preview.toLocaleString('pt-BR')} leads. Esta exportação contou ${counted.total.toLocaleString('pt-BR')} no início, com os mesmos filtros e o instante de referência. O arquivo segue essa contagem.`,
        )
      }
      setProgress({ phase: 'reading', processed: 0, total: counted.total, part: 1 })
      if (counted.total === 0) {
        setPhase('empty')
        return
      }
      const files = await runLeadExport({
        total: counted.total,
        asOf: counted.asOf,
        columns,
        selectedColumnIds: frozenIds,
        responsibleNames: frozenNames,
        companyName: props.companyName,
        exportedAt,
        format: frozenFormat,
        signal,
        onProgress: (progress) => {
          if (isCurrent(generation)) setProgress(progress)
        },
        fetchPage: (cursor, asOf) => api.exportLeadsPage(
          props.companyId,
          frozenCriteria,
          asOf,
          cursor,
          signal,
          { includeTags, includeCustom },
        ),
      })
      if (!isCurrent(generation) || signal.aborted) throw new ExportCancelledError()
      setParts(files)
      setPhase(files.length === 0 ? 'empty' : 'done')
    } catch (error) {
      if (!isCurrent(generation)) return
      setParts([])
      if (error instanceof ExportCancelledError || signal.aborted) {
        setPhase('cancelled')
        return
      }
      console.error('Error exporting leads:', error)
      setErrorMessage(exportFailureMessage(error))
      setPhase('error')
    } finally {
      if (generationRef.current === generation) lockRef.current = false
    }
  }

  function requestClose() {
    if (phase === 'running') {
      generationRef.current += 1
      abortRef.current?.abort()
      setParts([])
    }
    props.onClose()
  }

  const percent = progress.total > 0
    ? Math.min(100, Math.floor((progress.processed / progress.total) * 100))
    : 0

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onMouseDown={requestClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-leads-title"
        className="flex max-h-[100dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl sm:max-h-[90vh] sm:max-w-2xl sm:rounded-2xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="border-b border-gray-200 px-4 py-4 sm:px-6">
          <h2 id="export-leads-title" className="text-lg font-semibold text-gray-900">Exportar leads</h2>
          <p className="mt-1 text-sm text-gray-500">Escolha quais leads e informações deseja exportar.</p>
        </header>

        {phase === 'setup' ? (
          <div className="flex-1 space-y-6 overflow-y-auto px-4 py-4 sm:px-6">
            <ExportScopeSection
              scope={scope}
              allCount={allCount}
              filteredCount={props.filteredCount}
              filteredReady={filteredReady}
              filtersActive={props.filtersActive}
              listLoading={props.listLoading}
              listFailed={props.listFailed}
              onScope={(next) => {
                scopeTouched.current = true
                setScope(next)
              }}
            />
            <ExportFormatSection format={format} count={typeof chosenCount === 'number' ? chosenCount : null} onFormat={setFormat} />
            <ExportColumnPicker customFields={props.customFields} selectedIds={selectedIds} onChange={setSelectedIds} />
            {selectedIds.length === 0 && (
              <p className="text-sm text-amber-700">Selecione ao menos uma coluna.</p>
            )}
          </div>
        ) : (
          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
            <ExportProgressBody
              phase={phase}
              progress={progress}
              percent={percent}
              errorMessage={errorMessage}
              parts={parts}
              countNotice={countNotice}
              onRestart={() => {
                setParts([])
                setCountNotice('')
                setPhase('setup')
              }}
            />
          </div>
        )}

        <footer className="flex items-center justify-end gap-3 border-t border-gray-200 px-4 py-3 sm:px-6">
          {phase === 'setup' && (
            <button type="button" className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700" onClick={requestClose}>
              Cancelar
            </button>
          )}
          {phase === 'running' && (
            <button
              type="button"
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700"
              onClick={() => {
                abortRef.current?.abort()
                setParts([])
              }}
            >
              Cancelar exportação
            </button>
          )}
          {phase === 'setup' && (
            <button
              type="button"
              className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              disabled={startDisabled}
              onClick={() => { void startExport() }}
            >
              Exportar
            </button>
          )}
          {phase !== 'setup' && phase !== 'running' && (
            <button type="button" className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700" onClick={props.onClose}>
              Fechar
            </button>
          )}
        </footer>
      </div>
    </div>
  )
}

function initialScope(props: ExportLeadsModalProps): ExportScope | null {
  if (!props.filtersActive) return 'all'
  if (!props.listLoading && !props.listFailed && props.filteredCount > 0) return 'filtered'
  return null
}

function cloneCriteria(criteria: AppliedLeadListCriteria | null): AppliedLeadListCriteria | null {
  if (!criteria) return null
  return {
    ...criteria,
    tagIds: [...criteria.tagIds],
    dateRange: criteria.dateRange ? { ...criteria.dateRange } : undefined,
  }
}

function exportFailureMessage(error: unknown): string {
  if (error instanceof ExportIntegrityError) return error.message
  if (error instanceof Error && error.message.includes('32.767')) return error.message
  if (error instanceof Error && /42501|não autorizada|não permitida/i.test(error.message)) {
    return 'Você não tem permissão para exportar leads desta empresa.'
  }
  return 'Não foi possível concluir a exportação. Nenhum arquivo foi gerado.'
}
