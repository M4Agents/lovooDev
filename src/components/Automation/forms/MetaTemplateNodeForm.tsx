import { useState } from 'react'
import { FileText } from 'lucide-react'
import { MetaTemplatePicker } from '../../WhatsAppChat/MetaChatArea/MetaTemplatePicker'

function savedParameters(values: { header?: Record<string, string>; body?: Record<string, string>; url?: Record<string, string> } | null | undefined) {
  if (!values) return []
  return [
    ...Object.entries(values.header || {}).map(([key, value]) => ({ label: `Cabeçalho {{${key}}}`, value })),
    ...Object.entries(values.body || {}).map(([key, value]) => ({ label: `Corpo {{${key}}}`, value })),
    ...Object.entries(values.url || {}).map(([key, value]) => ({ label: `URL {{${key}}}`, value })),
  ]
}

interface MetaTemplateNodeFormProps {
  companyId: string
  instanceId: string
  config: any
  onChange: (config: any) => void
}

export default function MetaTemplateNodeForm({ companyId, instanceId, config, onChange }: MetaTemplateNodeFormProps) {
  const [open, setOpen] = useState(false)

  if (!instanceId) {
    return <p className="text-sm text-gray-500">Selecione a conexão Meta para listar os templates aprovados.</p>
  }

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-gray-200 px-3 py-2">
        <div className="flex items-center gap-2 text-sm font-medium text-gray-900">
          <FileText className="w-4 h-4 text-blue-600" />
          {config.templateName || 'Nenhum template selecionado'}
        </div>
        {config.templateLanguage && (
          <p className="text-xs text-gray-500 mt-1">{config.templateLanguage}</p>
        )}
        {savedParameters(config.parameterValues).map((item) => (
          <p key={item.label} className="text-xs text-gray-600 mt-1" data-testid="saved-template-parameter">
            {item.label}: {item.value}
          </p>
        ))}
      </div>
      <label className="block text-sm font-medium text-gray-700">Quando enviar</label>
      <select
        value={config.templateWindow === 'open' || config.templateWindow === 'closed' ? config.templateWindow : 'any'}
        onChange={(event) => onChange({ templateWindow: event.target.value })}
        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
      >
        <option value="any">Dentro ou fora da janela</option>
        <option value="open">Somente com a janela aberta</option>
        <option value="closed">Somente com a janela fechada</option>
      </select>
      <p className="text-xs text-gray-500">
        Escolha um valor fixo ou uma variável. O valor é resolvido no disparo, também depois de um atraso. A aprovação e a janela são conferidas de novo. Janela desconhecida não libera um envio condicionado. Texto livre não vira template.
      </p>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm text-gray-700 hover:bg-gray-50"
      >
        Escolher template
      </button>
      {open && (
        <MetaTemplatePicker
          companyId={companyId}
          instanceId={instanceId}
          open
          sending={false}
          submitLabel="Usar neste nó"
          onClose={() => setOpen(false)}
          bindVariables
          initialParameterValues={config.parameterValues}
          initialTemplateName={config.templateName}
          initialTemplateLanguage={config.templateLanguage}
          initialHeaderPickerId={config.headerMediaAssetId}
          onSend={async (template, parameterValues, headerPickerId) => {
            onChange({
              messageType: 'template',
              templateName: template.name,
              templateLanguage: template.language,
              parameterValues,
              headerMediaAssetId: headerPickerId || null,
            })
            setOpen(false)
          }}
        />
      )}
    </div>
  )
}
