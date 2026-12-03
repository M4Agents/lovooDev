import { useState } from 'react'
import {
  knownVariable,
  variableGroups,
  type MetaAutomationVariable,
} from './metaAutomationVariableCatalog'

export function MetaAutomationParameterField({
  section,
  parameterKey,
  value,
  variables,
  onChange,
}: {
  section: string
  parameterKey: string
  value: string
  variables: MetaAutomationVariable[]
  onChange: (value: string) => void
}) {
  const bound = knownVariable(value, variables)
  const [mode, setMode] = useState<'fixed' | 'variable'>(bound ? 'variable' : 'fixed')
  const groups = variableGroups(variables)
  const label = `Parâmetro ${section} {{${parameterKey}}}`

  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-slate-600">{label}</p>
      <div className="flex gap-2">
        <select
          aria-label={`Tipo do ${label}`}
          value={mode}
          onChange={(event) => {
            const next = event.target.value === 'variable' ? 'variable' : 'fixed'
            setMode(next)
            onChange(next === 'variable' ? `{{${variables[0]?.key || 'lead.nome'}}}` : '')
          }}
          className="rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
        >
          <option value="fixed">Valor fixo</option>
          <option value="variable">Variável</option>
        </select>
        {mode === 'variable' ? (
          <select
            aria-label={label}
            value={bound?.key || ''}
            onChange={(event) => onChange(`{{${event.target.value}}}`)}
            className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
          >
            {groups.map((group) => (
              <optgroup key={group.category} label={group.category}>
                {group.items.map((item) => (
                  <option key={item.key} value={item.key}>{item.label}</option>
                ))}
              </optgroup>
            ))}
          </select>
        ) : (
          <input
            aria-label={label}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
          />
        )}
      </div>
    </div>
  )
}
