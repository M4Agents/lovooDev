import { useEffect, useMemo, useRef, useState } from 'react'
import {
  EXPORT_CATEGORY_LABELS,
  buildExportColumns,
  categorySelectionState,
  defaultExportColumnIds,
  toggleCategorySelection,
  type ExportColumn,
  type ExportColumnCategory,
  type ExportCustomField,
} from '../../lib/leads/exportColumns'

const CATEGORIES: ExportColumnCategory[] = ['lead', 'commercial', 'company', 'marketing', 'custom']

interface ExportColumnPickerProps {
  customFields: readonly ExportCustomField[]
  selectedIds: readonly string[]
  onChange: (ids: string[]) => void
}

export function ExportColumnPicker({ customFields, selectedIds, onChange }: ExportColumnPickerProps) {
  const columns = useMemo(() => buildExportColumns(customFields), [customFields])
  const [query, setQuery] = useState('')
  const normalizedQuery = query.trim().toLocaleLowerCase('pt-BR')
  const visible = columns.filter((column) => (
    normalizedQuery === '' || column.header.toLocaleLowerCase('pt-BR').includes(normalizedQuery)
  ))

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-gray-800">Colunas da exportação</p>
        <p className="text-sm text-gray-500">{selectedIds.length} colunas selecionadas.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50" onClick={() => onChange(columns.map((column) => column.id))}>
          Selecionar todas
        </button>
        <button type="button" className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50" onClick={() => onChange([])}>
          Limpar seleção
        </button>
        <button type="button" className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50" onClick={() => onChange(defaultExportColumnIds(columns))}>
          Restaurar padrão
        </button>
      </div>
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Buscar coluna"
        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
        aria-label="Buscar coluna"
      />
      <div className="max-h-[40vh] space-y-4 overflow-y-auto rounded-lg border border-gray-200 p-3">
        {CATEGORIES.map((category) => {
          const items = visible.filter((column) => column.category === category)
          if (items.length === 0) return null
          return (
            <CategoryGroup
              key={category}
              category={category}
              columns={columns}
              items={items}
              selectedIds={selectedIds}
              onChange={onChange}
            />
          )
        })}
        {visible.length === 0 && (
          <p className="text-sm text-gray-500">Nenhuma coluna encontrada.</p>
        )}
      </div>
    </div>
  )
}

function CategoryGroup({
  category,
  columns,
  items,
  selectedIds,
  onChange,
}: {
  category: ExportColumnCategory
  columns: readonly ExportColumn[]
  items: readonly ExportColumn[]
  selectedIds: readonly string[]
  onChange: (ids: string[]) => void
}) {
  const state = categorySelectionState(columns, selectedIds, category)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = state === 'some'
  }, [state])

  return (
    <fieldset className="space-y-2">
      <label className="flex items-center gap-2 text-sm font-medium text-gray-800">
        <input
          ref={inputRef}
          type="checkbox"
          checked={state === 'all'}
          onChange={() => onChange(toggleCategorySelection(columns, selectedIds, category))}
        />
        {EXPORT_CATEGORY_LABELS[category]}
      </label>
      {category === 'marketing' && (
        <p className="text-xs text-gray-500">
          UTM Source e UTM Medium são colunas do lead. Campanha, conjunto de anúncio e anúncio são os valores já gravados nele. A visita original só preenche esses três quando estão vazios.
        </p>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        {items.map((column) => (
          <label key={column.id} className="flex items-start gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={selectedIds.includes(column.id)}
              onChange={() => {
                if (selectedIds.includes(column.id)) onChange(selectedIds.filter((id) => id !== column.id))
                else onChange([...selectedIds, column.id])
              }}
            />
            <span>{column.header}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

export function useExportColumnSelection(customFields: readonly ExportCustomField[]) {
  const columns = useMemo(() => buildExportColumns(customFields), [customFields])
  const [selectedIds, setSelectedIds] = useState<string[]>(() => defaultExportColumnIds(columns))
  return { columns, selectedIds, setSelectedIds }
}
