import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import ChatArea from '../WhatsAppChat/ChatArea/ChatArea'
import LeadPanel from '../WhatsAppChat/LeadPanel/LeadPanel'
import { useMetaChannelAdapter } from '../WhatsAppChat/LeadPanel/metaChannelAdapter'
import { InstanceSelector } from '../WhatsAppChat/InstanceSelector'
import { MetaTemplatePicker } from '../WhatsAppChat/MetaChatArea/MetaTemplatePicker'
import { UnifiedChatPane, type SendDestination } from '../WhatsAppChat/UnifiedHistory/UnifiedHistory'
import { fetchUnifiedLeadGroup } from '../../hooks/chat/useUnifiedInbox'
import type { UnifiedGroup } from '../../services/chat/unifiedInbox'
import { chatApi } from '../../services/chat/chatApi'
import { supabase } from '../../lib/supabase'
import { api } from '../../services/api'
import { crmService } from '../../services/automation/CRMService'
import { metaWhatsAppApi } from '../../services/metaWhatsAppApi'
import { useAuth } from '../../contexts/AuthContext'
import {
  instancesVisibleInChat,
  leadInstanceOptions,
  type LeadChatInstance,
  type LeadInstanceOption,
} from '../../utils/leadChatInstances'
import type { MetaTemplateParameterValues, MetaWhatsAppInstance, MetaWhatsAppTemplate } from '../../types/meta-whatsapp'
import {
  OFFICIAL_ACCEPTED_NOT_OPENED,
  buildStartInstanceOptions,
  connectedOfficialInstances,
  groupHasStartInstance,
  officialLoadFailureKind,
  resolveStartSelection,
  shouldSkipOfficialListing,
  type StartInstanceOption,
} from '../../utils/startConversationInstances'
import { StartConversationPanel } from './StartConversationPanel'
import { StartOfficialContact } from './StartOfficialContact'

interface UazapiStartInstance {
  id: string
  instance_name: string
  phone_number: string | null
}

interface ChatModalSimpleProps {
  isOpen: boolean
  onClose: () => void
  leadId: number
  companyId: string
  userId: string
  closeLabel?: string
}

export default function ChatModalSimple({
  isOpen,
  onClose,
  leadId,
  companyId,
  userId,
  closeLabel = 'Voltar ao Funil'
}: ChatModalSimpleProps) {
  const { company, currentRole } = useAuth()
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [noConversation, setNoConversation] = useState(false)
  const [instanceOptions, setInstanceOptions] = useState<LeadInstanceOption[]>([])
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>('')
  const [startOptions, setStartOptions] = useState<StartInstanceOption[]>([])
  const [selectedStartKey, setSelectedStartKey] = useState('')
  const [officialInstances, setOfficialInstances] = useState<MetaWhatsAppInstance[]>([])
  const [officialLoadStatus, setOfficialLoadStatus] = useState<'ready' | 'failed'>('ready')
  const [startError, setStartError] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [acceptedInstanceId, setAcceptedInstanceId] = useState<string | null>(null)
  const [leadPhone, setLeadPhone] = useState<string>('')
  const [leadName, setLeadName] = useState<string>('')
  const [startingConversation, setStartingConversation] = useState(false)
  const [provider, setProvider] = useState<'uazapi' | 'meta'>('uazapi')
  const loadGeneration = useRef(0)
  const officialSendLock = useRef(false)
  const [unifiedGroup, setUnifiedGroup] = useState<UnifiedGroup | null>(null)
  const [unifiedTarget, setUnifiedTarget] = useState<SendDestination | null>(null)
  const metaAdapter = useMetaChannelAdapter(
    companyId,
    unifiedTarget?.provider === 'meta' ? unifiedTarget.conversationId : null,
    null,
    leadId,
  )

  const resetState = () => {
    setConversationId(null)
    setError(null)
    setNoConversation(false)
    setInstanceOptions([])
    setSelectedInstanceId('')
    setStartOptions([])
    setSelectedStartKey('')
    setOfficialInstances([])
    setOfficialLoadStatus('ready')
    setStartError(null)
    setPickerOpen(false)
    setAcceptedInstanceId(null)
    setLeadPhone('')
    setLeadName('')
    setStartingConversation(false)
    setProvider('uazapi')
    setUnifiedGroup(null)
    setUnifiedTarget(null)
  }

  const visibility = {
    flag: company?.id === companyId ? (company.chat_visibility_by_assigned_to ?? false) : false,
    role: company?.id === companyId ? currentRole : null,
    userId,
  }

  const isCurrentLoad = (token: number) => loadGeneration.current === token

  const fetchUazapiInstances = async (): Promise<UazapiStartInstance[] | null> => {
    const instancesResult = await supabase
      .from('whatsapp_life_instances')
      .select('id, instance_name, phone_number, status, assigned_user_id, available_to_all')
      .eq('company_id', companyId)
      .eq('status', 'connected')
      .is('deleted_at', null)
      .order('instance_name')
    if (instancesResult.error) return null
    return instancesVisibleInChat(
      (instancesResult.data ?? []) as LeadChatInstance[],
      visibility,
    ).map((instance) => ({
      id: instance.id,
      instance_name: instance.instance_name,
      phone_number: instance.phone_number ?? null,
    }))
  }

  const loadOfficialInstances = async (token: number) => {
    if (shouldSkipOfficialListing(company, companyId)) {
      return { status: 'ready' as const, instances: [] as MetaWhatsAppInstance[] }
    }
    try {
      const rows = await metaWhatsAppApi.getInstances(companyId)
      if (!isCurrentLoad(token)) return { status: 'ready' as const, instances: [] as MetaWhatsAppInstance[] }
      return { status: 'ready' as const, instances: connectedOfficialInstances(rows) }
    } catch (err) {
      if (!isCurrentLoad(token)) return { status: 'ready' as const, instances: [] as MetaWhatsAppInstance[] }
      const denied = officialLoadFailureKind(err) === 'denied'
      return {
        status: denied ? 'ready' as const : 'failed' as const,
        instances: [] as MetaWhatsAppInstance[],
      }
    }
  }

  const publishStartOptions = (
    token: number,
    uazapi: UazapiStartInstance[],
    official: { status: 'ready' | 'failed'; instances: MetaWhatsAppInstance[] },
    previousKey: string | null,
  ) => {
    if (!isCurrentLoad(token)) return
    const options = buildStartInstanceOptions({
      companyId,
      uazapi,
      official: official.instances,
    })
    setOfficialInstances(official.instances)
    setOfficialLoadStatus(official.status)
    setStartOptions(options)
    setSelectedStartKey(resolveStartSelection(options, previousKey, official.status))
    setNoConversation(true)
  }

  const rememberOfficial = (
    token: number,
    official: { status: 'ready' | 'failed'; instances: MetaWhatsAppInstance[] },
  ) => {
    if (!isCurrentLoad(token)) return
    setOfficialInstances(official.instances)
    setOfficialLoadStatus(official.status)
  }

  const loadConversation = async (token: number) => {
    const officialPromise = loadOfficialInstances(token)
    try {
      setLoading(true)
      const sameCompany = company?.id === companyId

      if (!sameCompany) {
        const convId = await chatApi.getConversationByLeadId(leadId, companyId)
        if (!isCurrentLoad(token)) return
        const official = await officialPromise
        if (!isCurrentLoad(token)) return
        if (convId) {
          await readLeadContact(token)
          if (!isCurrentLoad(token)) return
          rememberOfficial(token, official)
          setConversationId(convId)
        } else {
          const uazapi = await fetchUazapiInstances()
          if (!isCurrentLoad(token)) return
          await readLeadContact(token)
          if (!isCurrentLoad(token)) return
          publishStartOptions(token, uazapi ?? [], official, null)
        }
        return
      }

      const [{ conversations, instances }, contact] = await Promise.all([
        chatApi.listLeadChatsByInstance(leadId, companyId),
        readLeadContact(token),
      ])
      if (!isCurrentLoad(token)) return
      const group = contact ? await fetchUnifiedLeadGroup(companyId, leadId, contact) : null
      if (!isCurrentLoad(token)) return
      const official = await officialPromise
      if (!isCurrentLoad(token)) return
      if (openUnifiedGroup(group)) {
        rememberOfficial(token, official)
        return
      }
      const options = leadInstanceOptions(conversations, instances, visibility)
      setInstanceOptions(options)

      if (options.length === 0) {
        const uazapi = await fetchUazapiInstances()
        if (!isCurrentLoad(token)) return
        publishStartOptions(token, uazapi ?? [], official, null)
        return
      }

      rememberOfficial(token, official)
      setConversationId(options[0].conversationId)
      setSelectedInstanceId(options[0].instance.id)
    } catch (err) {
      console.error('Erro ao buscar conversa:', err)
      if (isCurrentLoad(token)) setError('Erro ao carregar conversa do lead')
    } finally {
      if (isCurrentLoad(token)) setLoading(false)
    }
  }

  useEffect(() => {
    if (!isOpen || !leadId) return
    const token = ++loadGeneration.current
    officialSendLock.current = false

    resetState()
    setLoading(true)
    void loadConversation(token)

    return () => {
      loadGeneration.current += 1
    }
    // A busca usa a empresa e o papel ativos. loadConversation lê o estado mais recente desse render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, leadId, companyId, userId, company?.id, company?.chat_visibility_by_assigned_to, company?.meta_whatsapp_enabled, currentRole])

  const readLeadContact = async (token: number) => {
    try {
      const { data } = await supabase
        .from('leads')
        .select('name, phone')
        .eq('id', leadId)
        .eq('company_id', companyId)
        .maybeSingle()
      if (!isCurrentLoad(token)) return ''
      if (data?.name) setLeadName(data.name)
      const phone = data?.phone?.replace(/\D/g, '') || ''
      if (phone) setLeadPhone(phone)
      return phone || data?.name || ''
    } catch {
      return ''
    }
  }

  const openUnifiedGroup = (
    group: UnifiedGroup | null,
    preferred?: { provider: 'uazapi' | 'meta'; instanceId: string },
  ) => {
    if (!group || group.companyId !== companyId) return false
    const conversations = group.conversations.filter((row) => row.companyId === companyId)
    if (!conversations.some((row) => row.provider === 'meta')) return false
    const preferredRow = preferred
      ? conversations.find((row) => (
        row.provider === preferred.provider && row.instanceId === preferred.instanceId && row.id
      ))
      : null
    if (preferred && !preferredRow) return false
    const target = preferredRow ?? conversations[0]
    if (!target?.id || !target.instanceId) return false
    setUnifiedGroup({ ...group, conversations })
    setUnifiedTarget({
      provider: target.provider,
      conversationId: target.id,
      instanceId: target.instanceId,
    })
    setNoConversation(false)
    setProvider('uazapi')
    return true
  }

  const handleSelectUnified = (conversationId: string) => {
    const row = unifiedGroup?.conversations.find((item) => item.id === conversationId)
    if (!row?.instanceId) return
    setUnifiedTarget({
      provider: row.provider,
      conversationId: row.id,
      instanceId: row.instanceId,
    })
  }

  const handleSelectLeadInstance = (instanceId: string) => {
    const option = instanceOptions.find(item => item.instance.id === instanceId)
    if (!option) return
    setSelectedInstanceId(instanceId)
    setConversationId(option.conversationId)
  }

  const ensureLeadAndOpportunity = async (conversationId: string) => {
    try {
      // 1. Verificar se já existe lead com este telefone na empresa
      const { data: existingLead } = await supabase
        .from('leads')
        .select('id')
        .eq('company_id', companyId)
        .eq('phone', leadPhone)
        .limit(1)
        .maybeSingle()

      let leadId: number

      if (existingLead) {
        leadId = existingLead.id
      } else {
        // 2. Criar lead automaticamente
        const newLead = await api.createLead({
          company_id: companyId,
          name: leadName || leadPhone,
          phone: leadPhone,
          origin: 'whatsapp',
        })
        leadId = newLead.id
      }

      // 3. Vincular lead_id à conversa
      await supabase
        .from('chat_conversations')
        .update({ lead_id: leadId })
        .eq('id', conversationId)

      // 4. Criar oportunidade no funil padrão (apenas se não existir)
      const { data: existingOpp } = await supabase
        .from('opportunities')
        .select('id')
        .eq('company_id', companyId)
        .eq('lead_id', leadId)
        .limit(1)
        .maybeSingle()

      if (!existingOpp) {
        const createdOpp = await crmService.createOpportunity({ leadId, companyId })

        // Disparar automação (fire-and-forget — nunca bloqueia a UI)
        if (createdOpp?.opportunityId) {
          supabase.auth.getSession().then(({ data: sessionData }) => {
            const token = sessionData.session?.access_token
            if (!token) return
            fetch('/api/automation/trigger-event', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({
                event_type: 'opportunity.created',
                company_id: companyId,
                data: {
                  opportunity_id: createdOpp.opportunityId,
                  lead_id:        leadId ?? null,
                  opportunity:    {},
                },
              }),
            }).catch(err => console.error('[ChatModalSimple] opportunity.created trigger failed:', err))
          }).catch(() => { /* sem sessão — ignora silenciosamente */ })
        }
      }
    } catch (err) {
      console.error('Erro ao criar lead/oportunidade automaticamente:', err)
    }
  }

  const refreshStartOptions = async (previousKey: string | null) => {
    const token = loadGeneration.current
    const [uazapi, official] = await Promise.all([
      fetchUazapiInstances(),
      loadOfficialInstances(token),
    ])
    if (!isCurrentLoad(token) || uazapi === null) return
    publishStartOptions(token, uazapi, official, previousKey)
  }

  const openAcceptedOfficial = async (instanceId: string) => {
    const token = loadGeneration.current
    const contact = leadPhone || leadName
    let group = await fetchUnifiedLeadGroup(companyId, leadId, contact)
    if (!isCurrentLoad(token)) return false
    if (!groupHasStartInstance(group, companyId, instanceId)) {
      group = await fetchUnifiedLeadGroup(companyId, leadId, contact)
    }
    if (!isCurrentLoad(token) || !groupHasStartInstance(group, companyId, instanceId)) return false
    return openUnifiedGroup(group, { provider: 'meta', instanceId })
  }

  const handleStartConversation = async () => {
    const option = startOptions.find((item) => item.key === selectedStartKey)
    if (!option || option.provider !== 'uazapi' || !leadPhone || acceptedInstanceId) return
    const token = loadGeneration.current

    try {
      setStartingConversation(true)
      setStartError(null)
      const conversation = await chatApi.createOrGetConversation(
        option.companyId,
        option.instanceId,
        leadPhone,
        leadName || undefined
      )
      if (!isCurrentLoad(token)) return

      if (!conversation.lead_id) {
        await ensureLeadAndOpportunity(conversation.id)
      }
      if (!isCurrentLoad(token)) return

      setConversationId(conversation.id)
      setNoConversation(false)
    } catch (err) {
      console.error('Erro ao iniciar conversa:', err)
      if (!isCurrentLoad(token)) return
      setStartError('Não foi possível iniciar a conversa. Verifique se a instância está conectada.')
      await refreshStartOptions(option.key)
    } finally {
      if (isCurrentLoad(token)) setStartingConversation(false)
    }
  }

  const sendOfficialTemplate = async (
    template: MetaWhatsAppTemplate,
    parameterValues: MetaTemplateParameterValues,
    headerPickerId?: string,
  ) => {
    const option = startOptions.find((item) => item.key === selectedStartKey)
    if (!option || option.provider !== 'meta' || officialSendLock.current) return
    const token = loadGeneration.current
    officialSendLock.current = true
    setStartingConversation(true)
    setStartError(null)
    try {
      await metaWhatsAppApi.requestFirstTemplate({
        companyId: option.companyId,
        instanceId: option.instanceId,
        leadId,
        templateName: template.name,
        templateLanguage: template.language,
        parameterValues,
        headerMediaAssetId: headerPickerId,
      })
      if (!isCurrentLoad(token)) return
      setAcceptedInstanceId(option.instanceId)
      setPickerOpen(false)
      const opened = await openAcceptedOfficial(option.instanceId)
      if (!opened && isCurrentLoad(token)) setStartError(OFFICIAL_ACCEPTED_NOT_OPENED)
    } catch (err) {
      if (isCurrentLoad(token)) officialSendLock.current = false
      if (!isCurrentLoad(token)) return
      setPickerOpen(false)
      setStartError(err instanceof Error && err.message
        ? err.message
        : 'Não foi possível enviar o modelo.')
      await refreshStartOptions(option.key)
    } finally {
      if (isCurrentLoad(token)) setStartingConversation(false)
    }
  }

  const handleStartAction = () => {
    if (acceptedInstanceId) {
      setStartingConversation(true)
      void openAcceptedOfficial(acceptedInstanceId)
        .finally(() => setStartingConversation(false))
      return
    }
    const option = startOptions.find((item) => item.key === selectedStartKey)
    if (!option) return
    if (option.provider === 'meta') {
      setPickerOpen(true)
      return
    }
    void handleStartConversation()
  }

  const renderNoConversationState = () => {
    const selected = startOptions.find((item) => item.key === selectedStartKey) ?? null
    return (
      <StartConversationPanel
        options={startOptions}
        selectedKey={selectedStartKey}
        officialStatus={officialLoadStatus}
        startError={startError}
        accepted={Boolean(acceptedInstanceId)}
        starting={startingConversation}
        actionLocked={pickerOpen}
        canSubmit={Boolean(leadPhone)}
        closeLabel={closeLabel}
        onSelect={(key) => {
          if (acceptedInstanceId) return
          if (key !== '' && !startOptions.some((item) => item.key === key)) return
          setSelectedStartKey(key)
          setStartError(null)
          setPickerOpen(false)
        }}
        onRetry={() => { void refreshStartOptions(selectedStartKey || null) }}
        onAction={handleStartAction}
        onClose={onClose}
      >
        {pickerOpen && selected?.provider === 'meta' && (
          <MetaTemplatePicker
            companyId={selected.companyId}
            instanceId={selected.instanceId}
            open={pickerOpen}
            sending={startingConversation}
            onClose={() => setPickerOpen(false)}
            onSend={sendOfficialTemplate}
            submitLabel="Iniciar contato"
          />
        )}
      </StartConversationPanel>
    )
  }

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
      <div className="bg-white rounded-lg shadow-2xl flex flex-col w-[min(70vw,calc(100vw-2rem))] h-[min(80dvh,calc(100dvh-2rem))] max-h-[calc(100dvh-2rem)]">
        {/* Header */}
        <div className="relative z-20 flex items-center justify-between gap-4 rounded-t-lg px-6 py-4 border-b border-gray-200 bg-gradient-to-r from-blue-50 to-indigo-50 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <h2 className="text-xl font-semibold text-gray-900 shrink-0">Chat do Lead</h2>
            {officialInstances.length > 0 && (conversationId || (unifiedTarget && unifiedTarget.provider !== 'meta')) && unifiedTarget?.provider !== 'meta' && (
              <button
                type="button"
                onClick={() => setProvider(provider === 'meta' ? 'uazapi' : 'meta')}
                className="px-3 py-1.5 rounded-lg border border-blue-600 text-sm text-blue-700"
              >
                Iniciar pela API Oficial
              </button>
            )}
            {unifiedGroup && unifiedTarget && unifiedGroup.conversations.length > 1 && (
              <select
                aria-label="Conexão da conversa"
                value={unifiedTarget.conversationId}
                onChange={(event) => handleSelectUnified(event.target.value)}
                className="min-w-0 max-w-[18rem] border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white"
              >
                {unifiedGroup.conversations.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.provider === 'meta' ? 'API Oficial' : 'WhatsApp'}
                    {row.contactPhone ? ` (${row.contactPhone})` : ''}
                  </option>
                ))}
              </select>
            )}
            {instanceOptions.length > 1 && conversationId && (
              <div className="min-w-0 w-72 max-w-[18rem]">
                <InstanceSelector
                  instances={instanceOptions.map(option => ({
                    ...option.instance,
                    phone_number: option.instance.phone_number || undefined,
                    profile_name: option.instance.profile_name || undefined,
                    profile_picture_url: option.instance.profile_picture_url || undefined,
                  }))}
                  selectedInstance={selectedInstanceId}
                  onSelectInstance={handleSelectLeadInstance}
                  showAllOption={false}
                />
              </div>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-white/50 rounded-lg transition-colors shrink-0"
            title="Fechar"
          >
            <X className="w-5 h-5 text-gray-600" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 flex overflow-hidden min-h-0 rounded-b-lg">
          {loading ? (
            <div className="flex-1 flex items-center justify-center">
              <div className="text-center">
                <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
                <p className="text-gray-600">Carregando conversa...</p>
              </div>
            </div>
          ) : error ? (
            <div className="flex-1 flex items-center justify-center">
              <div className="text-center max-w-md p-8">
                <div className="w-16 h-16 bg-yellow-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <svg className="w-8 h-8 text-yellow-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                  </svg>
                </div>
                <h3 className="text-lg font-semibold text-gray-900 mb-2">{error}</h3>
                <button
                  onClick={onClose}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                >
                  {closeLabel}
                </button>
              </div>
            </div>
          ) : noConversation ? (
            renderNoConversationState()
          ) : provider === 'meta' ? (
            <div className="flex-1 overflow-auto p-6">
              <StartOfficialContact
                companyId={companyId}
                leadId={leadId}
                instances={officialInstances}
                onAccepted={openAcceptedOfficial}
              />
            </div>
          ) : unifiedGroup && unifiedTarget ? (
            <>
              <div className="flex h-full min-h-0 min-w-0 flex-col bg-white" style={{ width: '60%' }}>
                <UnifiedChatPane
                  key={`${unifiedTarget.provider}:${unifiedTarget.conversationId}`}
                  companyId={companyId}
                  userId={userId}
                  group={unifiedGroup}
                  sendTarget={unifiedTarget}
                />
              </div>
              <div className="h-full min-h-0 overflow-hidden bg-white border-l border-gray-200" style={{ width: '40%' }}>
                <LeadPanel
                  key={unifiedTarget.conversationId}
                  conversationId={unifiedTarget.conversationId}
                  companyId={companyId}
                  userId={userId}
                  adapter={unifiedTarget.provider === 'meta' ? metaAdapter ?? undefined : undefined}
                />
              </div>
            </>
          ) : conversationId ? (
            <>
              {/* ChatArea - 60% */}
              <div className="flex h-full min-h-0 min-w-0 flex-col bg-white" style={{ width: '60%' }}>
                <ChatArea
                  key={conversationId}
                  conversationId={conversationId}
                  companyId={companyId}
                  userId={userId}
                />
              </div>

              {/* LeadPanel - 40% */}
              <div className="h-full min-h-0 overflow-hidden bg-white border-l border-gray-200" style={{ width: '40%' }}>
                <LeadPanel
                  key={conversationId}
                  conversationId={conversationId}
                  companyId={companyId}
                  userId={userId}
                />
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
