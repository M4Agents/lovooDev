import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react'

export type DraftButtonType = 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'COPY_CODE'

export type DraftButton = {
  id: string
  type: DraftButtonType
  text: string
  url: string
  dynamic: boolean
  example: string
  phone_number: string
}

const TYPES: { id: DraftButtonType; label: string }[] = [
  { id: 'QUICK_REPLY', label: 'Resposta rápida' },
  { id: 'URL', label: 'Acessar site' },
  { id: 'PHONE_NUMBER', label: 'Ligação telefônica' },
  { id: 'COPY_CODE', label: 'Copiar código promocional' },
]

export function emptyDraftButton(type: DraftButtonType = 'QUICK_REPLY'): DraftButton {
  return {
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    type,
    text: '',
    url: '',
    dynamic: false,
    example: '',
    phone_number: '',
  }
}

export function draftButtonsPayload(buttons: DraftButton[]): Array<Record<string, unknown>> {
  return buttons.map((button) => {
    if (button.type === 'QUICK_REPLY') return { type: 'QUICK_REPLY', text: button.text }
    if (button.type === 'PHONE_NUMBER') {
      return { type: 'PHONE_NUMBER', text: button.text, phone_number: button.phone_number }
    }
    if (button.type === 'COPY_CODE') return { type: 'COPY_CODE', example: button.example }
    const url = button.dynamic
      ? `${button.url.trim().replace(/\{\{1\}\}$/, '')}{{1}}`
      : button.url.trim()
    return {
      type: 'URL',
      text: button.text,
      url,
      ...(button.dynamic ? { example: button.example } : {}),
    }
  })
}

export function buttonPreviewLabel(button: DraftButton): string {
  if (button.type === 'COPY_CODE') return 'Copiar código'
  return button.text.trim() || 'Botão'
}

export function MetaTemplateButtonsField({
  buttons,
  category,
  disabled,
  error,
  onChange,
}: {
  buttons: DraftButton[]
  category: 'UTILITY' | 'MARKETING'
  disabled: boolean
  error: string | null
  onChange: (next: DraftButton[]) => void
}) {
  const urlCount = buttons.filter((button) => button.type === 'URL').length
  const phoneCount = buttons.filter((button) => button.type === 'PHONE_NUMBER').length
  const copyCount = buttons.filter((button) => button.type === 'COPY_CODE').length

  function update(id: string, patch: Partial<DraftButton>) {
    onChange(buttons.map((button) => (button.id === id ? { ...button, ...patch } : button)))
  }

  function move(index: number, direction: -1 | 1) {
    const next = index + direction
    if (next < 0 || next >= buttons.length) return
    const copy = buttons.slice()
    const [item] = copy.splice(index, 1)
    copy.splice(next, 0, item)
    onChange(copy)
  }

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-slate-900">Botões (opcional)</h4>
          <p className="text-xs text-slate-500">
            Até 10 botões. No máximo 2 sites, 1 telefone e 1 código. O texto do botão tem até 25 caracteres.
          </p>
        </div>
        <button
          type="button"
          disabled={disabled || buttons.length >= 10}
          onClick={() => onChange([...buttons, emptyDraftButton()])}
          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50"
        >
          <Plus className="w-3.5 h-3.5" />
          Adicionar
        </button>
      </div>

      {buttons.length >= 4 || buttons.some((button) => button.type === 'QUICK_REPLY' && buttons.some((other) => other.type !== 'QUICK_REPLY')) ? (
        <p className="text-xs text-amber-700">
          No WhatsApp Web e no aplicativo para computador, quatro botões ou mais, ou uma resposta rápida junto de outro tipo, pedem para abrir a conversa no celular.
        </p>
      ) : null}

      {buttons.map((button, index) => (
        <div key={button.id} className="space-y-2 rounded-xl border border-slate-200 p-3">
          <div className="flex items-center gap-2">
            <select
              aria-label={`Tipo do botão ${index + 1}`}
              value={button.type === 'URL' && button.dynamic ? 'URL_DYNAMIC' : button.type}
              disabled={disabled}
              onChange={(event) => {
                const value = event.target.value
                if (value === 'URL_DYNAMIC') update(button.id, { type: 'URL', dynamic: true })
                else if (value === 'URL') update(button.id, { type: 'URL', dynamic: false })
                else update(button.id, { type: value as DraftButtonType, dynamic: false })
              }}
              className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg"
            >
              <option value="QUICK_REPLY">Resposta rápida</option>
              <option value="URL" disabled={urlCount >= 2 && button.type !== 'URL'}>Acessar site — URL estática</option>
              <option value="URL_DYNAMIC" disabled={urlCount >= 2 && button.type !== 'URL'}>Acessar site — URL dinâmica</option>
              <option value="PHONE_NUMBER" disabled={phoneCount >= 1 && button.type !== 'PHONE_NUMBER'}>Ligação telefônica</option>
              <option value="COPY_CODE" disabled={category !== 'MARKETING' || (copyCount >= 1 && button.type !== 'COPY_CODE')}>
                Copiar código promocional
              </option>
            </select>
            <button type="button" aria-label={`Subir botão ${index + 1}`} disabled={disabled || index === 0} onClick={() => move(index, -1)} className="p-2 text-slate-500 disabled:opacity-30">
              <ChevronUp className="w-4 h-4" />
            </button>
            <button type="button" aria-label={`Descer botão ${index + 1}`} disabled={disabled || index === buttons.length - 1} onClick={() => move(index, 1)} className="p-2 text-slate-500 disabled:opacity-30">
              <ChevronDown className="w-4 h-4" />
            </button>
            <button type="button" aria-label={`Remover botão ${index + 1}`} disabled={disabled} onClick={() => onChange(buttons.filter((item) => item.id !== button.id))} className="p-2 text-red-600">
              <Trash2 className="w-4 h-4" />
            </button>
          </div>

          {button.type !== 'COPY_CODE' ? (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-600">Texto do botão</span>
              <input
                value={button.text}
                maxLength={25}
                disabled={disabled}
                onChange={(event) => update(button.id, { text: event.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </label>
          ) : (
            <p className="text-xs text-slate-500">A Meta exibe o rótulo nativo “Copiar código”. Informe só o exemplo do código.</p>
          )}

          {button.type === 'URL' ? (
            <div className="space-y-2">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-600">
                  {button.dynamic ? 'URL, com a parte variável no final' : 'URL'}
                </span>
                <input
                  value={button.url}
                  maxLength={button.dynamic ? 1995 : 2000}
                  disabled={disabled}
                  placeholder={button.dynamic ? 'https://loja.exemplo/p/' : 'https://loja.exemplo'}
                  onChange={(event) => update(button.id, { url: event.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </label>
              {button.dynamic ? (
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-600">Exemplo da parte variável</span>
                  <input
                    value={button.example}
                    maxLength={200}
                    disabled={disabled}
                    onChange={(event) => update(button.id, { example: event.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </label>
              ) : null}
            </div>
          ) : null}

          {button.type === 'PHONE_NUMBER' ? (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-600">Telefone com código do país</span>
              <input
                value={button.phone_number}
                maxLength={20}
                disabled={disabled}
                placeholder="+5511999999999"
                onChange={(event) => update(button.id, { phone_number: event.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </label>
          ) : null}

          {button.type === 'COPY_CODE' ? (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-600">Exemplo do código, até 20 caracteres</span>
              <input
                value={button.example}
                maxLength={20}
                disabled={disabled}
                onChange={(event) => update(button.id, { example: event.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              {category !== 'MARKETING' ? (
                <p className="text-xs text-red-700">Código promocional só pode ser usado na categoria Marketing.</p>
              ) : null}
            </label>
          ) : null}
        </div>
      ))}

      {buttons.length > 0 ? (
        <p className="text-xs text-slate-500">
          Respostas rápidas ficam juntas, no início ou no fim. Não misture uma resposta rápida entre outros tipos.
        </p>
      ) : null}
      {error ? <p className="text-xs text-red-700">{error}</p> : null}
      <span className="sr-only">{TYPES.map((item) => item.label).join(', ')}</span>
    </section>
  )
}
