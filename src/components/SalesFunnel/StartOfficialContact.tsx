import { useEffect, useState } from 'react'
import { MetaTemplatePicker } from '../WhatsAppChat/MetaChatArea/MetaTemplatePicker'
import { metaWhatsAppApi } from '../../services/metaWhatsAppApi'
import type { MetaWhatsAppInstance } from '../../types/meta-whatsapp'
import type { MetaTemplateParameterValues, MetaWhatsAppTemplate } from '../../types/meta-whatsapp'

const BLOCKED = 'O primeiro contato pela API Oficial está liberado por padrão. Um opt-out vigente deste telefone bloqueia o envio. A ausência de opt-out não comprova a autorização exigida pela Meta.'

interface StartOfficialContactProps {
  companyId: string
  leadId: number
}

export function StartOfficialContact({ companyId, leadId }: StartOfficialContactProps) {
  const [instances, setInstances] = useState<MetaWhatsAppInstance[]>([])
  const [instanceId, setInstanceId] = useState('')
  const [loading, setLoading] = useState(true)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState(BLOCKED)

  useEffect(() => {
    let active = true
    metaWhatsAppApi.getInstances(companyId)
      .then((rows) => {
        if (!active) return
        const connected = rows.filter((row) => row.status === 'connected')
        setInstances(connected)
        setInstanceId(connected[0]?.id ?? '')
      })
      .catch(() => {
        if (active) setInstances([])
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [companyId])

  const submit = async (
    template: MetaWhatsAppTemplate,
    parameterValues: MetaTemplateParameterValues,
    headerPickerId?: string,
  ) => {
    setSending(true)
    try {
      await metaWhatsAppApi.requestFirstTemplate({
        companyId,
        instanceId,
        leadId,
        templateName: template.name,
        templateLanguage: template.language,
        parameterValues,
        headerMediaAssetId: headerPickerId,
      })
      setNotice('Template enviado pela API Oficial. A janela de 24 horas não foi aberta.')
    } catch (err) {
      setNotice(err instanceof Error && err.message ? err.message : BLOCKED)
    } finally {
      setSending(false)
      setPickerOpen(false)
    }
  }

  return (
    <div className="mt-6 text-left">
      <p role="alert" className="mb-3 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
        {notice}
      </p>
      <label className="block text-sm font-medium text-gray-700 mb-2" htmlFor="official-connection">
        Conexão da API Oficial
      </label>
      <select
        id="official-connection"
        value={instanceId}
        onChange={(event) => setInstanceId(event.target.value)}
        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white"
      >
        <option value="">{loading ? 'Carregando...' : 'Selecione uma conexão...'}</option>
        {instances.map((instance) => (
          <option key={instance.id} value={instance.id}>
            {instance.display_name || instance.verified_name || instance.phone_number || 'API Oficial'}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={() => setPickerOpen(true)}
        disabled={!instanceId}
        className="mt-3 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm disabled:opacity-50"
      >
        Escolher template
      </button>
      {pickerOpen && instanceId && (
        <MetaTemplatePicker
          companyId={companyId}
          instanceId={instanceId}
          open={pickerOpen}
          sending={sending}
          onClose={() => setPickerOpen(false)}
          onSend={submit}
          submitLabel="Iniciar contato"
        />
      )}
    </div>
  )
}
