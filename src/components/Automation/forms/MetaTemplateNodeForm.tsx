import { useState } from 'react'
import { FileText } from 'lucide-react'
import { MetaTemplatePicker } from '../../WhatsAppChat/MetaChatArea/MetaTemplatePicker'
import {
  buttonTypeLabel,
  headerLabel,
  sameQuickReplies,
  templateNodePresentation,
  templateWaitProblems,
} from './templateWaitConfig'

function savedParameters(values: { header?: Record<string, string>; body?: Record<string, string>; url?: Record<string, string> } | null | undefined) {
  if (!values) return []
  return [
    ...Object.entries(values.header || {}).map(([key, value]) => ({ label: `Cabeçalho {{${key}}}`, value })),
    ...Object.entries(values.body || {}).map(([key, value]) => ({ label: `Corpo {{${key}}}`, value })),
    ...Object.entries(values.url || {}).map(([key, value]) => ({ label: `URL do botão ${key}`, value })),
  ]
}

interface MetaTemplateNodeFormProps {
  companyId: string
  instanceId: string
  config: any
  branchHandles?: Array<string | null | undefined>
  onChange: (config: any) => void
}

export default function MetaTemplateNodeForm({
  companyId,
  instanceId,
  config,
  branchHandles = [],
  onChange,
}: MetaTemplateNodeFormProps) {
  const [open, setOpen] = useState(false)
  const quickReplies = Array.isArray(config.templateQuickReplies) ? config.templateQuickReplies : []
  const buttons = Array.isArray(config.templateButtons) ? config.templateButtons : []
  const dynamicUrls = Array.isArray(config.templateDynamicUrls) ? config.templateDynamicUrls : []
  const couponConfigured = config.templateHasCoupon === true
    || Object.values(config.parameterValues?.coupon || {}).some((value) => String(value || '').trim())
  const branchProblem = templateWaitProblems(
    [{ id: 'current', data: { config } }],
    branchHandles.map((sourceHandle) => ({ source: 'current', sourceHandle })),
  )

  if (!instanceId) {
    return <p className="text-sm text-gray-500">Selecione a conexão Meta para listar os templates aprovados.</p>
  }

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-gray-200 px-3 py-2 space-y-1">
        <div className="flex items-center gap-2 text-sm font-medium text-gray-900">
          <FileText className="w-4 h-4 text-blue-600" />
          {config.templateName || 'Nenhum template selecionado'}
        </div>
        {config.templateLanguage && (
          <p className="text-xs text-gray-500">{config.templateLanguage}</p>
        )}
        {config.templateName && (
          <p className="text-xs text-gray-600">Cabeçalho: {headerLabel(config.templateHeaderKind)}</p>
        )}
        {config.templateBodySummary && (
          <p className="text-xs text-gray-700">{config.templateBodySummary}</p>
        )}
        {config.headerMediaAssetId && (
          <p className="text-xs text-gray-600">Mídia da biblioteca selecionada</p>
        )}
        {buttons.map((button) => (
          <p key={`${button.type}-${button.index}`} className="text-xs text-gray-600">
            {buttonTypeLabel(button)}
          </p>
        ))}
        {dynamicUrls.map((button: { index: number }) => (
          <p key={`url-${button.index}`} className="text-xs text-gray-600">URL dinâmica no índice {button.index}</p>
        ))}
        {savedParameters(config.parameterValues).map((item) => (
          <p key={item.label} className="text-xs text-gray-600" data-testid="saved-template-parameter">
            {item.label}: {item.value}
          </p>
        ))}
        {couponConfigured && (
          <p className="text-xs text-gray-600" data-testid="saved-template-coupon">Código promocional configurado</p>
        )}
      </div>
      {quickReplies.length > 0 && (
        <label className="flex items-start gap-2 text-sm text-gray-800">
          <input
            type="checkbox"
            className="mt-1"
            checked={config.awaitButtonReply === true}
            onChange={(event) => onChange({
              awaitButtonReply: event.target.checked,
              timeoutValue: config.timeoutValue || 24,
              timeoutUnit: config.timeoutUnit || 'hours',
            })}
          />
          <span>Aguardar resposta dos botões</span>
        </label>
      )}
      {config.awaitButtonReply === true && (
        <div className="flex gap-2">
          <input
            type="number"
            min="1"
            max="999"
            value={config.timeoutValue || 24}
            onChange={(event) => onChange({ timeoutValue: Math.max(1, parseInt(event.target.value, 10) || 1) })}
            className="w-24 px-3 py-2 border border-gray-300 rounded-lg text-sm"
          />
          <select
            value={config.timeoutUnit || 'hours'}
            onChange={(event) => onChange({ timeoutUnit: event.target.value })}
            className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm"
          >
            <option value="minutes">Minutos</option>
            <option value="hours">Horas</option>
            <option value="days">Dias</option>
          </select>
        </div>
      )}
      {branchProblem && (
        <p className="text-xs text-amber-700" data-testid="template-branch-problem">{branchProblem}</p>
      )}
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
            const presentation = templateNodePresentation(template)
            const keepWait = config.awaitButtonReply === true
              && config.templateName === template.name
              && config.templateLanguage === template.language
              && sameQuickReplies(config.templateQuickReplies, presentation.templateQuickReplies)
            onChange({
              messageType: 'template',
              templateName: template.name,
              templateLanguage: template.language,
              parameterValues,
              headerMediaAssetId: headerPickerId || null,
              ...presentation,
              awaitButtonReply: keepWait,
            })
            setOpen(false)
          }}
        />
      )}
    </div>
  )
}
