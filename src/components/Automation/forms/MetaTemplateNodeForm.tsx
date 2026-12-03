import { useState } from 'react'
import { FileText } from 'lucide-react'
import { MetaTemplatePicker } from '../../WhatsAppChat/MetaChatArea/MetaTemplatePicker'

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
      </div>
      <p className="text-xs text-gray-500">
        Os parâmetros aceitam dados do lead, como {'{{lead.nome}}'}. A aprovação é conferida de novo no disparo, imediato ou depois de um atraso.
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
