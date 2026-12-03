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
  const [mode, setMode] = useState<'fixed' | 'variable'>(bound || !value.trim() ? 'variable' : 'fixed')
  const groups = variableGroups(variables)
  const token = `{{${parameterKey}}}`

  return (
    <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3">
      <legend className="px-1 text-xs font-semibold text-slate-700">Parâmetro Meta {token}</legend>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          aria-pressed={mode === 'fixed'}
          onClick={() => {
            setMode('fixed')
            if (bound) onChange('')
          }}
          className={`rounded-lg border px-2 py-1.5 text-sm ${mode === 'fixed' ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-600'}`}
        >
          Valor fixo
        </button>
        <button
          type="button"
          aria-pressed={mode === 'variable'}
          onClick={() => setMode('variable')}
          className={`rounded-lg border px-2 py-1.5 text-sm ${mode === 'variable' ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-600'}`}
        >
          Variável
        </button>
      </div>
      {mode === 'fixed' ? (
        <input
          aria-label={`Valor fixo do parâmetro ${token}`}
          value={bound ? '' : value}
          placeholder="Texto enviado como está"
          onChange={(event) => onChange(event.target.value)}
          className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
        />
      ) : (
        <div className="max-h-48 space-y-2 overflow-y-auto">
          {groups.map((group) => (
            <div key={group.category}>
              <p className="text-xs font-medium text-slate-500">{group.category}</p>
              <div className="mt-1 flex flex-wrap gap-1">
                {group.items.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={bound?.key === item.key}
                    onClick={() => onChange(`{{${item.key}}}`)}
                    className={`rounded-full border px-2 py-1 text-xs ${bound?.key === item.key ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-700'}`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </fieldset>
  )
}
