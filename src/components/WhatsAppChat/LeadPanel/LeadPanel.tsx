// =====================================================
// LEAD PANEL - COMPONENTE ISOLADO
// =====================================================
// Painel com informações do lead e agendamento
// NÃO MODIFICA componentes existentes

import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { chatApi } from '../../../services/chat/chatApi'
import { applyScheduleResult, scheduleProgressPercent, useChatScheduleUpload } from './scheduleMediaUpload'
import { LeadModal } from '../../LeadModal'
import { BibliotecaV2 } from './BibliotecaV2'
import { OpportunitiesSection } from './OpportunitiesSection'
import { InstanceSelector } from '../InstanceSelector'
import { UserSelector } from '../UserSelector'
import { supabase } from '../../../lib/supabase'
import { ensureCrossProviderConversation, resolveOutboundAction } from '../../../services/chat/outboundSwitch'
import type { Lead } from '../../../lib/supabase'
import { useLeadPermissions } from '../../../hooks/useLeadPermissions'
import { useAuth } from '../../../contexts/AuthContext'
import { api } from '../../../services/api'
import { createUazapiChannelAdapter } from './uazapiChannelAdapter'
import { MetaSchedulePanel } from './MetaSchedulePanel'
import { ExplicitLeadLinkSection } from './ExplicitLeadLinkSection'
import data from '@emoji-mart/data'
// @ts-ignore - tipos de emoji-mart podem não estar instalados
import Picker from '@emoji-mart/react'
import { ActivityModal } from '../../Calendar/ActivityModal'
import { TagSelectorPopover } from '../../TagSelectorPopover'
import { tagsApi } from '../../../services/tagsApi'
import { InternalNotes } from '../../InternalNotes'
import type { 
  ChatContact, 
  ChatScheduledMessage, 
  LeadPanelProps,
  ContactInfoForm,
  ScheduleMessageForm,
  OutboundTarget,
} from '../../../types/whatsapp-chat'
import type { AssociatedLeadSnapshot, ChannelCrmAdapter, ChannelCrmCapabilities } from '../../../types/channel-crm-adapter'
import type { LeadActivity } from '../../../types/calendar'

// =====================================================
// FUNÇÃO DE CONVERSÃO CHATCONTACT -> LEAD
// =====================================================

const convertChatContactToLead = (
  contact: ChatContact | null,
  phoneNumber: string,
  conversationData?: any,
  associatedLeadId?: number | null,
  responsibleUserId?: string | null
): Lead => {
  return {
    // Usa o ID real da tabela leads — contact.id é um identificador de chat,
    // não o PK da tabela leads, e parseInt de UUID retorna NaN (falsy),
    // fazendo LeadModal chamar createLead ao invés de updateLead.
    id: associatedLeadId ?? undefined,
    name: contact?.name || conversationData?.contact_name || '',
    email: contact?.email || '',
    phone: phoneNumber || contact?.phone_number || '',
    origin: 'whatsapp',
    status: 'novo',
    interest: '',
    // Usa o responsible_user_id real do lead no banco.
    // Sem isso, o modal enviaria null no update, sobrescrevendo o responsável
    // e causando violação de RLS (42501) em empresas com restrict_leads_to_owner = true.
    responsible_user_id: responsibleUserId || '',
    visitor_id: '',
    record_type: 'Lead',
    
    // Campos vazios para serem preenchidos no modal
    instagram: '',
    linkedin: '',
    tiktok: '',
    cargo: '',
    poder_investimento: '',
    data_nascimento: '',
    cep: '',
    estado: '',
    cidade: '',
    endereco: '',
    numero: '',
    bairro: '',
    complemento: '',
    campanha: '',
    conjunto_anuncio: '',
    anuncio: '',
    
    // Dados da empresa se disponíveis
    company_name: conversationData?.company_name || '',
    company_cnpj: '',
    company_razao_social: '',
    company_nome_fantasia: '',
    company_cep: '',
    company_cidade: '',
    company_estado: '',
    company_endereco: '',
    company_telefone: '',
    company_email: '',
    company_site: '',
    lead_custom_values: []
  };
};

// =====================================================
// COMPONENTE PRINCIPAL
// =====================================================

export const LeadPanel: React.FC<LeadPanelProps> = ({
  conversationId,
  companyId,
  userId,
  onLeadSaved,
  adapter,
  outboundTargets,
  onOutboundConversation,
}) => {
  const { t } = useTranslation('chat')
  const [contact, setContact] = useState<ChatContact | null>(null)
  const [scheduledMessages, setScheduledMessages] = useState<ChatScheduledMessage[]>([])
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<'info' | 'schedule' | 'biblioteca' | 'notas'>('info')
  const [conversation, setConversation] = useState<any>(null)
  const [averageResponseTime, setAverageResponseTime] = useState<string>('--')
  const [associatedLead, setAssociatedLead] = useState<{id: number, name: string, phone?: string, email?: string, responsible_user_id?: string | null} | null>(null)
  
  // Estados para o LeadModal
  const [showLeadModal, setShowLeadModal] = useState(false)
  const [leadForEdit, setLeadForEdit] = useState<Lead | null>(null)

  // Estado do resumo de IA
  const [summarizing, setSummarizing] = useState(false)
  const [summaryError, setSummaryError] = useState<string | null>(null)
  const [summarySuccess, setSummarySuccess] = useState(false)
  const [messageLimit, setMessageLimit] = useState<number>(100)
  const [linkNotice, setLinkNotice] = useState<string | null>(null)

  const resolvedAdapter = useMemo(
    () => adapter ?? createUazapiChannelAdapter({ conversationId, companyId }),
    [adapter, conversationId, companyId]
  )
  const adapterRef = useRef(resolvedAdapter)
  adapterRef.current = resolvedAdapter

  // Geração da requisição, não dos IDs: o mesmo contexto pode recarregar várias vezes.
  // O ref só muda em fetchData, no cleanup confirmado e no unmount.
  const requestGenerationRef = useRef(0)
  const contextEpochRef = useRef(0)
  const mountedRef = useRef(true)

  const contextIdentity = `${conversationId}\0${companyId}`
  const [trackedContext, setTrackedContext] = useState<{
    identity: string
    adapter: ChannelCrmAdapter
  }>({ identity: contextIdentity, adapter: resolvedAdapter })

  const clearChannelSnapshot = () => {
    setConversation(null)
    setContact(null)
    setAssociatedLead(null)
    setScheduledMessages([])
    setAverageResponseTime('--')
  }

  // Limpa antes do paint quando conversa, empresa ou adapter mudam.
  // O setState durante o render é descartado junto com um render abortado.
  if (
    trackedContext.identity !== contextIdentity ||
    trackedContext.adapter !== resolvedAdapter
  ) {
    setTrackedContext({ identity: contextIdentity, adapter: resolvedAdapter })
    setLoading(Boolean(conversationId && companyId))
    clearChannelSnapshot()
    setSummaryError(null)
    setSummarySuccess(false)
    setShowLeadModal(false)
    setLeadForEdit(null)
    setLinkNotice(null)
  }

  // =====================================================
  // BUSCAR DADOS
  // =====================================================
  // Sem adapter na prop, resolvedAdapter é o UazapiChannelAdapter.

  const fetchData = useCallback(async () => {
    const generation = ++requestGenerationRef.current
    const channelAdapter = adapterRef.current
    const stillCurrent = () =>
      mountedRef.current && requestGenerationRef.current === generation

    setLoading(true)
    clearChannelSnapshot()

    try {
      const convData = await channelAdapter.loadConversation()
      if (!stillCurrent()) return
      const conv = convData ?? null

      if (!conv) {
        clearChannelSnapshot()
        return
      }

      const contactData = await channelAdapter.loadContact(conv.contact_phone)
      if (!stillCurrent()) return

      let leadData: AssociatedLeadSnapshot | null = null
      try {
        leadData = await channelAdapter.resolveAssociatedLead(conv)
      } catch (error) {
        console.error('Erro ao buscar lead associado:', error)
        leadData = null
      }
      if (!stillCurrent()) return

      const avgTime = await channelAdapter.getAverageResponseTime()
      if (!stillCurrent()) return

      const scheduledData = channelAdapter.capabilities.supportsScheduledWhatsApp
        ? await channelAdapter.loadScheduledMessages()
        : []
      if (!stillCurrent()) return

      setConversation(conv)
      setContact(contactData)
      setAssociatedLead(leadData)
      setAverageResponseTime(avgTime)
      setScheduledMessages(scheduledData)
    } catch (error) {
      console.error('Error fetching lead data:', error)
      if (!stillCurrent()) return
      clearChannelSnapshot()
    } finally {
      if (stillCurrent()) setLoading(false)
    }
  }, [])

  useLayoutEffect(() => {
    mountedRef.current = true
    if (conversationId && companyId) {
      void fetchData()
    } else {
      requestGenerationRef.current += 1
    }

    return () => {
      mountedRef.current = false
      contextEpochRef.current += 1
      requestGenerationRef.current += 1
    }
  }, [conversationId, companyId, resolvedAdapter, fetchData])

  useEffect(() => {
    if (
      activeTab === 'biblioteca' &&
      !resolvedAdapter.capabilities.supportsConversationMediaLibrary &&
      !resolvedAdapter.capabilities.supportsCompanyMediaLibrary
    ) {
      setActiveTab('info')
    }
  }, [activeTab, resolvedAdapter])

  // =====================================================
  // RESUMO DE IA
  // =====================================================

  const handleSummarize = useCallback(async () => {
    if (!adapterRef.current.capabilities.supportsAiSummarize) return
    if (summarizing) return
    const contextEpoch = contextEpochRef.current
    const stillSameContext = () =>
      mountedRef.current && contextEpochRef.current === contextEpoch
    setSummarizing(true)
    setSummaryError(null)
    setSummarySuccess(false)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('Sessão inválida')

      const response = await fetch('/api/chat/summarize-lead-note', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        // company_id NÃO é enviado — derivado no backend
        body: JSON.stringify({ conversation_id: conversationId, message_limit: messageLimit }),
      })

      const result = await response.json().catch(() => ({}))

      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Erro ao gerar resumo')
      }

      if (!stillSameContext()) return
      setSummarySuccess(true)
      setTimeout(() => {
        if (mountedRef.current && contextEpochRef.current === contextEpoch) {
          setSummarySuccess(false)
        }
      }, 4000)
      // Recarregar notas para exibir a nova nota de IA
      void fetchData()
    } catch (err: any) {
      if (!stillSameContext()) return
      setSummaryError(err?.message || 'Erro ao gerar resumo')
      setTimeout(() => {
        if (mountedRef.current && contextEpochRef.current === contextEpoch) {
          setSummaryError(null)
        }
      }, 6000)
    } finally {
      if (mountedRef.current) setSummarizing(false)
    }
  }, [summarizing, conversationId, messageLimit, fetchData])

  // =====================================================
  // LOADING STATE
  // =====================================================

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-blue-600 mx-auto mb-2"></div>
          <p className="text-sm text-gray-600">{t('leadPanel.loading')}</p>
        </div>
      </div>
    )
  }

  // =====================================================
  // RENDER
  // =====================================================

  return (
    <div className="flex flex-col h-full min-h-0 bg-white overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-gray-200">
        <div className="flex space-x-1">
          <button
            onClick={() => setActiveTab('info')}
            className={`flex-1 px-2 py-2 text-xs font-medium rounded-lg transition-colors ${
              activeTab === 'info'
                ? 'bg-blue-100 text-blue-700'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            {t('leadPanel.tabs.info')}
          </button>
          <button
            onClick={() => setActiveTab('schedule')}
            className={`flex-1 px-2 py-2 text-xs font-medium rounded-lg transition-colors ${
              activeTab === 'schedule'
                ? 'bg-blue-100 text-blue-700'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            {t('leadPanel.tabs.schedule')}
          </button>
          {(resolvedAdapter.capabilities.supportsCompanyMediaLibrary
            || resolvedAdapter.capabilities.supportsConversationMediaLibrary) && (
            <button
              onClick={() => setActiveTab('biblioteca')}
              className={`flex-1 px-2 py-2 text-xs font-medium rounded-lg transition-colors ${
                activeTab === 'biblioteca'
                  ? 'bg-blue-100 text-blue-700'
                  : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              {t('leadPanel.tabs.library')}
            </button>
          )}
          <button
            onClick={() => setActiveTab('notas')}
            className={`flex-1 px-2 py-2 text-xs font-medium rounded-lg transition-colors ${
              activeTab === 'notas'
                ? 'bg-blue-100 text-blue-700'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            Notas
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {activeTab === 'info' ? (
          <>
            {linkNotice && (
              <p className="mx-4 mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                {linkNotice}
              </p>
            )}
            {resolvedAdapter.capabilities.supportsExplicitLink
              && conversation
              && conversation.lead_id == null
              && !associatedLead
              && resolvedAdapter.searchLinkableLeads
              && resolvedAdapter.linkExplicitLead && (
              <ExplicitLeadLinkSection
                key={`${companyId}:${conversationId}`}
                searchLeads={resolvedAdapter.searchLinkableLeads}
                linkLead={resolvedAdapter.linkExplicitLead}
                expectedLeadId={conversation?.lead_id ?? null}
                getContextEpoch={() => contextEpochRef.current}
                onLinked={fetchData}
                onNotice={setLinkNotice}
              />
            )}
          <ContactInfo
            contact={contact}
            conversation={conversation}
            companyId={companyId}
            onUpdate={fetchData}
            onOpenLeadModal={(leadData) => {
              setLeadForEdit(leadData)
              setShowLeadModal(true)
            }}
            averageResponseTime={averageResponseTime}
            associatedLeadId={associatedLead?.id ?? null}
            associatedLeadResponsibleUserId={associatedLead?.responsible_user_id ?? null}
            capabilities={resolvedAdapter.capabilities}
            sourceProvider={resolvedAdapter.channel}
            outboundTargets={outboundTargets}
            onOutboundConversation={onOutboundConversation}
          />
          </>
        ) : activeTab === 'schedule' ? (
          conversation?.instance_id ? (
            <ScheduleMessages
              conversationId={conversationId}
              companyId={companyId}
              userId={userId}
              instanceId={conversation.instance_id}
              scheduledMessages={scheduledMessages}
              onUpdate={fetchData}
              conversation={conversation}
              contact={contact}
              associatedLead={associatedLead}
              schedulingEnabled={resolvedAdapter.capabilities.supportsScheduledWhatsApp}
              scheduleChannel={resolvedAdapter.channel}
            />
          ) : (
            <div className="p-8 text-center">
              <div className="inline-flex items-center justify-center w-16 h-16 mb-4 rounded-full bg-blue-100">
                <svg className="w-8 h-8 text-blue-600 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
              </div>
              <p className="text-sm text-gray-600">{t('leadPanel.loadingConversation')}</p>
            </div>
          )
        ) : activeTab === 'biblioteca' && (
          resolvedAdapter.capabilities.supportsCompanyMediaLibrary
          || resolvedAdapter.capabilities.supportsConversationMediaLibrary
        ) ? (
          <BibliotecaV2
            conversationId={conversationId}
            companyId={companyId}
            leadId={contact?.id}
            conversationMediaEnabled={resolvedAdapter.capabilities.supportsConversationMediaLibrary}
          />
        ) : activeTab === 'notas' ? (
          associatedLead?.id ? (
            <div className="flex flex-col h-full">
              {/* Botão Resumir com IA — só aparece quando conversation.lead_id existe */}
              {conversation?.lead_id && resolvedAdapter.capabilities.supportsAiSummarize && (
                <div className="px-4 pt-3 pb-0 flex flex-col gap-2">
                  {/* Seletor de quantidade de mensagens */}
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs text-gray-500 flex-shrink-0">
                      Mensagens para resumir
                    </label>
                    <select
                      value={messageLimit}
                      onChange={e => setMessageLimit(Number(e.target.value))}
                      disabled={summarizing}
                      className="text-xs text-gray-700 border border-gray-200 rounded-md px-2 py-1 bg-white focus:outline-none focus:ring-1 focus:ring-purple-400 disabled:opacity-50"
                    >
                      <option value={50}>50 mensagens</option>
                      <option value={100}>100 mensagens (padrão)</option>
                      <option value={200}>200 mensagens</option>
                      <option value={300}>300 mensagens</option>
                    </select>
                  </div>
                  <button
                    onClick={handleSummarize}
                    disabled={summarizing}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 text-sm font-medium text-purple-700 bg-purple-50 border border-purple-200 rounded-lg hover:bg-purple-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    title="Gerar resumo da conversa com IA e salvar como nota"
                  >
                    {summarizing ? (
                      <>
                        <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                        </svg>
                        Gerando resumo...
                      </>
                    ) : summarySuccess ? (
                      <>
                        <svg className="w-4 h-4 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                        <span className="text-green-700">Resumo salvo!</span>
                      </>
                    ) : (
                      <>
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
                        </svg>
                        Resumir com IA
                      </>
                    )}
                  </button>
                  <p className="text-[11px] text-gray-400 text-center leading-tight">
                    Use com moderação, este recurso desconta créditos de IA do seu plano.
                  </p>
                  {summaryError && (
                    <p className="text-xs text-red-600 text-center">{summaryError}</p>
                  )}
                </div>
              )}
              <InternalNotes
                key={`notes-${conversationId}-${summarySuccess}`}
                companyId={companyId}
                leadId={associatedLead.id}
              />
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 p-8 text-center text-sm text-gray-400">
              <p>Nenhum lead associado a esta conversa.</p>
              <p className="text-xs">Associe um lead para adicionar notas internas.</p>
            </div>
          )
        ) : null}
      </div>

      {/* LeadModal */}
      {showLeadModal && (
        <LeadModal
          isOpen={showLeadModal}
          onClose={() => {
            setShowLeadModal(false)
            setLeadForEdit(null)
          }}
          lead={leadForEdit}
          onSave={async () => {
            const contextEpoch = contextEpochRef.current
            await fetchData()
            if (!mountedRef.current || contextEpochRef.current !== contextEpoch) return
            onLeadSaved?.()
            setShowLeadModal(false)
            setLeadForEdit(null)
          }}
        />
      )}
    </div>
  )
}

// =====================================================
// COMPONENTE INFORMAÇÕES DO CONTATO
// =====================================================

interface ContactInfoProps {
  contact: ChatContact | null
  conversation: any
  companyId: string
  onUpdate: () => void
  onOpenLeadModal: (leadData: Lead) => void
  averageResponseTime: string
  /** ID numérico do lead na tabela leads (associatedLead.id). Null se lead não cadastrado. */
  associatedLeadId: number | null
  /** responsible_user_id do lead no banco. Necessário para não sobrescrever com null no modal. */
  associatedLeadResponsibleUserId?: string | null
  capabilities: ChannelCrmCapabilities
  sourceProvider?: 'uazapi' | 'meta'
  outboundTargets?: OutboundTarget[]
  onOutboundConversation?: (target: {
    provider: 'uazapi' | 'meta'
    conversationId: string
    instanceId: string
  }) => void
}

const ContactInfo: React.FC<ContactInfoProps> = ({
  contact,
  conversation,
  companyId,
  onUpdate,
  onOpenLeadModal,
  averageResponseTime,
  associatedLeadId,
  associatedLeadResponsibleUserId,
  capabilities,
  sourceProvider = 'uazapi',
  outboundTargets,
  onOutboundConversation,
}) => {
  const { t } = useTranslation('chat')
  const [editing, setEditing] = useState(false)
  const [formData, setFormData] = useState<ContactInfoForm>({
    name: '',
    email: '',
    lead_source: '',
    deal_value: 0,
    notes: '',
    tags: [],
    custom_fields: {}
  })
  const [tagPopoverOpen, setTagPopoverOpen] = useState(false)
  const tagButtonRef = useRef<HTMLButtonElement>(null)
  const [leadTagNames, setLeadTagNames] = useState<string[]>([])
  const [leadTagLoad, setLeadTagLoad] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')

  // Estados para seletor de instância
  const [availableInstances, setAvailableInstances] = useState<any[]>([])
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>('')
  const [loadingInstances, setLoadingInstances] = useState(false)
  const [changingInstance, setChangingInstance] = useState(false)

  // Estados para seletor de responsável
  const [companyUsers, setCompanyUsers] = useState<any[]>([])
  const [loadingUsers, setLoadingUsers] = useState(false)
  const [changingResponsible, setChangingResponsible] = useState(false)
  const [originalResponsibleId, setOriginalResponsibleId] = useState<string | null>(null)
  const [responsibleChangeSuccess, setResponsibleChangeSuccess] = useState(false)
  const [currentLeadId, setCurrentLeadId] = useState<number | null>(null)
  const [currentResponsibleId, setCurrentResponsibleId] = useState<string>('')
  
  // Hook de permissões
  const { canEditLead, canAssignLead, canReassignOwnLeads, currentUserId } = useLeadPermissions()
  const allowAnyAssign = canAssignLead()
  const allowOwnReassign = canReassignOwnLeads()
  const ownsCurrentLead =
    Boolean(currentLeadId) &&
    Boolean(currentUserId) &&
    originalResponsibleId === currentUserId
  const canChangeResponsible = allowAnyAssign || (allowOwnReassign && ownsCurrentLead)

  // FASE 5ZD: detectar seller restrito para filtrar instâncias disponíveis
  const { currentRole, company, user } = useAuth()
  const isRestrictedSeller =
    (company?.chat_visibility_by_assigned_to ?? false) && currentRole === 'seller'

  useEffect(() => {
    if (contact) {
      setFormData({
        name: contact.name || '',
        email: contact.email || '',
        lead_source: contact.lead_source || '',
        deal_value: contact.deal_value || 0,
        notes: contact.notes || '',
        tags: contact.tags || [],
        custom_fields: contact.custom_fields || {}
      })
    }
  }, [contact])

  // Tags visíveis vêm do lead já resolvido, a mesma leitura do modal.
  // Não entram no formulário salvo em chat_contacts.
  useEffect(() => {
    let active = true
    if (!associatedLeadId) {
      setLeadTagNames([])
      setLeadTagLoad('idle')
      return () => {
        active = false
      }
    }

    setLeadTagNames([])
    setLeadTagLoad('loading')
    tagsApi.getLeadTags(associatedLeadId)
      .then((tags) => {
        if (!active) return
        setLeadTagNames(tags.map((tag) => tag.name).filter((name) => name.length > 0))
        setLeadTagLoad('ready')
      })
      .catch(() => {
        if (!active) return
        setLeadTagNames([])
        setLeadTagLoad('error')
      })

    return () => {
      active = false
    }
  }, [associatedLeadId, companyId])

  // Carregar instâncias disponíveis
  useEffect(() => {
    if (outboundTargets) {
      setAvailableInstances(outboundTargets)
      setSelectedInstanceId(conversation?.instance_id || outboundTargets[0]?.id || '')
      setLoadingInstances(false)
      return
    }
    const loadInstances = async () => {
      if (!capabilities.canChangeConversationInstance || !companyId) return
      
      try {
        setLoadingInstances(true)
        const allInstances = await chatApi.getCompanyInstances(companyId)

        // FASE 5ZE: seller restrito vê instâncias próprias OU available_to_all = true
        const instances = isRestrictedSeller
          ? allInstances.filter(
              (i: any) =>
                i.assigned_user_id === user?.id ||
                i.available_to_all === true
            )
          : allInstances

        setAvailableInstances(instances)
        
        // Pré-selecionar instância atual da conversa
        if (conversation?.instance_id) {
          setSelectedInstanceId(conversation.instance_id)
        } else if (instances.length > 0) {
          setSelectedInstanceId(instances[0].id)
        }
      } catch (error) {
        console.error('Error loading instances:', error)
      } finally {
        setLoadingInstances(false)
      }
    }
    
    loadInstances()
  }, [outboundTargets, capabilities.canChangeConversationInstance, companyId, conversation?.instance_id, isRestrictedSeller, user?.id])

  // Carregar usuários da empresa para atribuição de responsável
  // Usa get_assignable_users (acessível a qualquer membro ativo, incluindo manager/seller)
  useEffect(() => {
    const loadCompanyUsers = async () => {
      if (!companyId) return
      
      try {
        setLoadingUsers(true)
        const ownOnly = canReassignOwnLeads() && !canAssignLead()
        const { data, error } = ownOnly
          ? await supabase.rpc('get_reassign_own_lead_targets', {
              p_company_id: companyId
            })
          : await supabase.rpc('get_assignable_users', {
              p_company_id: companyId
            })
        
        if (error) throw error
        setCompanyUsers(data || [])
      } catch (error) {
        console.error('Error loading company users:', error)
        setCompanyUsers([])
      } finally {
        setLoadingUsers(false)
      }
    }
    
    loadCompanyUsers()
  }, [companyId, allowAnyAssign, allowOwnReassign])

  // Buscar informações do lead atual.
  // O fallback por telefone é operação do canal. Sem a capability, o painel
  // usa somente o lead já resolvido pelo adapter.
  useEffect(() => {
    if (!capabilities.supportsPhoneFallback) {
      setCurrentLeadId(associatedLeadId)
      setCurrentResponsibleId(associatedLeadResponsibleUserId || '')
      setOriginalResponsibleId(associatedLeadResponsibleUserId ?? null)
      return
    }

    const loadLeadInfo = async () => {
      if (!conversation?.contact_phone || !companyId) return
      
      try {
        const normalizedPhone = conversation.contact_phone.replace(/\D/g, '')

        // Fallback para variação do nono dígito brasileiro (área 11-99)
        // Uazapi pode entregar com ou sem o nono dígito; o lead pode ter sido salvo diferente
        const getAlternativePhone = (phone: string): string | null => {
          if (!phone.startsWith('55')) return null
          if (phone.length === 13 && phone[4] === '9') {
            // 5599991126548 → 559991126548 (remove o nono dígito)
            return phone.slice(0, 4) + phone.slice(5)
          }
          if (phone.length === 12) {
            // 559991126548 → 5599991126548 (adiciona o nono dígito)
            return phone.slice(0, 4) + '9' + phone.slice(4)
          }
          return null
        }

        const queryLead = async (phone: string) => {
          const { data, error } = await supabase
            .from('leads')
            .select('id, responsible_user_id, phone')
            .eq('company_id', companyId)
            .eq('phone_normalized', phone)
            .is('deleted_at', null)
            .maybeSingle()
          if (error) throw error
          return data
        }

        // Tentar com o telefone original primeiro; se não achar, tentar variação do nono dígito
        let matchingLead = await queryLead(normalizedPhone)
        if (!matchingLead) {
          const altPhone = getAlternativePhone(normalizedPhone)
          if (altPhone) matchingLead = await queryLead(altPhone)
        }
        
        if (matchingLead) {
          setCurrentLeadId(matchingLead.id)
          setCurrentResponsibleId(matchingLead.responsible_user_id || '')
          setOriginalResponsibleId(matchingLead.responsible_user_id || null)
        } else {
          setCurrentLeadId(null)
          setCurrentResponsibleId('')
          setOriginalResponsibleId(null)
        }
      } catch (error) {
        console.error('Error loading lead info:', error)
      }
    }
    
    loadLeadInfo()
  }, [
    capabilities.supportsPhoneFallback,
    associatedLeadId,
    associatedLeadResponsibleUserId,
    conversation?.contact_phone,
    companyId,
  ])

  const handleSave = async () => {
    if (!capabilities.supportsContactUpdateByPhone || !conversation) return

    try {
      await chatApi.updateContactInfo(companyId, conversation.contact_phone, formData)
      setEditing(false)
      onUpdate()
    } catch (error) {
      console.error('Error updating contact:', error)
    }
  }

  // Função para trocar instância
  const handleChangeInstance = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (!capabilities.canChangeConversationInstance && !outboundTargets?.length) return
    const newInstanceId = e.target.value
    
    if (!conversation?.id || !companyId) return
    
    // Se for a mesma instância, apenas atualizar estado
    if (newInstanceId === conversation.instance_id) {
      setSelectedInstanceId(newInstanceId)
      return
    }
    
    // Buscar nome da nova instância
    const newInstance = availableInstances.find(i => i.id === newInstanceId)
    if (!newInstance) return

    const action = resolveOutboundAction(
      sourceProvider,
      newInstance.provider ?? 'uazapi',
      capabilities.canChangeConversationInstance,
    )
    if (action === 'ignore') return

    const confirmed = window.confirm(
      t('leadPanel.contact.confirmChangeInstance', { name: newInstance.instance_name })
    )
    if (!confirmed) return

    if (action === 'ensure') {
      try {
        setChangingInstance(true)
        const { data: { session } } = await supabase.auth.getSession()
        if (!session?.access_token) throw new Error('forbidden')
        const targetProvider = newInstance.provider ?? 'uazapi'
        const ensured = await ensureCrossProviderConversation({
          companyId,
          sourceProvider,
          sourceConversationId: conversation.id,
          targetProvider,
          targetInstanceId: newInstanceId,
          accessToken: session.access_token,
        })
        if (!ensured.ok) {
          alert(ensured.error === 'conflict'
            ? 'A conversa destino já está vinculada a outro lead.'
            : 'Não foi possível abrir a conversa nesta instância.')
          setSelectedInstanceId(conversation.instance_id)
          return
        }
        setSelectedInstanceId(ensured.target.instanceId)
        onOutboundConversation?.(ensured.target)
      } catch {
        alert('Não foi possível abrir a conversa nesta instância.')
        setSelectedInstanceId(conversation.instance_id)
      } finally {
        setChangingInstance(false)
      }
      return
    }

    try {
      setChangingInstance(true)
      
      // Primeira chamada — sem resolução de conflito (comportamento padrão)
      const { data, error } = await chatApi.supabase.rpc('change_conversation_instance', {
        p_conversation_id: conversation.id,
        p_new_instance_id: newInstanceId,
        p_company_id: companyId
      })
      
      if (error) throw error
      
      if (data?.success) {
        setSelectedInstanceId(newInstanceId)
        if (data?.archived_conversation_id) {
          alert('Instância alterada com sucesso. A conversa anterior com esta instância foi arquivada.')
        } else {
          alert(t('leadPanel.contact.instanceChangedSuccess'))
        }
        await onUpdate()
      } else if (data?.conflict_conversation_id) {
        // Conflito detectado — solicitar confirmação explícita antes de arquivar
        const resolveConfirmed = window.confirm(
          'Já existe uma conversa com este contato nesta instância. Deseja arquivar a conversa existente e mover esta conversa para a instância selecionada?'
        )
        
        if (!resolveConfirmed) {
          // Usuário cancelou — reverter seleção sem alterar dados
          if (conversation?.instance_id) {
            setSelectedInstanceId(conversation.instance_id)
          }
          return
        }
        
        // Segunda chamada — com resolução explícita de conflito
        const { data: resolveData, error: resolveError } = await chatApi.supabase.rpc('change_conversation_instance', {
          p_conversation_id: conversation.id,
          p_new_instance_id: newInstanceId,
          p_company_id: companyId,
          p_resolve_conflict: true
        })
        
        if (resolveError) throw resolveError
        
        if (resolveData?.success) {
          setSelectedInstanceId(newInstanceId)
          alert('Instância alterada com sucesso. A conversa anterior com esta instância foi arquivada.')
          await onUpdate()
        } else {
          throw new Error(resolveData?.error || t('leadPanel.contact.instanceChangeFailedShort'))
        }
      } else {
        throw new Error(data?.error || t('leadPanel.contact.instanceChangeFailedShort'))
      }
    } catch (error: any) {
      console.error('Error changing instance:', error)
      alert(
        t('leadPanel.contact.instanceChangeError', {
          error: error.message || t('leadPanel.contact.unknownError')
        })
      )
      
      // Reverter seleção
      if (conversation?.instance_id) {
        setSelectedInstanceId(conversation.instance_id)
      }
    } finally {
      setChangingInstance(false)
    }
  }

  // Função para trocar responsável
  const handleChangeResponsible = async (newResponsibleId: string) => {
    if (!companyId || !conversation?.contact_phone) return
    if (!canChangeResponsible) {
      alert(t('leadPanel.contact.permissionDenied'))
      return
    }
    if (!allowAnyAssign && !currentLeadId) {
      alert(t('leadPanel.contact.permissionDenied'))
      return
    }
    if (!currentLeadId && !capabilities.supportsAutoCreateOnAssign) return

    setChangingResponsible(true)
    setResponsibleChangeSuccess(false)
    
    try {
      // Se não tem lead, criar um novo somente quando o canal permite.
      if (!currentLeadId) {
        const leadData: any = {
          company_id: companyId,
          name: contact?.name || conversation?.contact_name || t('conversationItem.leadNoName'),
          phone: conversation.contact_phone,
          origin: 'whatsapp',
          status: 'novo',
          responsible_user_id: newResponsibleId || null
        }
        
        // Só adicionar email se existir (evitar constraint valid_email)
        if (contact?.email && contact.email.trim() !== '') {
          leadData.email = contact.email
        }
        
        const newLead = await api.createLead(leadData)
        
        if (newLead && newLead.id) {
          setCurrentLeadId(newLead.id)
          setCurrentResponsibleId(newResponsibleId)
          setOriginalResponsibleId(newResponsibleId)
          setResponsibleChangeSuccess(true)
          setTimeout(() => setResponsibleChangeSuccess(false), 3000)
          await onUpdate()
        }
      } else {
        const leadData = { id: currentLeadId, responsible_user_id: currentResponsibleId, company_id: companyId }
        
        if (!canEditLead(leadData)) {
          alert(t('leadPanel.contact.permissionDenied'))
          return
        }
        
        const updateData = {
          responsible_user_id: newResponsibleId || null,
          company_id: companyId
        }
        
        await api.updateLead(currentLeadId, updateData)

        // [chat-sync] Fire-and-forget: propagar responsável para conversas do lead.
        // Não bloqueia UX, nunca lança erro, nunca chega ao catch principal.
        const normalizedResponsibleId =
          newResponsibleId && newResponsibleId.trim() !== '' ? newResponsibleId : null

        if (capabilities.supportsChatAssignmentSync && currentLeadId) {
          supabase.auth.getSession().then(({ data: sessionData }) => {
            const syncToken = sessionData.session?.access_token
            if (!syncToken) return
            fetch('/api/leads/sync-chat-assignment', {
              method:  'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${syncToken}` },
              body:    JSON.stringify({ leadId: currentLeadId, responsibleUserId: normalizedResponsibleId ?? null }),
            }).catch(() => {})
          }).catch(() => {})
        }

        // Atualizar estado local
        setCurrentResponsibleId(newResponsibleId)
        
        // Feedback de sucesso
        setResponsibleChangeSuccess(true)
        setTimeout(() => setResponsibleChangeSuccess(false), 3000)
      }
    } catch (error: any) {
      console.error('❌ ERRO DETALHADO:', {
        message: error?.message,
        stack: error?.stack,
        response: error?.response,
        data: error?.response?.data,
        error: error
      })
      alert(t('leadPanel.contact.responsibleUpdateError'))
      
      // Reverter seleção
      setCurrentResponsibleId(originalResponsibleId || '')
    } finally {
      setChangingResponsible(false)
    }
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Seção de Oportunidades - limitada à altura do painel, não da janela */}
      {conversation?.contact_phone && !(capabilities.supportsExplicitLink && conversation.lead_id == null) && (
        <div className="flex-shrink-0 overflow-y-auto max-h-[40%] min-h-0 px-4 pt-4">
          <OpportunitiesSection
            leadId={conversation.lead_id}
            phoneNumber={conversation.contact_phone}
            leadName={contact?.name || conversation?.contact_name || t('leadPanel.contact.leadDefaultName')}
            companyId={companyId}
            conversationId={conversation.id}
          />
        </div>
      )}

      {/* Divisor visual */}
      {conversation?.contact_phone && !(capabilities.supportsExplicitLink && conversation.lead_id == null) && (
        <div className="border-t border-gray-200 mx-4 my-4" />
      )}

      {/* Campos Fixos - Sempre Visíveis */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-4 space-y-6">
        {/* Tags do Lead */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-gray-500 uppercase tracking-wide flex items-center gap-2">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" />
              </svg>
              {t('leadPanel.contact.tags')}
            </label>
            <button
              onClick={() => {
                if (contact && conversation) {
                  const leadData = convertChatContactToLead(contact, conversation.contact_phone, conversation, associatedLeadId, associatedLeadResponsibleUserId)
                  onOpenLeadModal(leadData)
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-green-500 hover:bg-green-600 rounded-lg transition-all duration-150"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
              </svg>
              {t('leadPanel.contact.editLeadFull')}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {leadTagLoad === 'error' ? (
              <span className="text-xs text-gray-400 italic">{t('leadPanel.contact.tagsLoadError')}</span>
            ) : leadTagLoad === 'ready' && leadTagNames.length > 0 ? (
              leadTagNames.map((tagName) => (
                <span
                  key={tagName}
                  className="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-blue-50 text-blue-700"
                >
                  {tagName}
                </span>
              ))
            ) : leadTagLoad === 'loading' ? null : (
              <span className="text-xs text-gray-400 italic">{t('leadPanel.contact.noTags')}</span>
            )}

            <button
              ref={tagButtonRef}
              type="button"
              disabled={!associatedLeadId}
              onClick={() => associatedLeadId && setTagPopoverOpen(true)}
              title={associatedLeadId ? t('leadPanel.contact.tagManageTitle') : t('leadPanel.contact.tagManageDisabledTitle')}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs border border-dashed border-gray-300 text-gray-400 hover:border-blue-400 hover:text-blue-500 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {t('leadPanel.contact.addTag')}
            </button>
          </div>

          {tagPopoverOpen && associatedLeadId && (
            <TagSelectorPopover
              leadId={associatedLeadId}
              companyId={companyId}
              anchorRef={tagButtonRef}
              onTagsChanged={(names) => {
                setLeadTagNames(names)
                setLeadTagLoad('ready')
              }}
              onClose={() => setTagPopoverOpen(false)}
            />
          )}
        </div>

        { (outboundTargets ? outboundTargets.length > 0 : capabilities.canChangeConversationInstance) && (
        <div className="space-y-2">
          <label className="text-xs font-medium text-gray-500 uppercase tracking-wide flex items-center gap-2">
            <img src="/images/emails/wpp.png" alt="WhatsApp" className="w-4 h-4" />
            {t('leadPanel.contact.sendingInstance')}
          </label>
          
          {loadingInstances ? (
            <div className="text-sm text-gray-500">{t('leadPanel.loading')}</div>
          ) : availableInstances.length === 0 ? (
            <div className="text-sm text-gray-500">{t('leadPanel.contact.noInstances')}</div>
          ) : (
            <>
              <InstanceSelector
                instances={availableInstances}
                selectedInstance={selectedInstanceId}
                onSelectInstance={(id) => {
                  const event = { target: { value: id } } as React.ChangeEvent<HTMLSelectElement>
                  handleChangeInstance(event)
                }}
                showAllOption={false}
                className={changingInstance ? 'opacity-50 pointer-events-none' : ''}
              />
              
              {/* Apenas aviso se instância foi alterada */}
              {selectedInstanceId && selectedInstanceId !== conversation?.instance_id && (
                <div className="flex items-start gap-2 text-xs text-amber-600 bg-amber-50/50 px-2 py-1.5 rounded">
                  <span>⚠️</span>
                  <p>{t('leadPanel.contact.instanceChanged')}</p>
                </div>
              )}
            </>
          )}
        </div>
        )}

        {/* Seletor de Responsável pelo Lead - MODERNIZADO */}
        <div className="space-y-2">
          <label className="text-xs font-medium text-gray-500 uppercase tracking-wide">
            {t('leadPanel.contact.responsible')}
          </label>
          
          {loadingUsers ? (
            <div className="text-sm text-gray-500">{t('leadPanel.loading')}</div>
          ) : (
            <>
              <UserSelector
                users={companyUsers}
                selectedUser={currentResponsibleId}
                onSelectUser={(userId) => handleChangeResponsible(userId)}
                showNoneOption={allowAnyAssign}
                disabled={changingResponsible || !canChangeResponsible}
                className={changingResponsible || !canChangeResponsible ? 'opacity-50 pointer-events-none' : ''}
              />
              {allowOwnReassign && ownsCurrentLead && (
                <p className="text-xs text-gray-500">
                  {t('leadPanel.contact.reassignOwnLeadHint')}
                </p>
              )}
              
              {/* Aviso se responsável foi alterado */}
              {currentResponsibleId && currentResponsibleId !== originalResponsibleId && (
                <div className="flex items-start gap-2 text-xs text-amber-600 bg-amber-50/50 px-2 py-1.5 rounded">
                  <span>⚠️</span>
                  <p>{t('leadPanel.contact.responsibleChanged')}</p>
                </div>
              )}
              
              {/* Feedback de sucesso */}
              {responsibleChangeSuccess && (
                <div className="flex items-start gap-2 text-xs text-green-600 bg-green-50/50 px-2 py-1.5 rounded">
                  <span>✓</span>
                  <p>{t('leadPanel.contact.responsibleSuccess')}</p>
                </div>
              )}
            </>
          )}
        </div>


        {/* Estatísticas do Lead - MODERNIZADO */}
        <div className="space-y-2">
          <label className="text-xs font-medium text-gray-500 uppercase tracking-wide flex items-center gap-2">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
            </svg>
            {t('leadPanel.contact.statsTitle')}
          </label>
          
          <div className="bg-gradient-to-br from-slate-50 to-gray-50 rounded-xl p-4 border border-slate-200/60 shadow-sm">
            <div className="grid grid-cols-3 gap-3">
              {/* Dias no Sistema */}
              <div className="text-center">
                <div className="text-xl font-bold text-blue-600">
                  {contact?.first_contact_at || contact?.created_at
                    ? Math.floor((Date.now() - new Date(contact.first_contact_at || contact.created_at).getTime()) / (1000 * 60 * 60 * 24))
                    : 0
                  }
                </div>
                <div className="text-xs text-gray-600 mt-1 font-medium">{t('leadPanel.contact.daysLabel')}</div>
                <div className="text-[10px] text-gray-400">{t('leadPanel.contact.daysSub')}</div>
              </div>
              
              {/* Mensagens Trocadas */}
              <div className="text-center border-x border-slate-200">
                <div className="text-xl font-bold text-green-600">
                  {contact?.total_messages || 0}
                </div>
                <div className="text-xs text-gray-600 mt-1 font-medium">{t('leadPanel.contact.messagesLabel')}</div>
                <div className="text-[10px] text-gray-400">{t('leadPanel.contact.messagesSub')}</div>
              </div>
              
              {/* Tempo Médio de Resposta */}
              <div className="text-center">
                <div className="text-xl font-bold text-purple-600">
                  {averageResponseTime}
                </div>
                <div className="text-xs text-gray-600 mt-1 font-medium">{t('leadPanel.contact.timeLabel')}</div>
                <div className="text-[10px] text-gray-400">{t('leadPanel.contact.timeSub')}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

// =====================================================
// COMPONENTE AGENDAMENTO DE MENSAGENS
// =====================================================

interface ScheduleMessagesProps {
  conversationId: string
  companyId: string
  userId: string
  instanceId?: string
  scheduledMessages: ChatScheduledMessage[]
  onUpdate: () => void
  conversation?: any
  contact?: ChatContact | null
  associatedLead?: {id: number, name: string, phone?: string, email?: string} | null
  schedulingEnabled?: boolean
  scheduleChannel?: string
}

const ScheduleMessages: React.FC<ScheduleMessagesProps> = ({
  conversationId,
  companyId,
  userId,
  instanceId,
  scheduledMessages,
  onUpdate,
  conversation,
  contact,
  associatedLead,
  schedulingEnabled = true,
  scheduleChannel
}) => {
  const { t } = useTranslation('chat')

  // FASE 5ZD: seller restrito vê apenas instâncias atribuídas a ele
  const { currentRole, company, user } = useAuth()
  const isRestrictedSeller =
    (company?.chat_visibility_by_assigned_to ?? false) && currentRole === 'seller'
  const [showForm, setShowForm] = useState(false)
  const [formData, setFormData] = useState<ScheduleMessageForm>({
    content: '',
    message_type: 'text',
    scheduled_date: '',
    scheduled_time: '',
    timezone: 'America/Sao_Paulo',
    recurring_type: 'none',
    cancel_if_lead_replies: false,
    cancel_scope: 'next_only'
  })
  
  // Novos estados
  const [editingMessage, setEditingMessage] = useState<ChatScheduledMessage | null>(null)
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'sent' | 'failed' | 'cancelled'>('all')
  const [showCancelModal, setShowCancelModal] = useState(false)
  const [messageToCancel, setMessageToCancel] = useState<ChatScheduledMessage | null>(null)
  const [mediaSource, setMediaSource] = useState<'none' | 'upload'>('none')
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [isScheduling, setIsScheduling] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  
  // Estados para seleção de instância
  const [availableInstances, setAvailableInstances] = useState<any[]>([])
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>(instanceId || '')
  const [loadingInstances, setLoadingInstances] = useState(false)
  const scheduleUpload = useChatScheduleUpload(
    { companyId, conversationId, instanceId: selectedInstanceId, userId },
    {
      active: showForm,
      onInvalidate: () => {
        setIsScheduling(false)
        setUploadProgress(0)
      },
    }
  )
  
  // Estados para seletor de emojis
  const [isEmojiOpen, setIsEmojiOpen] = useState(false)
  const emojiPickerRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  
  // Estados para modal de atividade (integração com calendário)
  const [showActivityModal, setShowActivityModal] = useState(false)
  const [selectedActivity, setSelectedActivity] = useState<LeadActivity | null>(null)

  // Carregar instâncias disponíveis
  useEffect(() => {
    async function loadInstances() {
      if (!schedulingEnabled) return
      try {
        setLoadingInstances(true)
        const allInstances = await chatApi.getCompanyInstances(companyId)

        // FASE 5ZE: seller restrito vê instâncias próprias OU available_to_all = true
        const instances = isRestrictedSeller
          ? allInstances.filter(
              (i: any) =>
                i.assigned_user_id === user?.id ||
                i.available_to_all === true
            )
          : allInstances

        setAvailableInstances(instances)
        
        // Pré-selecionar instância da conversa se disponível
        if (instanceId && instances.some((i: any) => i.id === instanceId)) {
          setSelectedInstanceId(instanceId)
        } else if (instances.length > 0) {
          // Se instância da conversa não disponível, selecionar primeira
          setSelectedInstanceId(instances[0].id)
        }
      } catch (error) {
        console.error('Error loading instances:', error)
      } finally {
        setLoadingInstances(false)
      }
    }
    
    loadInstances()
  }, [schedulingEnabled, companyId, instanceId, isRestrictedSeller, user?.id])

  // Função para selecionar emoji
  const handleSelectEmoji = (emoji: string) => {
    const el = textareaRef.current
    const value = formData.content

    if (!el) {
      setFormData(prev => ({ ...prev, content: value + emoji }))
      return
    }

    const start = el.selectionStart ?? value.length
    const end = el.selectionEnd ?? value.length

    const newValue = value.slice(0, start) + emoji + value.slice(end)
    setFormData(prev => ({ ...prev, content: newValue }))

    // Reposicionar cursor após o emoji
    requestAnimationFrame(() => {
      try {
        el.focus()
        const caret = start + emoji.length
        el.setSelectionRange(caret, caret)
      } catch (error) {
        console.warn('Erro ao reposicionar cursor após emoji:', error)
      }
    })
  }

  // Click outside para fechar o picker de emoji
  useEffect(() => {
    if (!isEmojiOpen) return

    function handleClickOutside(event: MouseEvent) {
      const pickerEl = emojiPickerRef.current
      if (pickerEl && !pickerEl.contains(event.target as Node)) {
        setIsEmojiOpen(false)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [isEmojiOpen])

  const handleSchedule = async () => {
    if (!schedulingEnabled || isScheduling) return
    const draft = formData
    const file = selectedFile
    const hasContent = draft.content.trim()
    const hasMedia = file || draft.media_url

    if (!selectedInstanceId || (!hasContent && !hasMedia) || !draft.scheduled_date || !draft.scheduled_time) {
      alert(t('leadPanel.schedule.errors.requiredFields'))
      return
    }

    setIsScheduling(true)
    setUploadProgress(0)
    const outcome = await scheduleUpload.run({
      file,
      onProgress: (loaded, total) => {
        const percent = scheduleProgressPercent(loaded, total)
        if (percent !== null) setUploadProgress(percent)
      },
      persist: async (mediaUrl, attempt) => {
        await chatApi.scheduleMessage(
          attempt.conversationId,
          attempt.companyId,
          attempt.instanceId,
          null as any,
          { ...draft, media_url: mediaUrl ?? draft.media_url }
        )
      },
    })
    applyScheduleResult(outcome, {
      owns: scheduleUpload.ownsLoading,
      complete: () => {
        setShowForm(false)
        setFormData({
          content: '',
          message_type: 'text',
          scheduled_date: '',
          scheduled_time: '',
          timezone: 'America/Sao_Paulo',
          recurring_type: 'none'
        })
        setMediaSource('none')
        setSelectedFile(null)
        setUploadProgress(0)
        onUpdate()
      },
      fail: () => {
        console.error('Error scheduling message')
        alert(t('leadPanel.schedule.errors.scheduleFailed'))
      },
      release: () => {
        setIsScheduling(false)
        setUploadProgress(0)
      },
    })
  }

  const handleCancelClick = (message: ChatScheduledMessage) => {
    if (!schedulingEnabled) return
    setMessageToCancel(message)
    setShowCancelModal(true)
  }
  
  const handleConfirmCancel = async () => {
    if (!schedulingEnabled || !messageToCancel) return
    
    try {
      await chatApi.cancelScheduledMessage(messageToCancel.id, companyId)
      setShowCancelModal(false)
      setMessageToCancel(null)
      onUpdate()
    } catch (error) {
      console.error('Error cancelling message:', error)
    }
  }
  
  const handleEdit = (message: ChatScheduledMessage) => {
    if (!schedulingEnabled) return
    setEditingMessage(message)
    const scheduledDate = new Date(message.scheduled_for)
    setFormData({
      content: message.content,
      message_type: message.message_type,
      media_url: message.media_url,
      scheduled_date: scheduledDate.toISOString().split('T')[0],
      scheduled_time: scheduledDate.toTimeString().slice(0, 5),
      timezone: 'America/Sao_Paulo',
      recurring_type: message.recurring_type,
      recurring_config: message.recurring_config
    })
    setShowForm(true)
  }
  
  const handleUpdate = async () => {
    if (!schedulingEnabled || !editingMessage || !instanceId) return
    
    try {
      const scheduledDateTime = new Date(`${formData.scheduled_date}T${formData.scheduled_time}`)
      
      const { supabase } = await import('../../../lib/supabase')
      const { error } = await supabase
        .from('chat_scheduled_messages')
        .update({
          content: formData.content,
          message_type: formData.message_type,
          media_url: formData.media_url,
          scheduled_for: scheduledDateTime.toISOString(),
          recurring_type: formData.recurring_type,
          recurring_config: formData.recurring_config || {},
          updated_at: new Date().toISOString()
        })
        .eq('id', editingMessage.id)
        .eq('company_id', companyId)
        .eq('status', 'pending')
      
      if (error) throw error
      
      setShowForm(false)
      setEditingMessage(null)
      setFormData({
        content: '',
        message_type: 'text',
        scheduled_date: '',
        scheduled_time: '',
        timezone: 'America/Sao_Paulo',
        recurring_type: 'none'
      })
      setMediaSource('none')
      setSelectedFile(null)
      onUpdate()
    } catch (error) {
      console.error('Error updating message:', error)
      alert(t('leadPanel.schedule.errors.updateFailed'))
    }
  }
  
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    
    // Detectar tipo automaticamente
    let messageType: 'image' | 'video' | 'audio' | 'document' = 'document'
    if (file.type.startsWith('image/')) messageType = 'image'
    else if (file.type.startsWith('video/')) messageType = 'video'
    else if (file.type.startsWith('audio/')) messageType = 'audio'
    
    const FILE_LIMITS = {
      image: 10 * 1024 * 1024,
      video: 25 * 1024 * 1024,
      audio: 25 * 1024 * 1024,
      document: 25 * 1024 * 1024
    }
    
    const limit = FILE_LIMITS[messageType]
    if (file.size > limit) {
      alert(t('leadPanel.schedule.errors.fileTooLarge', { maxMb: limit / (1024 * 1024) }))
      return
    }
    
    setSelectedFile(file)
    setFormData(prev => ({ ...prev, media_file: file, message_type: messageType }))
  }
  
  const toggleDayOfWeek = (day: number) => {
    const currentDays = formData.recurring_config?.days_of_week || []
    const newDays = currentDays.includes(day)
      ? currentDays.filter(d => d !== day)
      : [...currentDays, day]
    
    setFormData(prev => ({
      ...prev,
      recurring_config: { ...prev.recurring_config, days_of_week: newDays }
    }))
  }

  const formatDateTime = (date: Date) => {
    return date.toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  }

  const getStatusColor = (status: string) => {
    const colors = {
      pending: 'bg-yellow-100 text-yellow-800',
      sent: 'bg-green-100 text-green-800',
      failed: 'bg-red-100 text-red-800',
      cancelled: 'bg-gray-100 text-gray-800'
    }
    return colors[status as keyof typeof colors] || 'bg-gray-100 text-gray-800'
  }

  // Função para transformar URLs em links clicáveis
  const renderMessageWithLinks = (text: string) => {
    // Regex para detectar URLs (http, https, www)
    const urlRegex = /(https?:\/\/[^\s]+)|(www\.[^\s]+)/g
    
    const parts = text.split(urlRegex).filter(Boolean)
    
    return parts.map((part, index) => {
      // Verificar se é uma URL
      if (part && part.match(urlRegex)) {
        // Adicionar https:// se começar com www
        const href = part.startsWith('www.') ? `https://${part}` : part
        
        return (
          <a
            key={index}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-600 hover:text-blue-800 underline"
            onClick={(e) => e.stopPropagation()}
          >
            {part}
          </a>
        )
      }
      
      // Retornar texto normal
      return <span key={index}>{part}</span>
    })
  }
  
  const filteredMessages = scheduledMessages.filter(msg => 
    statusFilter === 'all' || msg.status === statusFilter
  )

  return (
    <div className="p-4 space-y-4">
      {scheduleChannel === 'meta' && !schedulingEnabled && instanceId && (
        <MetaSchedulePanel
          companyId={companyId}
          instanceId={instanceId}
          conversationId={conversationId}
        />
      )}
      {/* Botões Agendar Mensagem e Atividades */}
      <div className="grid grid-cols-2 gap-3">
        {schedulingEnabled && (
        <button
          onClick={() => setShowForm(!showForm)}
          className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
        >
          {showForm ? t('leadPanel.schedule.scheduleMessageClose') : t('leadPanel.schedule.scheduleMessageOpen')}
        </button>
        )}
        
        <button
          onClick={() => {
            setSelectedActivity(null)
            setShowActivityModal(true)
          }}
          className="px-4 py-2 text-sm font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 transition-colors"
        >
          {t('leadPanel.schedule.activities')}
        </button>
      </div>

      {/* Formulário */}
      {schedulingEnabled && showForm && (
        <div className="space-y-4 p-4 border border-gray-200 rounded-lg">
          <h4 className="text-sm font-medium text-gray-700">
            {editingMessage ? t('leadPanel.schedule.editTitle') : t('leadPanel.schedule.newTitle')}
          </h4>
          
          {/* Seleção de Instância WhatsApp */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1 flex items-center gap-2">
              <img src="/images/emails/wpp.png" alt="WhatsApp" className="w-4 h-4" />
              {t('leadPanel.schedule.whatsappInstance')}
            </label>
            {loadingInstances ? (
              <div className="px-3 py-2 text-sm text-gray-500">{t('leadPanel.schedule.loadingInstances')}</div>
            ) : availableInstances.length === 0 ? (
              <div className="px-3 py-2 text-sm text-red-600 bg-red-50 rounded-lg">
                ⚠️ {t('leadPanel.schedule.noInstanceConnected')}
              </div>
            ) : (
              <>
                <InstanceSelector
                  instances={availableInstances}
                  selectedInstance={selectedInstanceId}
                  onSelectInstance={(id) => setSelectedInstanceId(id)}
                  showAllOption={false}
                />
                
                {/* Aviso quando instância diferente da conversa */}
                {selectedInstanceId && selectedInstanceId !== instanceId && (
                  <div className="mt-2 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
                    <div className="flex items-start gap-2">
                      <span className="text-yellow-600 text-lg">⚠️</span>
                      <div className="flex-1">
                        <p className="text-xs font-medium text-yellow-800">{t('leadPanel.schedule.differentInstanceTitle')}</p>
                        <p className="text-xs text-yellow-700 mt-1">
                          {t('leadPanel.schedule.differentInstanceBody')}
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
          
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">{t('leadPanel.schedule.messageLabel')}</label>
            <div className="relative">
              <textarea
                ref={textareaRef}
                value={formData.content}
                onChange={(e) => setFormData(prev => ({ ...prev, content: e.target.value }))}
                rows={3}
                className="w-full px-3 py-2 pr-12 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                placeholder={t('leadPanel.schedule.messagePlaceholder')}
              />
              
              {/* Botão Emoji */}
              <button
                type="button"
                onClick={() => setIsEmojiOpen((prev) => !prev)}
                className="absolute right-2 top-2 p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition-colors"
                title={t('leadPanel.schedule.addEmojiTitle')}
              >
                <span role="img" aria-label={t('leadPanel.schedule.addEmojiAria')} className="text-xl">
                  😊
                </span>
              </button>
              
              {/* Picker de Emoji */}
              {isEmojiOpen && (
                <div
                  ref={emojiPickerRef}
                  className="absolute bottom-full mb-2 left-0 z-50 shadow-lg"
                >
                  <Picker
                    data={data}
                    onEmojiSelect={(emoji: any) => handleSelectEmoji(emoji.native)}
                    locale="pt"
                    theme="light"
                  />
                </div>
              )}
            </div>
          </div>
          
          {/* Tipo de Mídia */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">{t('leadPanel.schedule.addMedia')}</label>
            <div className="flex gap-2 mb-3">
              <button
                type="button"
                onClick={() => setMediaSource('none')}
                className={`px-3 py-1 text-xs rounded ${mediaSource === 'none' ? 'bg-blue-100 text-blue-700' : 'bg-gray-100'}`}
              >
                {t('leadPanel.schedule.textOnly')}
              </button>
              <button
                type="button"
                onClick={() => setMediaSource('upload')}
                className={`px-3 py-1 text-xs rounded ${mediaSource === 'upload' ? 'bg-blue-100 text-blue-700' : 'bg-gray-100'}`}
              >
                {t('leadPanel.schedule.upload')}
              </button>
            </div>
            
            {mediaSource === 'upload' && (
              <div className="space-y-2">
                <div className="text-xs text-gray-500 mb-2">
                  ℹ️ {t('leadPanel.schedule.mediaHint')}
                </div>
                
                <input
                  type="file"
                  accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.txt"
                  onChange={handleFileSelect}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                />
                
                {selectedFile && (
                  <div className="flex items-center gap-2 p-2 bg-green-50 border border-green-200 rounded text-sm">
                    <span className="text-green-700">✅ {selectedFile.name}</span>
                    <span className="text-xs text-green-600 ml-auto">({formData.message_type})</span>
                    <button onClick={() => { setSelectedFile(null); setFormData(prev => ({ ...prev, media_file: undefined, message_type: 'text' })) }} className="text-red-600 ml-2">✕</button>
                  </div>
                )}
              </div>
            )}
          </div>
          
          {/* Recorrência */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">{t('leadPanel.schedule.recurrence')}</label>
            <select
              value={formData.recurring_type}
              onChange={(e) => setFormData(prev => ({ ...prev, recurring_type: e.target.value as any }))}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
            >
              <option value="none">{t('leadPanel.schedule.recurrenceNone')}</option>
              <option value="daily">{t('leadPanel.schedule.recurrenceDaily')}</option>
              <option value="weekly">{t('leadPanel.schedule.recurrenceWeekly')}</option>
              <option value="monthly">{t('leadPanel.schedule.recurrenceMonthly')}</option>
            </select>
            
            {formData.recurring_type === 'weekly' && (
              <div className="mt-2">
                <label className="block text-xs text-gray-600 mb-1">{t('leadPanel.schedule.weekdays')}</label>
                <div className="grid grid-cols-7 gap-1">
                  {['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((day, index) => (
                    <button
                      key={index}
                      type="button"
                      onClick={() => toggleDayOfWeek(index)}
                      className={`px-2 py-1 text-xs rounded ${
                        formData.recurring_config?.days_of_week?.includes(index)
                          ? 'bg-blue-600 text-white'
                          : 'bg-gray-100 text-gray-700'
                      }`}
                    >
                      {day}
                    </button>
                  ))}
                </div>
              </div>
            )}
            
            {formData.recurring_type === 'monthly' && (
              <div className="mt-2">
                <label className="block text-xs text-gray-600 mb-1">{t('leadPanel.schedule.dayOfMonth')}</label>
                <input
                  type="number"
                  min="1"
                  max="31"
                  value={formData.recurring_config?.day_of_month || ''}
                  onChange={(e) => setFormData(prev => ({
                    ...prev,
                    recurring_config: { ...prev.recurring_config, day_of_month: parseInt(e.target.value) }
                  }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                  placeholder={t('leadPanel.schedule.dayOfMonthPlaceholder')}
                />
              </div>
            )}
            
            {formData.recurring_type !== 'none' && (
              <div className="mt-2">
                <label className="block text-xs text-gray-600 mb-1">{t('leadPanel.schedule.repeatUntil')}</label>
                <input
                  type="date"
                  value={formData.recurring_config?.end_date || ''}
                  onChange={(e) => setFormData(prev => ({
                    ...prev,
                    recurring_config: { ...prev.recurring_config, end_date: e.target.value }
                  }))}
                  min={formData.scheduled_date}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                />
              </div>
            )}
          </div>

          {/* Cancelamento Automático */}
          <div className="space-y-3 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={formData.cancel_if_lead_replies || false}
                onChange={(e) => setFormData(prev => ({
                  ...prev,
                  cancel_if_lead_replies: e.target.checked
                }))}
                className="w-4 h-4 text-yellow-600 border-gray-300 rounded focus:ring-yellow-500"
              />
              <span className="text-sm font-medium text-gray-700">
                🔔 {t('leadPanel.schedule.cancelIfLeadReplies')}
              </span>
            </label>

            {formData.cancel_if_lead_replies && (
              <div className="ml-6 space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    checked={formData.cancel_scope === 'next_only'}
                    onChange={() => setFormData(prev => ({
                      ...prev,
                      cancel_scope: 'next_only'
                    }))}
                    className="w-4 h-4 text-blue-600 border-gray-300 focus:ring-blue-500"
                  />
                  <span className="text-sm text-gray-700">{t('leadPanel.schedule.cancelNextOnly')}</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    checked={formData.cancel_scope === 'all_future'}
                    onChange={() => setFormData(prev => ({
                      ...prev,
                      cancel_scope: 'all_future'
                    }))}
                    className="w-4 h-4 text-red-600 border-gray-300 focus:ring-red-500"
                  />
                  <span className="text-sm text-gray-700">{t('leadPanel.schedule.cancelAllFuture')}</span>
                </label>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('leadPanel.schedule.date')}</label>
              <input
                type="date"
                value={formData.scheduled_date}
                onChange={(e) => setFormData(prev => ({ ...prev, scheduled_date: e.target.value }))}
                min={new Date().toISOString().split('T')[0]}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">{t('leadPanel.schedule.time')}</label>
              <input
                type="time"
                value={formData.scheduled_time}
                onChange={(e) => setFormData(prev => ({ ...prev, scheduled_time: e.target.value }))}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>
          </div>

          {/* Barra de progresso durante upload */}
          {isScheduling && uploadProgress > 0 && uploadProgress < 100 && (
            <div className="mb-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm text-gray-600">{t('leadPanel.schedule.uploadingFile')}</span>
                <span className="text-sm font-medium text-blue-600">{uploadProgress}%</span>
              </div>
              <div className="w-full bg-gray-200 rounded-full h-2.5">
                <div 
                  className="bg-blue-600 h-2.5 rounded-full transition-all duration-300"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}

          <button
            onClick={editingMessage ? handleUpdate : handleSchedule}
            disabled={
              isScheduling ||
              !selectedInstanceId || 
              (!formData.content.trim() && !selectedFile && !formData.media_url) || 
              !formData.scheduled_date || 
              !formData.scheduled_time
            }
            className="w-full px-4 py-2 text-sm font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isScheduling 
              ? uploadProgress > 0 && uploadProgress < 100 
                ? t('leadPanel.schedule.sendingPercent', { percent: uploadProgress })
                : `⏳ ${t('leadPanel.schedule.processing')}`
              : (editingMessage ? t('leadPanel.schedule.updateMessage') : t('leadPanel.schedule.confirmSchedule'))
            }
          </button>
        </div>
      )}

      {schedulingEnabled && (
      <div>
        <h4 className="text-sm font-medium text-gray-700 mb-3">
          {t('leadPanel.schedule.scheduledList', { count: scheduledMessages.length })}
        </h4>
        
        {/* Filtros de Status */}
        <div className="flex gap-2 mb-4 overflow-x-auto pb-2">
          <button
            onClick={() => setStatusFilter('all')}
            className={`px-3 py-1 text-xs rounded whitespace-nowrap ${
              statusFilter === 'all' ? 'bg-blue-100 text-blue-700' : 'bg-gray-100'
            }`}
          >
            {t('leadPanel.schedule.filterAll', { count: scheduledMessages.length })}
          </button>
          <button
            onClick={() => setStatusFilter('pending')}
            className={`px-3 py-1 text-xs rounded whitespace-nowrap ${
              statusFilter === 'pending' ? 'bg-yellow-100 text-yellow-700' : 'bg-gray-100'
            }`}
          >
            {t('leadPanel.schedule.filterPending', { count: scheduledMessages.filter(m => m.status === 'pending').length })}
          </button>
          <button
            onClick={() => setStatusFilter('sent')}
            className={`px-3 py-1 text-xs rounded whitespace-nowrap ${
              statusFilter === 'sent' ? 'bg-green-100 text-green-700' : 'bg-gray-100'
            }`}
          >
            {t('leadPanel.schedule.filterSent', { count: scheduledMessages.filter(m => m.status === 'sent').length })}
          </button>
          <button
            onClick={() => setStatusFilter('failed')}
            className={`px-3 py-1 text-xs rounded whitespace-nowrap ${
              statusFilter === 'failed' ? 'bg-red-100 text-red-700' : 'bg-gray-100'
            }`}
          >
            {t('leadPanel.schedule.filterFailed', { count: scheduledMessages.filter(m => m.status === 'failed').length })}
          </button>
          <button
            onClick={() => setStatusFilter('cancelled')}
            className={`px-3 py-1 text-xs rounded whitespace-nowrap ${
              statusFilter === 'cancelled' ? 'bg-gray-200 text-gray-700' : 'bg-gray-100'
            }`}
          >
            {t('leadPanel.schedule.filterCancelled', { count: scheduledMessages.filter(m => m.status === 'cancelled').length })}
          </button>
        </div>

        {filteredMessages.length === 0 ? (
          <div className="text-center py-6 text-gray-500">
            <svg className="mx-auto h-8 w-8 text-gray-400 mb-2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <p className="text-sm">
              {statusFilter === 'all'
                ? t('leadPanel.schedule.emptyAll')
                : t('leadPanel.schedule.emptyFiltered')}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredMessages.map(message => (
              <div key={message.id} className="p-3 border border-gray-200 rounded-lg">
                <div className="flex items-start justify-between mb-2">
                  <div className="flex gap-2">
                    <span className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${getStatusColor(message.status)}`}>
                      {message.status === 'pending' ? t('leadPanel.schedule.statusPending') : 
                       message.status === 'sent' ? t('leadPanel.schedule.statusSent') :
                       message.status === 'failed' ? t('leadPanel.schedule.statusFailed') : t('leadPanel.schedule.statusCancelled')}
                    </span>
                    {message.instance_name && (
                      <span className="inline-flex items-center px-2 py-1 rounded-full text-xs bg-indigo-100 text-indigo-800">
                        📱 {message.instance_name}
                      </span>
                    )}
                    {message.recurring_type !== 'none' && (
                      <span className="inline-flex items-center px-2 py-1 rounded-full text-xs bg-purple-100 text-purple-800">
                        🔄 {message.recurring_type === 'daily' ? t('leadPanel.schedule.recurringDaily') : 
                            message.recurring_type === 'weekly' ? t('leadPanel.schedule.recurringWeekly') : t('leadPanel.schedule.recurringMonthly')}
                      </span>
                    )}
                    {message.cancel_if_lead_replies && (
                      <>
                        <span className="inline-flex items-center px-2 py-1 rounded-full text-xs bg-yellow-100 text-yellow-800">
                          🔔 {t('leadPanel.schedule.badgeAutoCancel')}
                        </span>
                        {message.cancel_scope === 'all_future' && (
                          <span className="inline-flex items-center px-2 py-1 rounded-full text-xs bg-red-100 text-red-800">
                            🚫 {t('leadPanel.schedule.badgeAllFuture')}
                          </span>
                        )}
                      </>
                    )}
                    {message.media_url && (
                      <span className="inline-flex items-center px-2 py-1 rounded-full text-xs bg-blue-100 text-blue-800">
                        📎 {t('leadPanel.schedule.badgeMedia')}
                      </span>
                    )}
                  </div>
                  
                  {message.status === 'pending' && (
                    <div className="flex gap-2">
                      <button
                        onClick={() => handleEdit(message)}
                        className="text-blue-600 hover:text-blue-800 text-xs"
                      >
                        ✏️ {t('leadPanel.schedule.edit')}
                      </button>
                      <button
                        onClick={() => handleCancelClick(message)}
                        className="text-red-600 hover:text-red-800 text-xs"
                      >
                        ✕ {t('leadPanel.schedule.cancelShort')}
                      </button>
                    </div>
                  )}
                </div>
                
                <p className="text-sm text-gray-900 mb-2">
                  {renderMessageWithLinks(message.content)}
                </p>
                
                <p className="text-xs text-gray-600">
                  {formatDateTime(message.scheduled_for)}
                </p>

                {message.status === 'cancelled' && message.error_message?.includes('lead respondeu') && (
                  <div className="mt-2 p-2 bg-yellow-50 border border-yellow-200 rounded text-xs text-yellow-800">
                    ℹ️ {message.error_message}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      )}
      
      {/* Modal de Confirmação de Cancelamento */}
      {schedulingEnabled && showCancelModal && messageToCancel && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 max-w-md mx-4">
            <h3 className="text-lg font-bold text-gray-900 mb-2">
              {t('leadPanel.schedule.modalCancelTitle')}
            </h3>
            <p className="text-gray-600 mb-4">
              {t('leadPanel.schedule.modalCancelIntro')}
            </p>
            <div className="p-3 bg-gray-50 rounded-lg mb-4">
              <p className="text-sm text-gray-900 mb-2">{messageToCancel.content}</p>
              <p className="text-xs text-gray-600">
                {t('leadPanel.schedule.modalCancelScheduledFor')} {formatDateTime(messageToCancel.scheduled_for)}
              </p>
            </div>
            <p className="text-sm text-red-600 mb-6">
              {t('leadPanel.schedule.modalCancelIrreversible')}
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => setShowCancelModal(false)}
                className="flex-1 px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50"
              >
                {t('leadPanel.schedule.modalBack')}
              </button>
              <button
                onClick={handleConfirmCancel}
                className="flex-1 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700"
              >
                {t('leadPanel.schedule.modalConfirmCancel')}
              </button>
            </div>
          </div>
        </div>
      )}
      
      {/* Modal de Atividade (Integração com Calendário) */}
      {showActivityModal && (() => {
        // Usar lead associado ao contato (busca via phone_number)
        let preSelectedLead = undefined
        
        if (associatedLead) {
          preSelectedLead = {
            id: associatedLead.id,
            name: associatedLead.name,
            phone: associatedLead.phone,
            email: associatedLead.email
          }
        }
        
        return (
          <ActivityModal
            activity={selectedActivity}
            onClose={() => setShowActivityModal(false)}
            onSave={() => {
              setShowActivityModal(false)
              setSelectedActivity(null)
            }}
            preSelectedLead={preSelectedLead}
          />
        )
      })()}
    </div>
  )
}

export default LeadPanel
