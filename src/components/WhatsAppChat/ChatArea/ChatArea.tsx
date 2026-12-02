// =====================================================
// CHAT AREA - COMPONENTE ISOLADO
// =====================================================
// Área principal do chat com mensagens e input
// NÃO MODIFICA componentes existentes

import React, { useState, useEffect, useRef, useMemo } from 'react'
import { ChevronDown, Bot, Sparkles } from 'lucide-react'
import { MessageTemplatePicker } from './MessageTemplatePicker'
import type { TemplateSelectPayload } from './MessageTemplatePicker'
import { resolveTemplateVariables } from '../../../utils/resolveTemplateVariables'
import { generateTemplateMediaUrl } from '../../../services/messageTemplatesApi'
import { useAuth } from '../../../contexts/AuthContext'
import { useTranslation } from 'react-i18next'
import { chatApi } from '../../../services/chat/chatApi'
import { replyMessageIdForSend } from '../../../services/chat/unifiedInbox'
import { applyChatManualSend, buildAudioMessage, buildAudioPreviewFile, buildCaptionMessage, useChatManualUpload } from './chatManualMediaSend'
import { ChatEventBus, useChatEvent } from '../../../services/chat/chatEventBus'
import { ChatFeatureManager } from '../../../config/chatFeatures'
import { useConversationRealtime } from '../../../hooks/chat/useChatRealtime'
import { SuggestionPanel } from './SuggestionPanel'
import type { ChatMessage, SendMessageForm, ChatAreaProps, ChatConversation } from '../../../types/whatsapp-chat'
import { dragHasPayload, type ChatDropBridge } from '../chatDropBridge'
import data from '@emoji-mart/data'
// @ts-ignore - tipos de emoji-mart podem não estar instalados
import Picker from '@emoji-mart/react'
import { ActivityBadge } from './ActivityBadge'
import { ActivityBanner } from './ActivityBanner'
import { ActivityModal } from '../../Calendar/ActivityModal'
import { InstanceAlert } from '../InstanceAlert/InstanceAlert'
import { resolvePhotoUrl } from '../../../utils/imageUtils'
import { supabase } from '../../../lib/supabase'
import toast from 'react-hot-toast'
import { useAudioRecorder } from '../../../hooks/useAudioRecorder'
import { AudioPreviewBar } from './AudioPreviewBar'
import { useContactCycleState } from '../../../hooks/useContactCycleState'
import { ContactAttemptModal } from '../ContactAttemptModal'

export function actualChatMessageType(message: ChatMessage): string {
  if (message.message_type === 'video' || message.message_type === 'image') return message.message_type
  if (message.media_url) {
    if (/\.(mp4|webm|ogg|avi|mov|wmv|flv|mkv)(?:$|[?#])/i.test(message.media_url)) return 'video'
    if (/\.(jpg|jpeg|png|gif|bmp|webp|svg|tiff|ico|heic|heif)(?:$|[?#])/i.test(message.media_url)) return 'image'
  }
  return message.message_type
}

export function safeVideoUrl(url: string): string | null {
  if (!url) return null
  try {
    new URL(url)
    return url
  } catch (error) {
    console.error('URL de vídeo inválida:', url, error)
    return null
  }
}

// =====================================================
// COMPONENTE PRINCIPAL
// =====================================================

export const ChatArea: React.FC<ChatAreaProps> = ({
  conversationId,
  companyId,
  userId,
  composerOnly = false,
  chrome: chromeProp = 'full',
  contactHint,
  replyQuote = null,
  onReplyQuoteChange,
  knownConversation = null,
  onConversationLoaded,
  dropBridgeRef,
}) => {
  const chrome = composerOnly ? 'composer' : chromeProp
  const ownsDrop = chrome !== 'header' && !dropBridgeRef
  const { t } = useTranslation('chat')
  const { user } = useAuth()
  const attendantName = user?.user_metadata?.full_name || user?.email || ''
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [loading, setLoading] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [hasMoreMessages, setHasMoreMessages] = useState(true)
  const [sending, setSending] = useState(false)
  const [isUserAtBottom, setIsUserAtBottom] = useState(true)
  const [currentVisibleDate, setCurrentVisibleDate] = useState<string | null>(null)
  const [showDateIndicator, setShowDateIndicator] = useState(false)
  const [conversation, setConversation] = useState<ChatConversation | null>(null)
  const [contactPhotoUrl, setContactPhotoUrl] = useState<string | null>(null)
  const conversationPhotoRef = useRef<string | null>(null)
  const [leadId, setLeadId] = useState<number | null>(null)
  const [nuvemshopLeadData, setNuvemshopLeadData] = useState<{
    checkout_url: string | null
    cart_total: string | null
    checkout_id: string | null
  }>({ checkout_url: null, cart_total: null, checkout_id: null })
  // Hook de ciclos de contato — avalia elegibilidade após envio de mensagem
  const { modalState, triggerCheck, dismiss } = useContactCycleState(companyId)
  // Estados para modal de atividades
  const [showActivityModal, setShowActivityModal] = useState(false)
  const [selectedActivity, setSelectedActivity] = useState<any>(null)
  const [activityListVersion, setActivityListVersion] = useState(0)
  // 🚨 EMERGÊNCIA: Cache desabilitado temporariamente para resolver tela branca
  const [sentMessages, setSentMessages] = useState<ChatMessage[]>([])

  // Estado de reply — mensagem sendo respondida
  const [internalReply, setInternalReply] = useState<ChatMessage | null>(null)
  const replyingTo = onReplyQuoteChange ? replyQuote : internalReply
  const setReplyingTo = (message: ChatMessage | null) => {
    if (onReplyQuoteChange) onReplyQuoteChange(message)
    else setInternalReply(message)
  }

  // Estados do painel de sugestão de resposta por IA
  const [showSuggestionPanel, setShowSuggestionPanel] = useState(false)
  const [pendingSuggestion, setPendingSuggestion]     = useState<string | null>(null)

  // Total de mensagens da conversa (carga inicial via RPC total_count)
  const [totalMessages, setTotalMessages] = useState<number | null>(null)

  // Ref para proteção mínima de race condition em fetchMessages
  const activeConvRef = useRef<string>(conversationId)

  // Trava de reação — evita múltiplos requests simultâneos na mesma mensagem (Ajuste 3)
  const [reactingMessageId, setReactingMessageId] = useState<string | null>(null)
  
  // Estado para Drag & Drop (movido para componente principal)
  const [isDragOver, setIsDragOver] = useState(false)
  
  // Estados para Modal de Preview (como WhatsApp Web)
  const [showPreviewModal, setShowPreviewModal] = useState(false)
  const [previewFile, setPreviewFile] = useState<{
    file: File,
    url: string,
    name: string,
    size: number,
    type: string
  } | null>(null)
  const [captionMessage, setCaptionMessage] = useState('')
  const [isUploading, setIsUploading] = useState(false)
  const manualUpload = useChatManualUpload(
    { companyId, conversationId, userId },
    () => {
      setIsUploading(false)
      setShowPreviewModal(false)
      setCaptionMessage('')
      setPreviewFile((current) => {
        if (current?.url) URL.revokeObjectURL(current.url)
        return null
      })
    }
  )
  const uploadScopeKey = `${companyId}\0${conversationId}\0${userId}`
  const [trackedUploadScope, setTrackedUploadScope] = useState(uploadScopeKey)
  if (trackedUploadScope !== uploadScopeKey) {
    setTrackedUploadScope(uploadScopeKey)
    setIsUploading(false)
    setShowPreviewModal(false)
    setCaptionMessage('')
    setPreviewFile((current) => {
      if (current?.url) URL.revokeObjectURL(current.url)
      return null
    })
  }
  const [expandedVideoId, setExpandedVideoId] = useState<string | null>(null)
  const [videoErrors, setVideoErrors] = useState<Set<string>>(new Set())

  // Controle de estado da IA na conversa
  const [aiState, setAiState] = useState<string | null>(null)
  const [aiStateLoading, setAiStateLoading] = useState(false)
  const [aiDropdownOpen, setAiDropdownOpen] = useState(false)
  const aiDropdownRef = useRef<HTMLDivElement>(null)
  
  // Limpar qualquer cache existente que possa estar corrompido
  useEffect(() => {
    if (conversationId) {
      try {
        localStorage.removeItem(`sentMessages_${conversationId}`)
      } catch (error) {
        console.warn('Erro ao limpar cache:', error)
      }
    }
    // Resetar reply ao trocar de conversa — evita reply cruzado entre conversas
    setReplyingTo(null)
  }, [conversationId])

  // Sincronizar aiState com o objeto conversation quando carregado/alterado
  useEffect(() => {
    setAiState(conversation?.ai_state ?? null)
  }, [conversation])

  // Escutar atualizações de ai_state via Realtime (outros operadores).
  // Lógica de "próprio usuário": quando o operador clica no botão, o update otimista
  // já define aiState para o novo valor. Quando o evento Realtime chega (para a mesma
  // mudança), payload.data.ai_state === aiState → condição falsa → sem toast duplicado.
  useChatEvent(
    `chat:conversation:${conversationId}:updated`,
    (payload: any) => {
      const incoming = payload?.data?.ai_state
      if (incoming === undefined || incoming === aiState) return

      setAiState(incoming)

      const labels: Record<string, string> = {
        ai_active:   'IA ativada nesta conversa',
        ai_paused:   'IA pausada — humano assumiu',
        ai_inactive: 'IA desativada'
      }
      if (labels[incoming]) {
        toast(labels[incoming], { duration: 3000 })
      }
    },
    [conversationId, aiState]
  )

  // Fechar dropdown de IA ao clicar fora
  useEffect(() => {
    if (!aiDropdownOpen) return
    function handleClickOutside(e: MouseEvent) {
      if (aiDropdownRef.current && !aiDropdownRef.current.contains(e.target as Node)) {
        setAiDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [aiDropdownOpen])

  const messagesEndRef = useRef<HTMLDivElement>(null)
  const messagesContainerRef = useRef<HTMLDivElement>(null)

  // 🚨 EMERGÊNCIA: Persistência desabilitada temporariamente
  // useEffect para cache desabilitado até resolver tela branca

  // =====================================================
  // BUSCAR MENSAGENS
  // =====================================================

  const fetchMessages = async () => {
    // Captura local do conversationId para proteção de race condition
    const convSnapshot = conversationId
    try {
      setLoading(true)

      const { messages: messagesData, totalCount } =
        await chatApi.getRecentMessagesWithTotal(conversationId, companyId, 50, userId)

      // Proteção de race condition: descartar resultado se a conversa mudou durante o await
      if (activeConvRef.current !== convSnapshot) return

      setTotalMessages(totalCount)
      setHasMoreMessages(totalCount > 50)

      // Merge inteligente: preservar mensagens locais temporárias
      setMessages(prev => {
        const tempMessages = prev.filter(msg => msg.id.startsWith('temp-'))
        const allMessages  = [...(messagesData || []), ...tempMessages]
        return allMessages.sort((a, b) =>
          new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
        )
      })

    } catch (error) {
      console.error('Erro ao carregar mensagens')
      // Em caso de erro, manter mensagens existentes
    } finally {
      if (activeConvRef.current === convSnapshot) setLoading(false)
    }
  }

  // =====================================================
  // CARREGAR MENSAGENS ANTIGAS (BOTÃO "CARREGAR MAIS")
  // =====================================================

  // Função para formatação de data do indicador flutuante
  const formatDateSeparator = (timestamp: string | Date) => {
    const date = new Date(timestamp);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    
    if (date.toDateString() === today.toDateString()) {
      return t('dates.today');
    } else if (date.toDateString() === yesterday.toDateString()) {
      return t('dates.yesterday');
    } else {
      return date.toLocaleDateString('pt-BR'); // DD/MM/AAAA
    }
  };

  // Função para detectar data visível durante scroll
  const detectVisibleDate = () => {
    const container = messagesContainerRef.current;
    
    if (!container || messages.length === 0) {
      return;
    }

    // Encontrar primeira mensagem visível no topo do viewport
    const containerRect = container.getBoundingClientRect();
    const messageElements = container.querySelectorAll('[data-message-date]');
    
    for (const element of messageElements) {
      const rect = element.getBoundingClientRect();
      
      // Se a mensagem está visível no topo do container (com margem de 100px)
      if (rect.top >= containerRect.top && rect.top <= containerRect.top + 100) {
        const messageDate = element.getAttribute('data-message-date');
        
        if (messageDate) {
          const messageDateTime = new Date(messageDate);
          const today = new Date();
          const yesterday = new Date(today);
          yesterday.setDate(today.getDate() - 1);
          
          // Só mostrar indicador se a mensagem for de ontem ou anterior
          // (não mostrar para mensagens de hoje)
          const isToday = messageDateTime.toDateString() === today.toDateString();
          
          if (!isToday) {
            const formattedDate = formatDateSeparator(messageDate);
            setCurrentVisibleDate(formattedDate);
            setShowDateIndicator(true);
            return;
          } else {
            // Se é de hoje, esconder indicador
            setShowDateIndicator(false);
            return;
          }
        }
      }
    }
    
    // Se não encontrou nenhuma mensagem visível, esconder indicador
    setShowDateIndicator(false);
  };

  // Função para detectar se usuário está no final do chat
  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    
    // Considera "no final" se está a menos de 50px do fim
    const isAtBottom = scrollTop + clientHeight >= scrollHeight - 50;
    setIsUserAtBottom(isAtBottom);
    
    // Só executar detecção se não estiver no final
    if (!isAtBottom) {
      // Detectando data visível durante scroll
      
      // Detectar data visível durante scroll
      try {
        detectVisibleDate();
      } catch (error) {
        // Erro na detecção de data
      }
    } else {
      // Esconder indicador se estiver no final
      setShowDateIndicator(false);
    }
  };

  // Função loadOlderMessages mantida para o botão "Carregar Mais"
  const loadOlderMessages = async () => {
    if (loadingOlder || !hasMoreMessages || messages.length === 0) {
      return
    }

    const container = messagesContainerRef.current;
    if (!container) return;

    try {
      setLoadingOlder(true)
      // Carregando mensagens antigas...

      // Salvar posição atual ANTES de carregar
      const scrollHeight = container.scrollHeight;
      const scrollTop = container.scrollTop;
      
      // Salvando posição do scroll...

      // Pegar timestamp da mensagem mais antiga
      const oldestTimestamp = new Date(messages[0].timestamp)
      
      // Carregar mensagens anteriores (50 por vez, com remaining_count como fonte de verdade)
      const { messages: olderMessages, remaining } =
        await chatApi.getOlderMessagesWithRemaining(conversationId, companyId, oldestTimestamp, 50)

      if (olderMessages.length === 0) {
        setHasMoreMessages(false)
        return
      }

      setHasMoreMessages(remaining > 0)

      // Adicionar mensagens antigas no início da lista
      setMessages(prev => [...olderMessages, ...prev])

      // Restaurar posição APÓS DOM atualizar
      requestAnimationFrame(() => {
        const newScrollHeight = container.scrollHeight;
        const heightDifference = newScrollHeight - scrollHeight;
        const newScrollTop = scrollTop + heightDifference;
        
        container.scrollTop = newScrollTop;
        
        // Posição do scroll restaurada
      });

    } catch (error) {
      console.error('Erro ao carregar histórico')
    } finally {
      setLoadingOlder(false)
    }
  }

  // =====================================================
  // BUSCAR DADOS DA CONVERSA
  // =====================================================

  const fetchConversation = async () => {
    try {
      // Buscar conversa diretamente por ID — evita o limite de paginação (50)
      const { data: conv } = await supabase
        .from('chat_conversations')
        .select('*')
        .eq('id', conversationId)
        .eq('company_id', companyId)
        .maybeSingle()

      // Enriquecer com dados da instância (instance_name, instance_status, instance_deleted)
      // que não existem na tabela chat_conversations — são calculados via JOIN na RPC.
      let enriched: any = conv
      if (conv?.instance_id) {
        const { data: inst } = await supabase
          .from('whatsapp_life_instances')
          .select('instance_name, status, deleted_at')
          .eq('id', conv.instance_id)
          .maybeSingle()
        enriched = {
          ...conv,
          instance_name:    inst?.instance_name ?? 'Instância Desconectada',
          instance_status:  inst?.status        ?? 'disconnected',
          instance_deleted: inst ? inst.deleted_at !== null : false,
        }
      }

      // O nome exibido vem da view, a mesma da lista. A coluna contact_name da
      // tabela guarda o perfil do WhatsApp (pode ser ".") e não é reescrita.
      let resolvedLeadId = conv?.lead_id || null
      if (conv) {
        const { data: linked } = await supabase
          .from('chat_conversations_with_leads')
          .select('contact_name, company_name, lead_id')
          .eq('id', conversationId)
          .eq('company_id', companyId)
          .maybeSingle()

        if (linked) {
          const leadCompany = typeof linked.company_name === 'string' ? linked.company_name.trim() : ''
          enriched = {
            ...enriched,
            contact_name: linked.contact_name || conv.contact_name,
            ...(leadCompany ? { company_name: linked.company_name } : {}),
          }
          resolvedLeadId = linked.lead_id || conv.lead_id || null
        }
      }

      const published = enriched ? { ...enriched, lead_id: resolvedLeadId } : null
      setConversation(published)
      onConversationLoaded?.(published)

      const ownPhoto = resolvePhotoUrl(conv?.profile_picture_url) || null
      if (chrome === 'header') {
        conversationPhotoRef.current = ownPhoto
        setContactPhotoUrl(ownPhoto || resolvePhotoUrl(contactHint?.photo) || null)
      } else if (conv) {
        try {
          const contactInfo = await chatApi.getContactInfo(companyId, conv.contact_phone)
          setContactPhotoUrl(resolvePhotoUrl(contactInfo?.profile_picture_url) || null)
        } catch (error) {
          console.error('Erro ao carregar foto')
          setContactPhotoUrl(null)
        }

        setLeadId(resolvedLeadId)
      } else {
        setContactPhotoUrl(null)
        setLeadId(null)
      }
      if (chrome === 'header') setLeadId(resolvedLeadId)
    } catch (error) {
      console.error('Erro ao carregar conversa')
    }
  }

  // =====================================================
  // DADOS NUVEMSHOP DO LEAD (para resolução em templates de mensagem)
  // =====================================================

  useEffect(() => {
    if (!leadId) {
      setNuvemshopLeadData({ checkout_url: null, cart_total: null, checkout_id: null })
      return
    }
    supabase
      .from('leads')
      .select('nuvemshop_checkout_url, nuvemshop_checkout_id, cart_total')
      .eq('id', leadId)
      .maybeSingle()
      .then(({ data }) => {
        if (data) {
          const raw = data as Record<string, unknown>
          setNuvemshopLeadData({
            checkout_url: (raw.nuvemshop_checkout_url as string | null) ?? null,
            checkout_id:  (raw.nuvemshop_checkout_id  as string | null) ?? null,
            cart_total:   raw.cart_total != null
              ? `R$ ${Number(raw.cart_total).toFixed(2).replace('.', ',')}`
              : null,
          })
        }
      })
  }, [leadId])

  // =====================================================
  // MODAL DE ATIVIDADES
  // =====================================================

  const handleOpenActivity = (activity?: any) => {
    setSelectedActivity(activity || null)
    setShowActivityModal(true)
  }

  // =====================================================
  // CONTROLE DE ESTADO IA
  // =====================================================

  const handleAiStateChange = async (newState: 'ai_active' | 'ai_paused' | 'ai_inactive') => {
    const previous = aiState
    setAiState(newState)       // atualização otimista
    setAiStateLoading(true)
    try {
      await chatApi.setAiState(conversationId, companyId, newState)
    } catch (error) {
      console.error('Erro ao alterar estado da IA:', error)
      setAiState(previous)
      toast.error('Não foi possível alterar o estado da IA. Tente novamente.')
    } finally {
      setAiStateLoading(false)
    }
  }

  // =====================================================
  // ENVIAR MENSAGEM
  // =====================================================

  const handleSendMessage = async (messageForm: SendMessageForm) => {
    if (!messageForm.content.trim() && !messageForm.media_url) return
    const targetConversationId = conversationId
    const targetCompanyId = companyId
    const targetInstanceId = conversation?.instance_id || ''

    // 1. Criar mensagem local imediatamente (UX instantâneo)
    const replyId = replyMessageIdForSend(replyingTo, targetConversationId)
    const currentReply = replyId ? replyingTo : null
    const tempMessage: ChatMessage = {
      id: `temp-${Date.now()}`,
      conversation_id: targetConversationId,
      company_id: targetCompanyId,
      instance_id: targetInstanceId,
      message_type: messageForm.message_type,
      content: messageForm.content,
      media_url: messageForm.media_url,
      direction: 'outbound',
      status: 'sending',
      is_scheduled: false,
      sent_by: userId,
      timestamp: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
      reply_to_message_id:   currentReply?.id,
      reply_to_content:      currentReply?.content,
      reply_to_direction:    currentReply?.direction,
      reply_to_message_type: currentReply?.message_type,
    }

    try {
      setSending(true)
      setReplyingTo(null)

      // Adicionar mensagem local imediatamente
      setMessages(prev => {
        return [...prev, tempMessage]
      })

      // Incluir reply_to_message_id no form enviado ao banco
      const formWithReply: SendMessageForm = {
        ...messageForm,
        reply_to_message_id: currentReply?.id,
      }

      // Capturar antes do await para evitar qualquer risco de mutação posterior
      const sentContent = formWithReply.content
      const sentAt = tempMessage.timestamp

      // 2. Enviar para o banco
      const messageId = await chatApi.sendMessage(targetConversationId, targetCompanyId, formWithReply, userId)
      // Mensagem enviada com sucesso

      // Avaliar elegibilidade para tentativa de contato (fire-and-forget — nunca bloqueia o chat)
      if (leadId) {
        void triggerCheck(leadId, messageId)
      }

      // Reordenação otimista imediata da lista — sem aguardar o ciclo Realtime/banco
      ChatEventBus.emitConversationMessageSent(companyId, conversationId, sentContent, sentAt)

      // 3. Atualizar mensagem local com ID real (manter status 'sending')
      setMessages(prev => {
        const updated = prev.map(msg => 
          msg.id === tempMessage.id 
            ? { ...msg, id: messageId } // Não mudar status ainda, aguardar confirmação
            : msg
        )
        // Mensagem atualizada com ID real
        return updated
      })
      
      // 4. Monitorar status da mensagem em tempo real
      const checkStatusInterval = setInterval(async () => {
        try {
          // Verificando status...
          
          // Buscar apenas a mensagem específica para verificar status (usando mensagens recentes)
          const messagesData = await chatApi.getRecentMessages(conversationId, companyId, 50, userId)
          const sentMessage = messagesData?.find(m => m.id === messageId)
          
          if (sentMessage) {
            // Atualizando status...
            
            // Atualizar status na UI se mudou
            setMessages(prev => prev.map(msg => 
              msg.id === messageId 
                ? { ...msg, status: sentMessage.status }
                : msg
            ))
            
            // Se status foi atualizado para 'sent' ou 'failed', parar monitoramento
            if (sentMessage.status === 'sent' || sentMessage.status === 'failed') {
              // Parando monitoramento
              clearInterval(checkStatusInterval)
            }
          }
        } catch (error) {
          console.warn('Erro ao verificar status:', error)
        }
      }, 1000) // Verificar a cada 1 segundo
      
      // Limpar interval após 30 segundos (timeout)
      setTimeout(() => {
        clearInterval(checkStatusInterval)
        // Timeout do monitoramento
      }, 30000)
      
    } catch (error) {
      console.error('Erro ao enviar mensagem:', error)
      // Remover mensagem local em caso de erro
      setMessages(prev => prev.filter(msg => msg.id !== tempMessage.id))
      throw error
    } finally {
      setSending(false)
    }
  }

  // =====================================================
  // REAÇÃO EM MENSAGEM
  // Ajuste 3: reactingMessageId como trava para evitar requests simultâneos
  // =====================================================

  const handleReact = async (messageId: string, emoji: string | null) => {
    if (reactingMessageId === messageId) return  // trava ativa (Ajuste 3)
    setReactingMessageId(messageId)

    // Captura o estado anterior da mensagem para reverter em caso de erro
    let previousMessages: typeof messages | null = null

    // Aplica update otimista imediato — será revertido se a API falhar
    setMessages(prev => {
      previousMessages = prev
      return prev.map(msg => {
        if (msg.id !== messageId) return msg
        const currentReactions = msg.reactions ?? []
        if (emoji === null) {
          const updated = currentReactions
            .map(r => r.reacted_by_me ? { ...r, count: r.count - 1, reacted_by_me: false } : r)
            .filter(r => r.count > 0)
          return { ...msg, reactions: updated.length ? updated : undefined, my_reaction: undefined }
        } else {
          const existing = currentReactions.find(r => r.emoji === emoji)
          let updated: typeof currentReactions
          if (existing) {
            updated = currentReactions.map(r =>
              r.emoji === emoji
                ? { ...r, count: r.count + 1, reacted_by_me: true }
                : { ...r, reacted_by_me: false }
            )
          } else {
            updated = [
              ...currentReactions.map(r => ({ ...r, reacted_by_me: false })),
              { emoji, count: 1, reacted_by_me: true },
            ]
          }
          return { ...msg, reactions: updated, my_reaction: emoji }
        }
      })
    })

    try {
      await chatApi.reactToMessage(messageId, conversationId, companyId, emoji)
    } catch (err: any) {
      // Reverter update otimista — Uazapi rejeitou ou houve erro de rede
      if (previousMessages !== null) {
        setMessages(previousMessages)
      }
      toast.error(err?.message || 'Não foi possível enviar a reação')
    } finally {
      setReactingMessageId(null)
    }
  }

  useEffect(() => {
    if (!onReplyQuoteChange) setInternalReply(null)
  }, [conversationId, onReplyQuoteChange])

  useEffect(() => {
    if (chrome !== 'header' || conversationPhotoRef.current) return
    setContactPhotoUrl(resolvePhotoUrl(contactHint?.photo) || null)
  }, [chrome, contactHint?.photo, conversationId, companyId])

  useEffect(() => {
    conversationPhotoRef.current = null
    if (conversationId && companyId) {
      if (knownConversation?.id === conversationId) {
        setConversation(knownConversation)
        setLeadId(knownConversation.lead_id ?? null)
        if (chrome !== 'full') return
      } else {
        fetchConversation()
      }
      if (chrome !== 'composer') {
        ChatEventBus.emit('chat:conversation:mark-as-read', {
          conversationId,
          companyId,
          timestamp: new Date()
        })
        chatApi.markConversationAsRead(conversationId, companyId)
          .catch(error => console.warn('Erro ao marcar conversa como lida:', error))
      }
      if (chrome !== 'full') return
      // Reset de paginação ao trocar de conversa
      activeConvRef.current = conversationId
      setHasMoreMessages(true)
      setTotalMessages(null)

      fetchMessages()
    }
  }, [conversationId, companyId, chrome, knownConversation]) // CORREÇÃO: Removido fetchMessages para evitar loop infinito

  // Auto-scroll inteligente: só quando usuário está no final
  useEffect(() => {
    if (isUserAtBottom) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages, isUserAtBottom])

  // Intervalo do polling de fallback.
  // O mecanismo principal de atualização é o Supabase Realtime (useChatRealtime).
  // Este polling existe apenas como segurança: garante sincronização caso o Realtime
  // sofra queda silenciosa ou latência elevada. O valor foi aumentado de 3 s para 10 s
  // para reduzir a carga sobre o PostgREST e aliviar a pressão no pool de conexões
  // do Supabase, sem impacto funcional observável enquanto o Realtime estiver saudável.
  const CHAT_FALLBACK_POLLING_INTERVAL = 10000

  // 🔧 BACKUP: Polling para mensagens recebidas (fallback do realtime)
  useEffect(() => {
    if (chrome !== 'full' || !conversationId || !companyId) return

    // Iniciando polling backup...
    
    const pollInterval = setInterval(async () => {
      try {
        // Usar nova API de mensagens recentes para detectar novas mensagens
        const messagesData = await chatApi.getRecentMessages(conversationId, companyId, 10, userId)
        
        setMessages(prev => {
          // Verificar se há mensagens novas
          const newMessages = messagesData?.filter(msg => 
            !prev.some(prevMsg => prevMsg.id === msg.id)
          ) || []

          // Atualizar status de mensagens existentes que mudaram (ex: sending → sent)
          const withUpdatedStatus = prev.map(msg => {
            const fresh = messagesData?.find(m => m.id === msg.id)
            return fresh && fresh.status !== msg.status ? { ...msg, status: fresh.status } : msg
          })
          
          if (newMessages.length > 0) {
            return [...withUpdatedStatus, ...newMessages].sort((a, b) => 
              new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
            )
          }

          const hasStatusChange = withUpdatedStatus.some((m, i) => m.status !== prev[i]?.status)
          return hasStatusChange ? withUpdatedStatus : prev
        })
      } catch (error) {
        console.warn('Erro no polling backup:', error)
      }
    }, CHAT_FALLBACK_POLLING_INTERVAL)

    // Cleanup
    return () => {
      // Parando polling backup
      clearInterval(pollInterval)
    }
  }, [conversationId, companyId, chrome, userId])

  // ✅ CORREÇÃO: Removido listener de refreshMessages que causava loop
  // O sistema de cache + tempo real agora garante atualizações sem auto-refresh

  // =====================================================
  // SUBSCRIPTION TEMPO REAL OTIMIZADA
  // =====================================================

  // Hook para receber mensagens em tempo real desta conversa
  useConversationRealtime(
    chrome === 'full' ? conversationId : '',
    // Callback para nova mensagem recebida
    (message) => {
      // Nova mensagem recebida
      
      setMessages(prev => {
        // Evitar duplicatas
        if (prev.some(m => m.id === message.id)) {
          // Mensagem duplicada ignorada
          return prev
        }
        
        // Adicionando nova mensagem...
        
        const newMessages = [...prev, message].sort((a, b) => 
          new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
        )
        
        return newMessages
      })
    },
    // Callback para status de mensagem atualizado
    (statusUpdate) => {
      // Status atualizado
      
      setMessages(prev => 
        prev.map(m => {
          // Atualizar por ID ou por tempId (para mensagens otimísticas)
          const msg = m as any
          if (m.id === statusUpdate.messageId || msg._tempId === statusUpdate.messageId) {
            return { ...m, status: statusUpdate.status }
          }
          return m
        })
      )
    }
  )

  // ✅ NOVO: Listener para eventos do chat via Event Bus
  useChatEvent(`chat:conversation:${conversationId}:message`, (payload: any) => {
    // Evento de mensagem recebido
    
    if (payload.action === 'insert' && payload.data) {
      setMessages(prev => {
        // Evitar duplicatas
        if (prev.some(m => m.id === payload.data.id)) {
          // Mensagem duplicada ignorada
          return prev
        }
        
        // Adicionando mensagem via EventBus...
        const newMessages = [...prev, payload.data].sort((a, b) => 
          new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
        )
        
        return newMessages
      })
    }
  }, [conversationId])

  // ✅ NOVO: Listener para atualizações de status via Event Bus
  useChatEvent(`chat:conversation:${conversationId}:status`, (payload: any) => {
    // Evento de status recebido
    
    if (payload.action === 'update' && payload.data) {
      const { messageId, status } = payload.data
      setMessages(prev => 
        prev.map(m => {
          const msg = m as any
          if (m.id === messageId || msg._tempId === messageId) {
            return { ...m, status }
          }
          return m
        })
      )
    }
  }, [conversationId])

  // Fechar modal com ESC
  useEffect(() => {
    const handleEscKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && showPreviewModal) {
        closePreviewModal()
      }
    }

    if (showPreviewModal) {
      document.addEventListener('keydown', handleEscKey)
      return () => {
        document.removeEventListener('keydown', handleEscKey)
      }
    }
  }, [showPreviewModal])

  // =====================================================
  // DRAG & DROP - IMPLEMENTAÇÃO SEGURA (COMPONENTE PRINCIPAL)
  // =====================================================
  
  // Limites de arquivo (seguros e testados)
  const FILE_LIMITS = {
    image: 10 * 1024 * 1024,    // 10MB
    video: 25 * 1024 * 1024,    // 25MB  
    document: 25 * 1024 * 1024, // 25MB
    audio: 25 * 1024 * 1024     // 25MB
  }
  
  // Função para determinar tipo de arquivo
  const getFileType = (file: File): keyof typeof FILE_LIMITS => {
    const mimeType = file.type.toLowerCase()
    
    if (mimeType.startsWith('image/')) return 'image'
    if (mimeType.startsWith('video/')) return 'video'
    if (mimeType.startsWith('audio/')) return 'audio'
    return 'document'
  }
  
  // Validação segura de arquivo
  const validateDroppedFile = (file: File): { valid: boolean; error?: string } => {
    try {
      // Verificar se é realmente um arquivo
      if (!file || !file.name) {
        return { valid: false, error: 'Arquivo inválido' }
      }
      
      // Verificar tamanho
      const fileType = getFileType(file)
      const limit = FILE_LIMITS[fileType]
      
      if (file.size > limit) {
        const limitMB = Math.round(limit / (1024 * 1024))
        return { valid: false, error: `Arquivo muito grande. Limite: ${limitMB}MB` }
      }
      
      return { valid: true }
    } catch (error) {
      console.error('Erro na validação do arquivo:', error)
      return { valid: false, error: 'Erro ao validar arquivo' }
    }
  }
  
  // Event handlers para drag & drop (melhorados)
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    
    // Verificar se tem arquivos sendo arrastados (detecção melhorada)
    if (dragHasPayload(e.dataTransfer.types)) setIsDragOver(true)
  }
  
  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    
    // Só remover se realmente saiu da área (melhorado)
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX
    const y = e.clientY
    
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
      setIsDragOver(false)
    }
  }
  
  const acceptDroppedTransfer = async (dataTransfer: DataTransfer) => {
    try {
      const mediaFileData = dataTransfer.getData('mediaFile')
      
      if (mediaFileData) {
        // Mídia arrastada da biblioteca
        const mediaFile = JSON.parse(mediaFileData)
        
        let response: Response
        
        // Verificar se URL é endpoint local ou externa
        const isLocalEndpoint = mediaFile.preview_url.startsWith('/api/')
        
        // Para imagens externas (AWS S3), usar API proxy (bypass CORS)
        // Para imagens locais (/api/s3-media/), fetch direto
        if (mediaFile.file_type === 'image' && !isLocalEndpoint) {
          const proxyUrl = `/api/proxy-image?url=${encodeURIComponent(mediaFile.preview_url)}`
          response = await fetch(proxyUrl)
        } else {
          response = await fetch(mediaFile.preview_url)
        }
        
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`)
        }
        
        const blob = await response.blob()
        
        // Converter para File
        const file = new File([blob], mediaFile.original_filename, { 
          type: mediaFile.mime_type 
        })
        
        // Abrir modal de preview
        openPreviewModal(file)
        
        return
      }
      
      // Arquivos do computador (comportamento original)
      const files = Array.from(dataTransfer.files)
      
      if (files.length > 0) {
        openPreviewModal(files[0])
      }
    } catch (error) {
      console.error('Erro no drop de arquivos:', error)
      alert('Erro ao processar arquivo. Tente novamente.')
    }
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragOver(false)
    void acceptDroppedTransfer(e.dataTransfer)
  }

  // =====================================================
  // MODAL DE PREVIEW - COMO WHATSAPP WEB
  // =====================================================
  
  // Função para formatar tamanho do arquivo
  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) return '0 Bytes'
    const k = 1024
    const sizes = ['Bytes', 'KB', 'MB', 'GB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
  }
  
  // Fechar modal de preview
  const closePreviewModal = () => {
    setShowPreviewModal(false)
    setCaptionMessage('')
    if (previewFile?.url) {
      URL.revokeObjectURL(previewFile.url) // Limpar memória
    }
    setPreviewFile(null)
  }

  const acceptRef = useRef(acceptDroppedTransfer)
  acceptRef.current = acceptDroppedTransfer
  const clearDropRef = useRef(closePreviewModal)
  clearDropRef.current = closePreviewModal
  useEffect(() => {
    if (!dropBridgeRef) return
    const bridge: ChatDropBridge = {
      acceptTransfer: (dataTransfer) => { void acceptRef.current(dataTransfer) },
      clearPending: () => clearDropRef.current(),
    }
    dropBridgeRef.current = bridge
    return () => {
      if (dropBridgeRef.current === bridge) dropBridgeRef.current = null
    }
  }, [dropBridgeRef])

  useEffect(() => {
    setShowPreviewModal(false)
    setCaptionMessage('')
    setPreviewFile((current) => {
      if (current?.url) URL.revokeObjectURL(current.url)
      return null
    })
  }, [companyId, conversationId])
  
  // Enviar arquivo com legenda
  const handleSendWithCaption = async () => {
    if (!previewFile || isUploading) return

    const file = previewFile.file
    const caption = captionMessage
    const previewType = previewFile.type
    const previewName = previewFile.name
    const sendCaption = handleSendMessage
    const scopeAtStart = `${companyId}:${conversationId}`
    setIsUploading(true)
    const outcome = await manualUpload.run(file)
    if (`${companyId}:${conversationId}` !== scopeAtStart) return
    applyChatManualSend(outcome, {
      owns: manualUpload.ownsLoading,
      send: (mediaUrl) => {
        sendCaption(buildCaptionMessage({
          mimeType: previewType,
          fileName: previewName,
          caption,
          mediaUrl,
        }))
        closePreviewModal()
      },
      fail: () => {
        console.error('Erro ao enviar arquivo com legenda')
        alert('Erro ao enviar arquivo. Tente novamente.')
      },
      release: () => setIsUploading(false),
    })
  }
  
  // Modificar processDroppedFile para abrir modal ao invés de enviar diretamente
  const openPreviewModal = (file: File) => {
    // Validar arquivo primeiro
    const validation = validateDroppedFile(file)
    if (!validation.valid) {
      alert(validation.error)
      return
    }
    
    try {
      // Criar URL para preview
      const fileUrl = URL.createObjectURL(file)
      
      // Configurar preview
      // Enviando arquivo...  })
      
      // Abrir modal
      setShowPreviewModal(true)
      setPreviewFile({
        file,
        url: fileUrl,
        name: file.name,
        size: file.size,
        type: file.type
      })
    } catch (error) {
      console.error('Erro ao abrir preview:', error)
      alert('Erro ao processar arquivo.')
    }
  }

  // =====================================================
  // REPRODUÇÃO INLINE DE VÍDEOS
  // =====================================================
  
  // Função para expandir/contrair vídeo no chat
  const toggleVideoExpansion = (messageId: string, event: React.MouseEvent) => {
    event.stopPropagation()
    event.preventDefault()
    
    if (expandedVideoId === messageId) {
      // Contrair vídeo
      setExpandedVideoId(null)
    } else {
      // Expandir vídeo (e contrair outros)
      setExpandedVideoId(messageId)
    }
  }

  // =====================================================
  // DETECÇÃO INTELIGENTE DE TIPOS DE MÍDIA
  // =====================================================
  
  const getActualMessageType = actualChatMessageType
  const getSafeVideoUrl = safeVideoUrl

  // Função para tratar erro de vídeo
  const handleVideoError = (messageId: string, error: any) => {
    console.error('Erro ao carregar vídeo:', messageId, error)
    setVideoErrors(prev => new Set(prev).add(messageId))
  }

  // Função para resetar erro de vídeo (quando tentar novamente)
  const resetVideoError = (messageId: string) => {
    setVideoErrors(prev => {
      const newSet = new Set(prev)
      newSet.delete(messageId)
      return newSet
    })
  }

  // =====================================================
  // LOADING STATE
  // =====================================================

  if (loading && chrome === 'full') {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-gray-600">{t('chatArea.loadingMessages')}</p>
        </div>
      </div>
    )
  }

  // =====================================================
  // RENDER
  // =====================================================

  return (
    <div 
      className={`flex flex-col relative ${chrome === 'full' ? 'h-full' : 'shrink-0'}`}
      {...(ownsDrop ? {
        onDragOver: handleDragOver,
        onDragLeave: handleDragLeave,
        onDrop: handleDrop,
      } : {})}
    >
      {/* Header */}
      <div className={`px-6 py-4 border-b border-gray-200 bg-white ${chrome === 'composer' ? 'hidden' : ''}`}>
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-full overflow-hidden bg-gray-300 flex items-center justify-center">
              {contactPhotoUrl ? (
                <img
                  src={contactPhotoUrl}
                  alt={conversation?.contact_name || conversation?.contact_phone || t('chatArea.contactFallback')}
                  className="w-full h-full object-cover"
                />
              ) : (
                <svg className="w-5 h-5 text-gray-600" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M10 9a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H3z" clipRule="evenodd" />
                </svg>
              )}
            </div>
            <div>
              <h3 className="text-lg font-medium text-gray-900 truncate">
                {conversation?.contact_name || contactHint?.name || conversation?.contact_phone || contactHint?.phone || t('chatArea.conversationFallback')}
                {/* NOVO: Empresa na mesma linha com tracinho */}
                {conversation?.company_name && conversation.company_name.trim() !== '' && (
                  <span className="text-sm text-slate-500 font-normal"> - {conversation.company_name}</span>
                )}
              </h3>
              
              {(conversation?.contact_name || contactHint?.name) && (
                <p className="text-sm text-gray-600">{conversation?.contact_phone || contactHint?.phone}</p>
              )}
            </div>
          </div>

          <div className="flex items-center space-x-2">
            {/* Badge de Atividades */}
            {leadId && (
              <ActivityBadge
                leadId={leadId}
                companyId={companyId}
                refreshToken={activityListVersion}
                onActivityClick={handleOpenActivity}
              />
            )}

            {conversation?.assigned_to && (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
                {t('chatArea.assignedBadge')}
              </span>
            )}

            {/* Controle de estado IA — botão compacto com dropdown */}
            {conversation?.ai_assignment_id && aiState && (() => {
              type AiStateKey = 'ai_active' | 'ai_paused' | 'ai_inactive'

              const stateConfig: Record<AiStateKey, {
                dot:         string
                pulse:       boolean
                label:       string
                description: string
                pill:        string
              }> = {
                ai_active:   {
                  dot:         'bg-green-500',
                  pulse:       true,
                  label:       'IA Ativa',
                  description: 'Respondendo automaticamente',
                  pill:        'bg-green-50 border-green-200 text-green-700 hover:bg-green-100',
                },
                ai_paused:   {
                  dot:         'bg-amber-400',
                  pulse:       false,
                  label:       'IA Pausada',
                  description: 'Humano assumiu o controle',
                  pill:        'bg-amber-50 border-amber-200 text-amber-700 hover:bg-amber-100',
                },
                ai_inactive: {
                  dot:         'bg-red-400',
                  pulse:       false,
                  label:       'IA Desligada',
                  description: 'Agente removido da conversa',
                  pill:        'bg-red-50 border-red-200 text-red-700 hover:bg-red-100',
                },
              }

              const allOptions: { state: AiStateKey; label: string; description: string }[] = [
                { state: 'ai_active',   label: 'Ativar IA',     description: 'Responde automaticamente'    },
                { state: 'ai_paused',   label: 'Pausar IA',     description: 'Humano assume o controle'    },
                { state: 'ai_inactive', label: 'Desligar IA',   description: 'Remove o agente da conversa' },
              ]

              const current = stateConfig[aiState as AiStateKey]
              if (!current) return null

              return (
                <div className="relative" ref={aiDropdownRef}>
                  {/* Botão compacto */}
                  <button
                    onClick={() => setAiDropdownOpen(v => !v)}
                    disabled={aiStateLoading}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border transition-all duration-150 disabled:opacity-50 disabled:cursor-not-allowed ${current.pill}`}
                    title={current.label}
                  >
                    {aiStateLoading ? (
                      <span className="w-2 h-2 rounded-full border-2 border-current border-t-transparent animate-spin" />
                    ) : (
                      <span className="relative flex items-center justify-center w-2 h-2">
                        {current.pulse && (
                          <span className={`absolute inline-flex w-full h-full rounded-full opacity-75 animate-ping ${current.dot}`} />
                        )}
                        <span className={`relative inline-flex w-2 h-2 rounded-full ${current.dot}`} />
                      </span>
                    )}
                    <Bot className="w-3 h-3" />
                    <span>IA</span>
                    <ChevronDown className={`w-3 h-3 transition-transform duration-200 ${aiDropdownOpen ? 'rotate-180' : ''}`} />
                  </button>

                  {/* Dropdown */}
                  {aiDropdownOpen && (
                    <div className="absolute right-0 top-full mt-2 w-56 bg-white rounded-xl shadow-xl border border-gray-100 z-50 overflow-hidden animate-in fade-in slide-in-from-top-1 duration-150">
                      <div className="px-3 py-2 border-b border-gray-50">
                        <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Status do Agente</p>
                      </div>
                      {allOptions.map(({ state, label, description }) => {
                        const cfg   = stateConfig[state]
                        const isCurrent = state === aiState
                        return (
                          <button
                            key={state}
                            disabled={aiStateLoading || isCurrent}
                            onClick={() => {
                              setAiDropdownOpen(false)
                              if (!isCurrent) handleAiStateChange(state)
                            }}
                            className={`w-full flex items-start gap-3 px-3 py-2.5 text-left transition-colors
                              ${isCurrent
                                ? 'bg-gray-50 cursor-default'
                                : 'hover:bg-gray-50 cursor-pointer'
                              }`}
                          >
                            <span className="relative flex items-center justify-center w-2.5 h-2.5 mt-1 flex-shrink-0">
                              {cfg.pulse && isCurrent && (
                                <span className={`absolute inline-flex w-full h-full rounded-full opacity-60 animate-ping ${cfg.dot}`} />
                              )}
                              <span className={`relative inline-flex w-2.5 h-2.5 rounded-full ${cfg.dot}`} />
                            </span>
                            <div className="flex-1 min-w-0">
                              <p className={`text-xs font-semibold ${isCurrent ? 'text-gray-900' : 'text-gray-700'}`}>
                                {isCurrent ? cfg.label : label}
                              </p>
                              <p className="text-[10px] text-gray-400 mt-0.5">{description}</p>
                            </div>
                            {isCurrent && (
                              <svg className="w-3.5 h-3.5 text-gray-400 mt-0.5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                              </svg>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })()}
            
            {/* Botão de Reload para Mensagens */}
            <button 
              onClick={fetchMessages}
              disabled={loading}
              className="p-2 text-gray-400 hover:text-blue-600 rounded-lg hover:bg-blue-50 transition-colors disabled:opacity-50"
              title={t('chatArea.reloadMessagesTitle')}
            >
              <svg 
                className={`w-5 h-5 ${loading ? 'animate-spin' : ''}`} 
                fill="none" 
                viewBox="0 0 24 24" 
                stroke="currentColor"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
            </button>
            
            <button className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 5v.01M12 12v.01M12 19v.01M12 6a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2z" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {/* Banner de Atividade Urgente */}
      {leadId && chrome !== 'composer' && (
        <ActivityBanner
          leadId={leadId}
          companyId={companyId}
          refreshToken={activityListVersion}
          onViewDetails={handleOpenActivity}
        />
      )}

      {/* Alerta de Instância Desconectada/Deletada */}
      {conversation && chrome !== 'composer' && (
        <div className="px-6 pt-4">
          <InstanceAlert
            conversationId={conversationId}
            instanceId={(conversation as any).instance_id}
            instanceName={(conversation as any).instance_name}
            instanceStatus={(conversation as any).instance_status}
            instanceDeleted={(conversation as any).instance_deleted}
            companyId={companyId}
            userId={userId}
            onMigrationComplete={fetchConversation}
          />
        </div>
      )}

      {/* Overlay de Drag & Drop - Cobertura total como WhatsApp Web */}
      {isDragOver && (
        <div className="absolute inset-0 bg-green-50 bg-opacity-95 border-4 border-dashed border-green-400 flex items-center justify-center z-[9999]">
          <div className="text-center bg-white p-8 rounded-xl shadow-lg border border-green-200">
            <div className="text-6xl mb-4">📎</div>
            <div className="text-green-700 text-2xl font-semibold mb-2">{t('chatArea.dragTitle')}</div>
            <div className="text-green-600 text-lg">{t('chatArea.dragSubtitle')}</div>
            <div className="text-green-500 text-sm mt-3">
              {t('chatArea.dragLimits')}
            </div>
          </div>
        </div>
      )}

      {/* Modal de Preview - Como WhatsApp Web */}
      {showPreviewModal && previewFile && (
        <div className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-[10000]">
          <div className="bg-white rounded-lg max-w-2xl w-full mx-4 max-h-[90vh] flex flex-col">
            
            {/* Header com botão fechar */}
            <div className="flex justify-between items-center p-4 border-b">
              <h3 className="text-lg font-semibold">{t('chatArea.previewSendFile')}</h3>
              <button 
                onClick={closePreviewModal}
                className="text-gray-400 hover:text-gray-600 text-2xl leading-none"
              >
                ✕
              </button>
            </div>
            
            {/* Preview da imagem/arquivo */}
            <div className="flex-1 p-4 flex items-center justify-center bg-gray-50 min-h-[300px]">
              {previewFile.type.startsWith('image/') ? (
                <img 
                  src={previewFile.url} 
                  alt={t('chatArea.previewAlt')} 
                  className="max-w-full max-h-96 object-contain rounded shadow-lg"
                />
              ) : previewFile.type.startsWith('video/') ? (
                <div className="text-center">
                  <video 
                    src={previewFile.url}
                    controls
                    className="max-w-full max-h-96 rounded shadow-lg bg-black"
                    preload="metadata"
                    style={{ maxHeight: '400px' }}
                  >
                    <p>{t('chatArea.videoNotSupported')}</p>
                  </video>
                  <div className="mt-3">
                    <p className="text-gray-700 font-medium">{previewFile.name}</p>
                    <p className="text-sm text-gray-500">{formatFileSize(previewFile.size)}</p>
                  </div>
                </div>
              ) : (
                <div className="text-center">
                  <div className="text-6xl mb-4">📄</div>
                  <p className="text-gray-700 font-medium">{previewFile.name}</p>
                  <p className="text-sm text-gray-500 mt-1">{formatFileSize(previewFile.size)}</p>
                </div>
              )}
            </div>
            
            {/* Campo de mensagem e botão enviar */}
            <div className="p-4 border-t bg-white">
              <div className="flex items-end space-x-3">
                <div className="flex-1">
                  <textarea
                    value={captionMessage}
                    onChange={(e) => setCaptionMessage(e.target.value)}
                    placeholder={t('chatArea.captionPlaceholder')}
                    disabled={isUploading}
                    className={`w-full px-3 py-2 border border-gray-300 rounded-lg resize-none focus:ring-2 focus:ring-green-500 focus:border-green-500 ${
                      isUploading ? 'bg-gray-100 cursor-not-allowed' : ''
                    }`}
                    rows={3}
                    onKeyPress={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !isUploading) {
                        e.preventDefault()
                        handleSendWithCaption()
                      }
                    }}
                  />
                </div>
                <button
                  onClick={handleSendWithCaption}
                  disabled={isUploading}
                  className={`p-3 rounded-full transition-colors ${
                    isUploading 
                      ? 'bg-gray-400 cursor-not-allowed' 
                      : 'bg-green-500 hover:bg-green-600 text-white'
                  }`}
                >
                  {isUploading ? (
                    <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                      <path d="M10.894 2.553a1 1 0 00-1.788 0l-7 14a1 1 0 001.169 1.409l5-1.429A1 1 0 009 15.571V11a1 1 0 112 0v4.571a1 1 0 00.725.962l5 1.428a1 1 0 001.17-1.408l-7-14z"/>
                    </svg>
                  )}
                </button>
              </div>
            </div>
            
          </div>
        </div>
      )}

      {/* Mensagens */}
      <div 
        ref={messagesContainerRef}
        className={`flex-1 overflow-y-auto p-4 space-y-4 bg-[#f5f2eb] relative ${chrome === 'full' ? '' : 'hidden'}`}
        onScroll={handleScroll}
      >
        {/* Indicador de data flutuante */}
        <DateIndicator date={currentVisibleDate || ''} visible={showDateIndicator} />
        {messages.length === 0 ? (
          <div className="text-center py-8">
            <svg className="mx-auto h-12 w-12 text-gray-400 mb-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-3.582 8-8 8a8.955 8.955 0 01-2.697-.413l-2.725.725c-.25.067-.516-.073-.573-.323a.994.994 0 01-.006-.315l.725-2.725A8.955 8.955 0 013 12c0-4.418 3.582-8 8-8s8 3.582 8 8z" />
            </svg>
            <p className="text-gray-600">{t('chatArea.emptyMessages')}</p>
            <p className="text-sm text-gray-500 mt-1">{t('chatArea.emptyMessagesHint')}</p>
          </div>
        ) : (
          <>
            {/* Contador de mensagens + botão "Carregar Mais" no topo */}
            {totalMessages !== null && (
              <p className="text-xs text-gray-400 text-center pt-3 pb-1">
                {hasMoreMessages
                  ? t('chatArea.messagesCount', {
                      shown: messages.filter(m => !m.id.startsWith('temp-')).length,
                      total: totalMessages,
                    })
                  : t('chatArea.messagesTotal', { total: totalMessages })
                }
              </p>
            )}
            {hasMoreMessages && (
              <div className="text-center pb-3 border-b border-gray-200 mb-4">
                <button
                  onClick={loadOlderMessages}
                  disabled={loadingOlder}
                  className="inline-flex items-center px-4 py-2 text-sm text-blue-600 hover:text-blue-800 hover:bg-blue-50 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {loadingOlder ? (
                    <>
                      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600 mr-2"></div>
                      {t('chatArea.loadMoreLoading')}
                    </>
                  ) : (
                    <>
                      <svg className="w-4 h-4 mr-2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
                      </svg>
                      {t('chatArea.loadMore')}
                    </>
                  )}
                </button>
              </div>
            )}
            
            {messages.map((message, index) => (
              <React.Fragment key={message.id}>
                {/* Mensagem com data-attribute para detecção */}
                <div data-message-date={message.timestamp}>
                  <MessageBubble
                    message={message}
                    isOwn={message.direction === 'outbound'}
                    expandedVideoId={expandedVideoId}
                    onToggleVideoExpansion={toggleVideoExpansion}
                    getActualMessageType={getActualMessageType}
                    videoErrors={videoErrors}
                    getSafeVideoUrl={getSafeVideoUrl}
                    onVideoError={handleVideoError}
                    onResetVideoError={resetVideoError}
                    onReply={setReplyingTo}
                    onReact={handleReact}
                    reactingMessageId={reactingMessageId}
                    showTimestamp={
                      index === 0 ||
                      (messages[index - 1] && (() => {
                        try {
                          const currentTime = message.timestamp instanceof Date ? 
                            message.timestamp.getTime() : new Date(message.timestamp).getTime()
                          const prevTime = messages[index - 1].timestamp instanceof Date ? 
                            messages[index - 1].timestamp.getTime() : new Date(messages[index - 1].timestamp).getTime()
                          return Math.abs(currentTime - prevTime) > 300000 // 5 minutos
                        } catch (error) {
                          console.warn('⚠️ Erro ao calcular timestamp, mostrando sempre:', error)
                          return true // Mostrar timestamp em caso de erro
                        }
                      })())
                    }
                  />
                </div>
              </React.Fragment>
            ))}
          </>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Barra de reply — exibida acima do input quando há mensagem sendo respondida */}
      {replyingTo && chrome !== 'header' && (
        <div className="border-t border-gray-200 bg-gray-50 px-4 py-2 flex items-center gap-3">
          <div className="flex-1 min-w-0 border-l-4 border-green-500 pl-3">
            <p className="text-xs font-semibold text-green-700 mb-0.5">
              {replyingTo.direction === 'outbound' ? 'Você' : 'Contato'}
            </p>
            <p className="text-xs text-gray-600 truncate">
              {replyingTo.content || (replyingTo.message_type !== 'text' ? `[${replyingTo.message_type}]` : '')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setReplyingTo(null)}
            className="flex-shrink-0 p-1 text-gray-400 hover:text-gray-600 rounded transition-colors"
            title="Cancelar resposta"
            aria-label="Cancelar resposta"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {/* Input */}
      <div className={`border-t border-gray-200 bg-white p-4 flex flex-col gap-2 ${chrome === 'header' ? 'hidden' : ''}`}>

        {/* Painel de sugestão de resposta — exibido acima do textarea */}
        {showSuggestionPanel && (
          <SuggestionPanel
            conversationId={conversationId}
            onSelect={(text) => {
              setPendingSuggestion(text)
              setShowSuggestionPanel(false)
            }}
            onClose={() => setShowSuggestionPanel(false)}
          />
        )}

        <MessageInput
          onSendMessage={handleSendMessage}
          onPreviewFile={openPreviewModal}
          disabled={sending}
          placeholder={t('input.placeholder')}
          companyId={companyId}
          conversationId={conversationId}
          userId={userId}
          prefillValue={pendingSuggestion ?? undefined}
          onPrefillConsumed={() => setPendingSuggestion(null)}
          onToggleSuggestion={() => setShowSuggestionPanel(p => !p)}
          isSuggestionActive={showSuggestionPanel}
          leadName={conversation?.contact_name ?? ''}
          leadPhone={conversation?.contact_phone ?? ''}
          leadCompany={conversation?.company_name ?? ''}
          attendantName={attendantName}
          nuvemshopLeadData={nuvemshopLeadData}
        />
      </div>

      {/* Modal de Atividade */}
      {showActivityModal && (
        <ActivityModal
          activity={selectedActivity}
          onClose={() => setShowActivityModal(false)}
          onSave={() => {
            setShowActivityModal(false)
            setSelectedActivity(null)
            setActivityListVersion(version => version + 1)
          }}
        />
      )}

      {/* Modal de Tentativa de Contato — exibido após envio bem-sucedido quando elegível */}
      <ContactAttemptModal
        companyId={companyId}
        modalState={modalState}
        onClose={dismiss}
      />
    </div>
  )
}

// =====================================================
// COMPONENTE BOLHA DE MENSAGEM
// =====================================================

interface MessageBubbleProps {
  message: ChatMessage
  isOwn: boolean
  showTimestamp?: boolean
  expandedVideoId: string | null
  onToggleVideoExpansion: (messageId: string, event: React.MouseEvent) => void
  getActualMessageType: (message: ChatMessage) => string
  videoErrors: Set<string>
  getSafeVideoUrl: (url: string) => string | null
  onVideoError: (messageId: string, error: any) => void
  onResetVideoError: (messageId: string) => void
  onReply?: (message: ChatMessage) => void
  onReact?: (messageId: string, emoji: string | null) => void
  reactingMessageId?: string | null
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
          className="text-blue-600 hover:text-blue-800 underline break-all"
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

// Componente para indicador de data flutuante (durante scroll)
export const DateIndicator: React.FC<{ date: string; visible: boolean }> = ({ date, visible }) => (
  <div 
    className={`
      absolute top-4 left-1/2 transform -translate-x-1/2 z-10
      bg-black bg-opacity-75 text-white text-xs px-3 py-1 rounded-full
      transition-all duration-200 ease-in-out pointer-events-none
      ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2'}
    `}
  >
    {date}
  </div>
);

// =====================================================
// COMPONENTE PLAYER DE ÁUDIO ESTILO WHATSAPP WEB
// =====================================================

interface AudioWhatsAppPlayerProps {
  message: ChatMessage
  isOwn: boolean
  formatDateTime: (date: Date) => string
  getStatusIcon: (status: ChatMessage['status']) => React.ReactNode
}

const AudioWhatsAppPlayer: React.FC<AudioWhatsAppPlayerProps> = ({
  message,
  isOwn,
  formatDateTime,
  getStatusIcon
}) => {
  const { t } = useTranslation('chat')
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const audioRef = useRef<HTMLAudioElement>(null)

  // Resolve /api/chat-media/ paths para signed URLs antes de setar o src.
  // O <audio src> não envia headers de auth, então fazemos fetch autenticado
  // aqui, seguimos o redirect 302 e usamos response.url (a signed URL) como src.
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(null)
  const [srcLoading, setSrcLoading] = useState(false)

  useEffect(() => {
    let url = message.media_url
    if (!url) { setResolvedSrc(null); return }

    // Normaliza URLs antigas do bucket público para o proxy autenticado.
    // Não altera banco, não faz backfill — apenas redireciona no frontend.
    const SUPABASE_PUBLIC_CHAT_MEDIA = /\/storage\/v1\/object\/public\/chat-media\/(.+)/
    const legacyMatch = url.match(SUPABASE_PUBLIC_CHAT_MEDIA)
    if (legacyMatch) {
      const filename = legacyMatch[1]
      console.log('[AudioPlayer] URL legada detectada → redirecionando para proxy:', filename)
      url = `/api/chat-media/${filename}`
    }

    if (!url.startsWith('/api/chat-media/')) {
      console.log('[AudioPlayer] URL direta (não proxy):', url)
      setResolvedSrc(url)
      return
    }

    console.log('[AudioPlayer] Resolvendo proxy URL:', url)
    setSrcLoading(true)
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session) {
        console.warn('[AudioPlayer] Sem sessão ativa — resolvedSrc ficará null')
        setSrcLoading(false)
        return
      }
      fetch(url, {
        headers: { Authorization: `Bearer ${session.access_token}` },
        redirect: 'follow',
      })
        .then(async res => {
          console.log('[AudioPlayer] fetch resultado:', res.status, 'ok:', res.ok)
          if (res.ok) {
            // Detecta o formato real pelos magic bytes para usar o MIME type correto.
            // Forçar audio/ogg sem verificar os bytes faz o browser rejeitar
            // arquivos que não são OGG válido (ex: salvos com extensão errada).
            const arrayBuffer = await res.arrayBuffer()
            const bytes = new Uint8Array(arrayBuffer.slice(0, 4))
            const hex = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(' ')

            let mimeType = 'audio/ogg'
            if (bytes[0] === 0x4F && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
              mimeType = 'audio/ogg'                   // OGG: "OggS"
            } else if (bytes[0] === 0x1A && bytes[1] === 0x45 && bytes[2] === 0xDF && bytes[3] === 0xA3) {
              mimeType = 'audio/webm'                  // WebM/MKV
            } else if (bytes[0] === 0xFF && (bytes[1] & 0xE0) === 0xE0) {
              mimeType = 'audio/mpeg'                  // MP3 frame sync
            } else if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
              mimeType = 'audio/mpeg'                  // MP3 com header ID3
            }

            console.log('[AudioPlayer] magic bytes:', hex, '→ mimeType:', mimeType, 'tamanho:', arrayBuffer.byteLength)
            const audioBlob = new Blob([arrayBuffer], { type: mimeType })
            const blobUrl = URL.createObjectURL(audioBlob)
            setResolvedSrc(blobUrl)
          } else {
            console.error('[AudioPlayer] fetch falhou com status:', res.status)
          }
        })
        .catch(err => {
          console.error('[AudioPlayer] fetch ERRO:', err)
        })
        .finally(() => setSrcLoading(false))
    }).catch(err => {
      console.error('[AudioPlayer] getSession ERRO:', err)
      setSrcLoading(false)
    })
  }, [message.media_url])

  // Libera o Blob URL da memória ao desmontar ou quando resolvedSrc mudar.
  useEffect(() => {
    return () => {
      if (resolvedSrc?.startsWith('blob:')) {
        URL.revokeObjectURL(resolvedSrc)
      }
    }
  }, [resolvedSrc])

  // Força o <audio> a recarregar quando resolvedSrc é definido.
  // React atualiza o atributo src, mas não chama load() automaticamente
  // quando o elemento estava em NETWORK_NO_SOURCE — sem isso play() falha.
  useEffect(() => {
    if (resolvedSrc && audioRef.current) {
      audioRef.current.load()
      console.log('[AudioPlayer] audio.load() chamado para resolvedSrc:', resolvedSrc.slice(0, 60))
    }
  }, [resolvedSrc])

  // Waveform visual - barras com alturas diferentes
  const waveformBars = [3, 6, 4, 8, 5, 7, 3, 6, 4, 8, 5, 7, 4, 6, 3, 5, 8, 4, 6, 2]

  // #region agent log
  useEffect(() => {
    console.log('[AudioPlayer] montado — mediaUrl:', message.media_url, 'type:', message.message_type)
  }, []);
  // #endregion

  const handlePlayPause = () => {
    // #region agent log
    console.log('[AudioPlayer] handlePlayPause — resolvedSrc:', resolvedSrc, 'srcLoading:', srcLoading, 'audioRef:', !!audioRef.current)
    // #endregion
    if (audioRef.current) {
      if (isPlaying) {
        audioRef.current.pause()
        setIsPlaying(false)
      } else {
        // #region agent log
        console.log('[AudioPlayer] play() chamado — src:', audioRef.current.src, 'networkState:', audioRef.current.networkState, 'readyState:', audioRef.current.readyState)
        // #endregion
        audioRef.current.play()
          .then(() => {
            setIsPlaying(true)
            // #region agent log
            console.log('[AudioPlayer] play() OK')
            // #endregion
          })
          .catch((err: Error) => {
            setIsPlaying(false)
            // #region agent log
            console.error('[AudioPlayer] play() REJEITADO:', err.name, err.message, 'networkState:', audioRef.current?.networkState, 'readyState:', audioRef.current?.readyState, 'mediaError:', audioRef.current?.error?.code)
            // #endregion
          })
      }
    }
  }

  const handleLoadedMetadata = () => {
    if (audioRef.current) {
      setDuration(audioRef.current.duration)
    }
  }

  const handleTimeUpdate = () => {
    if (audioRef.current) {
      setCurrentTime(audioRef.current.currentTime)
    }
  }

  const handleEnded = () => {
    setIsPlaying(false)
    setCurrentTime(0)
  }

  const formatTime = (time: number) => {
    const minutes = Math.floor(time / 60)
    const seconds = Math.floor(time % 60)
    return `${minutes}:${seconds.toString().padStart(2, '0')}`
  }

  const progress = duration > 0 ? (currentTime / duration) * 100 : 0

  return (
    <div
      className={`rounded-lg p-3 max-w-sm shadow-sm ${
        isOwn ? 'bg-[#dcf8c6]' : 'bg-white border border-gray-200'
      }`}
      role="group"
      aria-label={t('message.a11y.audioPlayer')}
    >
      <div className="flex items-center space-x-3">
        {/* Player Controls */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center space-x-2">
            {/* Play/Pause Button */}
            <button 
              type="button"
              onClick={handlePlayPause}
              disabled={srcLoading || !resolvedSrc}
              aria-label={isPlaying ? t('message.actions.pause') : t('message.actions.play')}
              title={isPlaying ? t('message.actions.pause') : t('message.actions.play')}
              className="w-8 h-8 bg-[#34b7f1] hover:bg-[#2da5e0] rounded-full flex items-center justify-center transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {srcLoading ? (
                <svg className="w-3 h-3 text-white animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"/>
                </svg>
              ) : isPlaying ? (
                <svg className="w-4 h-4 text-white" fill="currentColor" viewBox="0 0 20 20">
                  <path d="M5.5 3.5A1.5 1.5 0 017 2h6a1.5 1.5 0 011.5 1.5v13a1.5 1.5 0 01-1.5 1.5H7A1.5 1.5 0 015.5 16.5v-13z"/>
                </svg>
              ) : (
                <svg className="w-4 h-4 text-white ml-0.5" fill="currentColor" viewBox="0 0 20 20">
                  <path d="M6.3 2.841A1.5 1.5 0 004 4.11V15.89a1.5 1.5 0 002.3 1.269l9.344-5.89a1.5 1.5 0 000-2.538L6.3 2.84z"/>
                </svg>
              )}
            </button>
            
            {/* Waveform Visual */}
            <div className="flex-1 flex items-center space-x-0.5 relative">
              {waveformBars.map((height, index) => {
                const barProgress = (index / waveformBars.length) * 100
                const isActive = barProgress <= progress
                return (
                  <div 
                    key={index}
                    className={`rounded-full transition-colors duration-150 ${
                      isActive ? 'bg-[#34b7f1]' : 'bg-gray-300'
                    }`}
                    style={{
                      width: '3px',
                      height: `${height * 2}px`
                    }}
                  />
                )
              })}
            </div>
          </div>
          
          {/* Duration */}
          <div className="text-xs text-gray-600 mt-1">
            {duration > 0 ? formatTime(duration) : '0:00'}
          </div>
        </div>
        
        {/* Timestamp + Status */}
        <div className="text-xs text-gray-500 text-right flex flex-col items-end">
          <span className="text-[11px]">
            {formatDateTime(message.timestamp)}
          </span>
          {isOwn && (
            <div className="mt-1">
              {getStatusIcon(
                (message.media_url || message.uazapi_message_id) && message.status === 'failed'
                  ? 'sent'
                  : message.status
              )}
            </div>
          )}
        </div>
      </div>
      
      {/* Audio element oculto */}
      <audio
        ref={audioRef}
        src={resolvedSrc ?? undefined}
        aria-label={t('message.labels.audio')}
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={handleTimeUpdate}
        onEnded={handleEnded}
        preload="metadata"
      />
    </div>
  )
}

export const MessageBubble: React.FC<MessageBubbleProps> = ({
  message,
  isOwn,
  showTimestamp,
  expandedVideoId,
  onToggleVideoExpansion,
  getActualMessageType,
  videoErrors,
  getSafeVideoUrl,
  onVideoError,
  onResetVideoError,
  onReply,
  onReact,
  reactingMessageId,
}) => {
  const [hovered, setHovered] = React.useState(false)
  const [showReactionPicker, setShowReactionPicker] = React.useState(false)
  const [expanded, setExpanded] = React.useState(false)
  const reactionPickerRef = React.useRef<HTMLDivElement>(null)
  const READ_MORE_THRESHOLD = 600

  // Fechar picker ao clicar fora
  React.useEffect(() => {
    if (!showReactionPicker) return
    const handler = (e: MouseEvent) => {
      if (reactionPickerRef.current && !reactionPickerRef.current.contains(e.target as Node)) {
        setShowReactionPicker(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [showReactionPicker])

  const isReacting = reactingMessageId === message.id
  const { t } = useTranslation('chat')
  const formatDateTime = (date: Date | string) => {
    const d = date instanceof Date ? date : new Date(date as string)
    if (isNaN(d.getTime())) return ''
    return d.toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }) + ' ' + d.toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit'
    })
  }

  // Detectar tipo real da mensagem (unificar enviados e recebidos)
  const actualMessageType = getActualMessageType(message)

  const getStatusIcon = (status: ChatMessage['status']) => {
    switch (status) {
      case 'sending':
        return <div className="w-3 h-3 border border-gray-400 border-t-transparent rounded-full animate-spin" />
      case 'sent':
        return (
          <div className="flex items-center">
            <svg className="w-4 h-4 text-gray-400" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
            </svg>
            <svg className="w-4 h-4 text-gray-400 -ml-3" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
            </svg>
          </div>
        )
      case 'delivered':
        return (
          <div className="flex items-center">
            <svg className="w-4 h-4 text-blue-500" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
            </svg>
            <svg className="w-4 h-4 text-blue-500 -ml-3" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
            </svg>
          </div>
        )
      case 'read':
        return (
          <div className="flex items-center">
            <svg className="w-4 h-4 text-green-500" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
            </svg>
            <svg className="w-4 h-4 text-green-500 -ml-3" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
            </svg>
          </div>
        )
      case 'failed':
        return <svg className="w-4 h-4 text-red-500" fill="currentColor" viewBox="0 0 20 20">
          <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
        </svg>
      default:
        return null
    }
  }

  const isAudioMessage = (() => {
    if (message.message_type === 'audio') return true
    if (!message.media_url) return false
    return /\.(ogg|mp3|wav)(?:$|[?#])/i.test(message.media_url)
  })()

  return (
    <div
      className={`flex ${isOwn ? 'justify-end' : 'justify-start'} group`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {/* Botão Responder — aparece no hover, lado esquerdo para outbound */}
      {isOwn && hovered && onReply && (
        <div className="order-1 flex items-center pr-2 opacity-0 group-hover:opacity-100 transition-opacity">
          <button
            type="button"
            onClick={() => onReply(message)}
            className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-full transition-colors"
            title="Responder"
            aria-label="Responder mensagem"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" />
            </svg>
          </button>
        </div>
      )}

      <div className={`max-w-xs lg:max-w-md ${isOwn ? 'order-2' : 'order-1'}`}>
        {showTimestamp && (
          <div className="text-center text-[11px] text-gray-500 mb-2">
            {formatDateTime(message.timestamp)}
          </div>
        )}

        {/* Botões de ação para mensagens inbound — responder + reagir */}
        {!isOwn && hovered && (onReply || onReact) && (
          <div className="flex justify-end mb-0.5 gap-1 opacity-0 group-hover:opacity-100 transition-opacity relative">
            {onReply && (
              <button
                type="button"
                onClick={() => onReply(message)}
                className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-full transition-colors"
                title="Responder"
                aria-label="Responder mensagem"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" />
                </svg>
              </button>
            )}
            {onReact && message.uazapi_message_id && (
              <div className="relative" ref={reactionPickerRef}>
                <button
                  type="button"
                  onClick={() => !isReacting && setShowReactionPicker(v => !v)}
                  disabled={isReacting}
                  className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-full transition-colors disabled:opacity-40"
                  title="Reagir"
                  aria-label="Reagir à mensagem"
                >
                  {isReacting
                    ? <div className="w-4 h-4 border border-gray-400 border-t-transparent rounded-full animate-spin" />
                    : <span className="text-sm leading-none">😊</span>
                  }
                </button>
                {showReactionPicker && (
                  <div className="absolute bottom-full right-0 mb-1 z-50 bg-white border border-gray-200 rounded-xl shadow-lg p-2 flex gap-1">
                    {['👍','❤️','😂','😮','😢','🙏'].map(e => (
                      <button
                        key={e}
                        type="button"
                        onClick={() => {
                          setShowReactionPicker(false)
                          const isMine = message.my_reaction === e
                          onReact(message.id, isMine ? null : e)
                        }}
                        className={`text-xl hover:scale-125 transition-transform rounded p-0.5 ${
                          message.my_reaction === e ? 'bg-blue-100 ring-1 ring-blue-400' : ''
                        }`}
                        title={message.my_reaction === e ? 'Remover reação' : e}
                        aria-label={e}
                      >
                        {e}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Layout especial para mensagens de áudio - Estilo WhatsApp Web */}
        {message.media_url && isAudioMessage ? (
          <AudioWhatsAppPlayer 
            message={message}
            isOwn={isOwn}
            formatDateTime={formatDateTime}
            getStatusIcon={getStatusIcon}
          />
        ) : (
          /* Layout normal para outras mensagens */
          <div
            className={`px-4 py-2 rounded-lg ${
              isOwn
                ? 'bg-[#dcf8c6] text-gray-900'
                : 'bg-white text-gray-900'
            }`}
          >

          {/* Preview de mensagem respondida — exibido dentro do bubble */}
          {message.reply_to_message_id && (
            <div className={`mb-2 rounded px-2 py-1.5 text-xs border-l-4 ${
              isOwn
                ? 'bg-[#c6e6b0] border-green-600'
                : 'bg-gray-100 border-gray-400'
            }`}>
              <p className={`font-semibold mb-0.5 ${isOwn ? 'text-green-800' : 'text-gray-700'}`}>
                {message.reply_to_direction === 'outbound' ? 'Você' : 'Contato'}
              </p>
              <p className="text-gray-600 truncate">
                {message.reply_to_content
                  || (message.reply_to_message_type && message.reply_to_message_type !== 'text'
                    ? `[${message.reply_to_message_type}]`
                    : '...')}
              </p>
            </div>
          )}

          {!message.media_url && (actualMessageType === 'image' || actualMessageType === 'video' || actualMessageType === 'document') && (
            <p className="text-sm" data-testid="msg-media-pending">
              {actualMessageType === 'image' ? 'Imagem' : actualMessageType === 'video' ? 'Vídeo' : 'Documento'}
            </p>
          )}

          {message.media_url && actualMessageType === 'image' && (
            <div className="mb-1">
              <img
                src={message.media_url}
                alt={message.content || t('message.a11y.imageAltFallback')}
                className="max-w-xs max-h-64 rounded-md object-cover cursor-pointer hover:opacity-90 transition-opacity"
                onClick={() => window.open(message.media_url, '_blank')}
                onError={(e) => {
                  console.error('❌ Erro ao carregar imagem:', {
                    url: message.media_url?.substring(0, 50) + '...',
                    error: e,
                    messageId: message.id
                  });
                }}
              />
            </div>
          )}

          {message.media_url && actualMessageType === 'video' && (
            <div className={`mb-1 relative transition-all duration-300 ${
              expandedVideoId === message.id ? 'max-w-md' : 'max-w-xs'
            }`}>
              {!videoErrors.has(message.id) ? (
                <>
                  <video 
                    src={message.media_url}
                    className="w-full h-auto rounded-md"
                    preload="metadata"
                    controls={expandedVideoId === message.id}
                    muted={expandedVideoId !== message.id}
                    crossOrigin="anonymous"
                    aria-label={t('message.a11y.videoPlayer')}
                    style={{ 
                      maxHeight: expandedVideoId === message.id ? '300px' : '200px' 
                    }}
                    onError={(e) => onVideoError(message.id, e)}
                    onLoadedMetadata={() => onResetVideoError(message.id)}
                  />
                  
                  {expandedVideoId !== message.id ? (
                    // Overlay de play quando não expandido
                    <div 
                      className="absolute inset-0 flex items-center justify-center cursor-pointer"
                      onClick={(e) => onToggleVideoExpansion(message.id, e)}
                      title={t('message.a11y.playVideoOverlay')}
                      aria-label={t('message.a11y.playVideoOverlay')}
                    >
                      <div className="bg-black bg-opacity-50 rounded-full p-3 hover:bg-opacity-70 transition-opacity">
                        <svg className="w-8 h-8 text-white" fill="currentColor" viewBox="0 0 20 20">
                          <path d="M6.3 2.841A1.5 1.5 0 004 4.11V15.89a1.5 1.5 0 002.3 1.269l9.344-5.89a1.5 1.5 0 000-2.538L6.3 2.84z"/>
                        </svg>
                      </div>
                    </div>
                  ) : (
                    // Botão para contrair quando expandido
                    <button
                      type="button"
                      onClick={(e) => onToggleVideoExpansion(message.id, e)}
                      aria-label={t('message.a11y.closeExpandedVideo')}
                      title={t('message.a11y.closeExpandedVideo')}
                      className="absolute top-2 right-2 bg-black bg-opacity-50 text-white p-1 rounded-full hover:bg-opacity-70 z-10"
                    >
                      <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                        <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd"/>
                      </svg>
                    </button>
                  )}
                </>
              ) : (
                // Placeholder para vídeos com erro
                <div className="w-full h-48 bg-gray-100 rounded-md flex flex-col items-center justify-center border-2 border-dashed border-gray-300">
                  <svg className="w-12 h-12 text-gray-400 mb-3" fill="currentColor" viewBox="0 0 20 20">
                    <path d="M2 6a2 2 0 012-2h6l2 2h6a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6z"/>
                    <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 11V6m0 8l.01-8M8 8l4-4 4 4"/>
                  </svg>
                  <p className="text-sm text-gray-500 mb-2">{t('message.states.videoUnavailable')}</p>
                  <button
                    type="button"
                    onClick={() => onResetVideoError(message.id)}
                    aria-label={t('message.actions.retry')}
                    title={t('message.actions.retry')}
                    className="text-xs text-blue-600 hover:text-blue-800 underline"
                  >
                    {t('message.actions.retry')}
                  </button>
                </div>
              )}
            </div>
          )}

          {message.media_url && !isAudioMessage && actualMessageType !== 'image' && actualMessageType !== 'video' && (
            <div className="mb-1 flex items-center gap-1.5">
              <svg className="w-4 h-4 text-blue-500 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              <a
                href={message.media_url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-blue-600 underline truncate max-w-[220px]"
                title={t('message.actions.openFile')}
              >
                {(() => {
                  const seg = message.media_url.split('/').pop() ?? ''
                  // Remove timestamp prefix gerado no upload (ex.: "1778098002338_arquivo.pdf" → "arquivo.pdf")
                  const name = seg.replace(/^\d{10,}_/, '').replace(/_/g, ' ')
                  return name || t('message.actions.openFile')
                })()}
              </a>
            </div>
          )}

          {message.content && !isAudioMessage && (
            <div className="mt-1">
              <p className="text-sm whitespace-pre-wrap">
                {message.content.length > READ_MORE_THRESHOLD && !expanded
                  ? renderMessageWithLinks(message.content.substring(0, READ_MORE_THRESHOLD))
                  : renderMessageWithLinks(message.content)}
                {message.content.length > READ_MORE_THRESHOLD && !expanded && (
                  <span className="text-gray-400">...</span>
                )}
              </p>
              {message.content.length > READ_MORE_THRESHOLD && (
                <button
                  onClick={() => setExpanded(prev => !prev)}
                  className="mt-1 text-xs font-medium text-blue-500 hover:text-blue-700 underline"
                >
                  {expanded ? 'Ler menos' : 'Ler mais'}
                </button>
              )}
            </div>
          )}
          
          {/* Timestamp para todas as mensagens, layout diferente por tipo */}
          <div className={`flex items-center mt-1 space-x-1 ${
            isOwn ? 'justify-end' : 'justify-start'
          }`}>
            <span className="text-[11px] opacity-75">
              {formatDateTime(message.timestamp)}
            </span>
            {/* Status apenas para mensagens enviadas */}
            {isOwn && getStatusIcon(
              // Tratamento visual: se houver media_url ou uazapi_message_id
              // e o status estiver como failed, exibir como 'sent' em vez de X
              (message.media_url || message.uazapi_message_id) && message.status === 'failed'
                ? 'sent'
                : message.status
            )}
          </div>
          </div>
        )}

        {/* Pills de reação — exibidas abaixo do bubble */}
        {message.reactions && message.reactions.length > 0 && (
          <div className={`flex flex-wrap gap-1 mt-1 ${isOwn ? 'justify-end' : 'justify-start'}`}>
            {message.reactions.map(r => (
              <button
                key={r.emoji}
                type="button"
                disabled={isOwn || isReacting}
                onClick={() => onReact && !isOwn && onReact(message.id, r.reacted_by_me ? null : r.emoji)}
                className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border transition-colors ${
                  r.reacted_by_me
                    ? 'bg-blue-100 border-blue-400 text-blue-800'
                    : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'
                } ${(isOwn || isReacting) ? 'cursor-default opacity-75' : 'cursor-pointer'}`}
                title={r.reacted_by_me ? 'Remover reação' : `Reagir com ${r.emoji}`}
                aria-label={`${r.emoji} ${r.count}`}
              >
                <span>{r.emoji}</span>
                {r.count > 1 && <span>{r.count}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// =====================================================
// COMPONENTE INPUT DE MENSAGEM
// =====================================================

interface MessageInputProps {
  onSendMessage: (message: SendMessageForm) => void
  onPreviewFile: (file: File) => void
  disabled?: boolean
  placeholder?: string
  companyId: string
  conversationId: string
  userId: string
  /** Texto a ser inserido no textarea via sugestão de IA. */
  prefillValue?: string
  /** Chamado após o prefillValue ser aplicado, para que o pai resete o estado. */
  onPrefillConsumed?: () => void
  /** Abre/fecha o painel de sugestões de resposta com IA. */
  onToggleSuggestion: () => void
  /** Indica se o painel de sugestões está visível — controla o visual ativo do botão. */
  isSuggestionActive: boolean
  /** Nome do lead (contact_name da conversa) — para resolução de {{nome_lead}} / {{lead.nome}}. */
  leadName?: string
  /** Telefone do lead (contact_phone da conversa) — para resolução de {{lead.telefone}}. */
  leadPhone?: string
  /** Empresa do lead (company_name da conversa) — para resolução de {{lead.empresa}}. */
  leadCompany?: string
  /** Nome do atendente logado — para resolução de {{nome_atendente}} / {{atendente.nome}}. */
  attendantName?: string
  /** Dados Nuvemshop do lead — para resolução de {{nuvemshop.*}} em templates. */
  nuvemshopLeadData?: {
    checkout_url: string | null
    cart_total:   string | null
    checkout_id:  string | null
  }
}

const MessageInput: React.FC<MessageInputProps> = ({
  onSendMessage,
  onPreviewFile,
  disabled,
  placeholder,
  companyId,
  conversationId,
  userId,
  prefillValue,
  onPrefillConsumed,
  onToggleSuggestion,
  isSuggestionActive,
  leadName = '',
  leadPhone = '',
  leadCompany = '',
  attendantName = '',
  nuvemshopLeadData,
}) => {
  const { t } = useTranslation('chat')
  const resolvedPlaceholder = useMemo(
    () => placeholder ?? t('input.placeholder'),
    [placeholder, t]
  )
  const [message, setMessage] = useState('')
  const [showTemplatePicker, setShowTemplatePicker] = useState(false)
  const [templateQuery,      setTemplateQuery]      = useState('')

  // Mídia pendente: selecionada via template, aguardando envio manual do usuário.
  // Armazena apenas path (S3 key) e type — URL gerada apenas no momento do envio (handleSubmit).
  const [pendingMedia, setPendingMedia] = useState<{
    path: string
    type: 'image' | 'video' | 'document' | 'audio'
  } | null>(null)
  const [sendingWithMedia, setSendingWithMedia] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const {
    isRecording,
    recordingSeconds,
    previewDurationSeconds,
    audioBlobPreview,
    audioPreviewUrl,
    audioMimeType,
    startRecording,
    stopRecording,
    cancelRecording,
    clearPreview,
  } = useAudioRecorder()
  const [isSendingAudioPreview, setIsSendingAudioPreview] = useState(false)
  const audioUpload = useChatManualUpload(
    { companyId, conversationId, userId },
    () => {
      setIsSendingAudioPreview(false)
      clearPreview()
    }
  )
  const audioScopeKey = `${companyId}\0${conversationId}\0${userId}`
  const audioScopeRef = useRef(audioScopeKey)
  if (audioScopeRef.current !== audioScopeKey) {
    audioScopeRef.current = audioScopeKey
    setIsSendingAudioPreview(false)
    clearPreview()
  }
  const [isEmojiOpen, setIsEmojiOpen] = useState(false)
  const emojiPickerRef = useRef<HTMLDivElement | null>(null)
  const [isSecondaryMenuOpen, setIsSecondaryMenuOpen] = useState(false)

  // Preenche o textarea com sugestão selecionada e ajusta altura — sem enviar automaticamente
  useEffect(() => {
    if (!prefillValue) return
    setMessage(prefillValue)
    onPrefillConsumed?.()
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el) {
        // el.value precisa ser setado diretamente antes de medir scrollHeight:
        // o rAF dispara antes do React reconciliar o DOM, então el.value ainda
        // estaria vazio e applyResize mediria scrollHeight = 40px incorretamente.
        el.value = prefillValue
        applyResize(el)
        el.focus()
      }
    })
  }, [prefillValue]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!message.trim() && !pendingMedia) return
    if (disabled || sendingWithMedia) return

    if (pendingMedia) {
      const send = onSendMessage
      const scopeAtStart = audioScopeKey
      setSendingWithMedia(true)
      try {
        const url = await generateTemplateMediaUrl(companyId, pendingMedia.path)
        if (audioScopeRef.current !== scopeAtStart) return
        if (!url) {
          toast.error('Não foi possível preparar a mídia para envio. Tente novamente.')
          return
        }
        send({
          content:      message.trim() || '',
          message_type: pendingMedia.type as any,
          media_url:    url,
        })
      } catch {
        toast.error('Erro ao processar mídia do template. Tente novamente.')
        return
      } finally {
        setSendingWithMedia(false)
      }
    } else {
      onSendMessage({
        content:      message.trim(),
        message_type: 'text',
      })
    }

    setMessage('')
    setPendingMedia(null)
    setIsEmojiOpen(false)
    setIsSecondaryMenuOpen(false)

    if (textareaRef.current) {
      textareaRef.current.style.height = '40px'
      textareaRef.current.style.overflowY = 'hidden'
    }
  }

  const handleAttachClick = () => {
    if (disabled) return
    fileInputRef.current?.click()
  }

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    try {
      // Usar modal de preview ao invés de enviar diretamente
      onPreviewFile(file)
    } catch (error) {
      console.error('Erro ao processar arquivo:', error)
    } finally {
      // Limpar input para permitir selecionar o mesmo arquivo novamente
      e.target.value = ''
    }
  }

  const handleSelectEmoji = (emoji: string) => {
    if (disabled) return

    const el = textareaRef.current
    const value = message

    if (!el) {
      setMessage(value + emoji)
      return
    }

    const start = el.selectionStart ?? value.length
    const end = el.selectionEnd ?? value.length

    const newValue = value.slice(0, start) + emoji + value.slice(end)
    setMessage(newValue)

    // Reposicionar o cursor após o emoji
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

  const handleToggleRecord = async () => {
    if (disabled) return
    if (!isRecording) {
      await startRecording()
    } else {
      // Para e gera prévia — não envia diretamente
      stopRecording()
    }
  }

  // Enviar áudio após confirmação na prévia
  const handleSendAudioPreview = async () => {
    if (!audioBlobPreview || isSendingAudioPreview) return

    const file = buildAudioPreviewFile(audioBlobPreview, audioMimeType)
    const send = onSendMessage
    const scopeAtStart = audioScopeKey
    setIsSendingAudioPreview(true)
    const outcome = await audioUpload.run(file)
    if (audioScopeRef.current !== scopeAtStart) return
    applyChatManualSend(outcome, {
      owns: audioUpload.ownsLoading,
      send: (mediaUrl) => {
        send(buildAudioMessage(mediaUrl))
        clearPreview()
      },
      fail: () => {
        console.error('[chat] Erro ao enviar áudio')
        toast.error('Erro ao enviar áudio. Tente novamente.')
      },
      release: () => setIsSendingAudioPreview(false),
    })
  }

  // Função para auto-resize do textarea
  const applyResize = (el: HTMLTextAreaElement) => {
    const minH = 40
    const maxH = 120
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, minH), maxH)}px`
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden'
  }

  const handleAutoResize = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value
    setMessage(val)
    applyResize(e.target)

    // Lógica do picker de templates:
    // Abre quando o campo começa com "/" e atualiza a query de busca.
    if (val.startsWith('/')) {
      setShowTemplatePicker(true)
      setTemplateQuery(val.slice(1)) // texto após o "/"
    } else {
      setShowTemplatePicker(false)
      setTemplateQuery('')
    }
  }

  // Fechar picker ao limpar o campo
  useEffect(() => {
    if (message === '') {
      setShowTemplatePicker(false)
      setTemplateQuery('')
    }
  }, [message])

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSubmit(e)
    }
  }

  // Fechar painel de emoji se clicar fora
  useEffect(() => {
    if (!isEmojiOpen) return

    const handleClickOutside = (event: MouseEvent) => {
      const pickerEl = emojiPickerRef.current
      if (!pickerEl) return
      if (!pickerEl.contains(event.target as Node)) {
        setIsEmojiOpen(false)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [isEmojiOpen])

  return (
    <form
      onSubmit={handleSubmit}
      className="flex items-end gap-1 relative"
    >
      {/* ── Mobile: botão "+" abre menu de ações secundárias ─────────────── */}
      {!isRecording && !audioBlobPreview && (
        <div className="sm:hidden relative flex-shrink-0">
          <button
            type="button"
            onClick={() => setIsSecondaryMenuOpen(prev => !prev)}
            disabled={disabled}
            aria-label="Mais ações"
            title="Mais ações"
            className="relative p-2 min-h-[40px] min-w-[40px] flex items-center justify-center text-gray-500 hover:text-gray-700 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            {/* Dot indicator quando IA ativa */}
            {isSuggestionActive && (
              <span className="absolute top-0.5 right-0.5 w-2 h-2 rounded-full bg-purple-500" aria-hidden />
            )}
          </button>

          {/* Menu de ações secundárias (mobile) */}
          {isSecondaryMenuOpen && (
            <div className="absolute bottom-full left-0 mb-2 bg-white border border-gray-200 rounded-xl shadow-lg z-50 flex items-center gap-0.5 p-1.5">
              {/* Emoji */}
              <button
                type="button"
                onClick={() => {
                  if (disabled) return
                  setIsSecondaryMenuOpen(false)
                  setIsEmojiOpen(prev => !prev)
                }}
                className="p-2 min-h-[36px] min-w-[36px] flex items-center justify-center text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100"
                aria-label={t('input.actions.emoji')}
                title={t('input.actions.emoji')}
              >
                <span role="img" aria-hidden className="text-xl">😊</span>
              </button>

              {/* Microfone */}
              <button
                type="button"
                onClick={() => {
                  setIsSecondaryMenuOpen(false)
                  handleToggleRecord()
                }}
                disabled={disabled}
                aria-label={t('input.actions.record')}
                title={t('input.actions.record')}
                className="p-2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 disabled:opacity-50"
              >
                <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                  <path d="M10 2a2 2 0 00-2 2v5a2 2 0 104 0V4a2 2 0 00-2-2z" />
                  <path d="M5 9a5 5 0 0010 0h-1.5a3.5 3.5 0 01-7 0H5z" />
                  <path d="M8.5 14h3v2h-3z" />
                </svg>
              </button>

              {/* Anexo */}
              <button
                type="button"
                onClick={() => {
                  setIsSecondaryMenuOpen(false)
                  handleAttachClick()
                }}
                className="p-2 min-h-[36px] min-w-[36px] flex items-center justify-center text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100"
                aria-label={t('input.actions.attach')}
                title={t('input.actions.attach')}
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                </svg>
              </button>

              {/* IA */}
              <button
                type="button"
                onClick={() => {
                  setIsSecondaryMenuOpen(false)
                  onToggleSuggestion?.()
                }}
                disabled={disabled}
                aria-label="Sugerir resposta com IA"
                title="Sugerir resposta"
                className={`p-2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg transition-colors disabled:opacity-50 ${
                  isSuggestionActive
                    ? 'text-purple-800 bg-purple-50'
                    : 'text-purple-600 hover:text-purple-800 hover:bg-gray-100'
                }`}
              >
                <Sparkles className="w-5 h-5" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* ── Prévia de áudio — exibida após parar gravação, antes do envio ── */}
      {audioBlobPreview && audioPreviewUrl && (
        <AudioPreviewBar
          audioUrl={audioPreviewUrl}
          durationSeconds={previewDurationSeconds}
          isSending={isSendingAudioPreview}
          onCancel={clearPreview}
          onSend={handleSendAudioPreview}
        />
      )}

      {/* ── Mobile: overlay de gravação com Cancelar e Enviar (sm:hidden) ── */}
      {isRecording && (
        <div className="sm:hidden flex items-center gap-2 w-full">
          {/* Cancelar */}
          <button
            type="button"
            onClick={cancelRecording}
            aria-label={t('input.a11y.cancelRecording')}
            title={t('input.a11y.cancelRecording')}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center flex-shrink-0 rounded-full border-2 border-red-300 text-red-500 hover:bg-red-50 hover:border-red-400 transition-colors"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 6l12 12M6 18L18 6" />
            </svg>
          </button>

          {/* Info central: indicador + texto + timer + waveform */}
          <div className="flex-1 flex items-center gap-2 px-3 py-2 bg-gray-100 rounded-xl overflow-hidden min-h-[40px]">
            <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse flex-shrink-0" aria-hidden />
            <span className="text-xs font-medium text-gray-700 flex-shrink-0">
              {t('input.states.recording')}
            </span>
            <span className="text-xs font-medium text-gray-700 tabular-nums flex-shrink-0 min-w-[2.5rem]">
              {`${Math.floor(recordingSeconds / 60)}:${(recordingSeconds % 60).toString().padStart(2, '0')}`}
            </span>
            <div className="flex-1 flex items-end gap-0.5 h-5 overflow-hidden">
              {[2,4,1,5,3,6,2,4,5,3,4,2,5,1,3].map((h, i) => (
                <span
                  key={i}
                  className="w-0.5 bg-gray-400 rounded-sm animate-pulse flex-shrink-0"
                  style={{ height: `${4 + h * 2}px` }}
                />
              ))}
            </div>
          </div>

          {/* Parar gravação — abre prévia antes de enviar */}
          <button
            type="button"
            onClick={stopRecording}
            aria-label="Parar gravação"
            title="Parar e visualizar áudio"
            className="min-h-[40px] px-4 flex items-center justify-center gap-1.5 flex-shrink-0 bg-green-500 hover:bg-green-600 text-white rounded-xl font-medium text-sm transition-colors"
          >
            <svg className="w-4 h-4 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
            </svg>
            <span>Enviar</span>
          </button>
        </div>
      )}

      {/* ── Campo de texto + elementos contextuais ───────────────────────── */}
      <div className={`flex-1 flex flex-col ${!!audioBlobPreview ? 'hidden' : isRecording ? 'hidden sm:block' : ''}`}>
        {isRecording && (
          <div className="mb-2 px-3 py-2 rounded-lg bg-gray-100 hidden sm:flex items-center space-x-3">
            {/* Desktop: banner com botão X e waveform */}
            <button
              type="button"
              onClick={cancelRecording}
              aria-label={t('input.a11y.cancelRecording')}
              title={t('input.a11y.cancelRecording')}
              className="p-1.5 rounded-full border border-gray-400 text-gray-600 hover:bg-red-50 hover:text-red-600 hover:border-red-400 flex-shrink-0"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 6l12 12M6 18L18 6" />
              </svg>
            </button>

            <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse flex-shrink-0" aria-hidden />
            <span className="text-xs font-medium text-gray-700">{t('input.states.recording')}</span>
            <span className="text-xs font-medium text-gray-700 min-w-[2.5rem] tabular-nums">
              {`${Math.floor(recordingSeconds / 60)}:${(recordingSeconds % 60)
                .toString()
                .padStart(2, '0')}`}
            </span>
            <div className="flex-1 flex items-end space-x-0.5 h-6">
              {[2,4,1,5,3,6,2,4,5,3,4,2,5,1,3].map((h, i) => (
                <span
                  key={i}
                  className="w-0.5 bg-gray-500 rounded-sm animate-pulse"
                  style={{ height: `${4 + h * 3}px` }}
                />
              ))}
            </div>

            {/* Botão verde: parar gravação e abrir prévia */}
            <button
              type="button"
              onClick={stopRecording}
              aria-label="Parar e ouvir áudio"
              title="Parar e ouvir áudio"
              className="flex items-center gap-1.5 px-3 py-1.5 bg-green-500 hover:bg-green-600 text-white rounded-lg font-medium text-xs transition-colors flex-shrink-0"
            >
              <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
              </svg>
              <span>Parar</span>
            </button>
          </div>
        )}

        {showTemplatePicker && !disabled && (
          <div className="mb-1">
            <MessageTemplatePicker
              conversationId={conversationId}
              query={templateQuery}
              onSelect={(payload: TemplateSelectPayload) => {
                const resolved = resolveTemplateVariables(payload.content, {
                  nome_lead:      leadName,
                  nome_atendente: attendantName,
                  lead_telefone:  leadPhone,
                  lead_empresa:   leadCompany,
                  nuvemshop_checkout_url: nuvemshopLeadData?.checkout_url ?? null,
                  nuvemshop_cart_total:   nuvemshopLeadData?.cart_total   ?? null,
                  nuvemshop_checkout_id:  nuvemshopLeadData?.checkout_id  ?? null,
                })
                setMessage(resolved)

                if (payload.media_path && payload.media_type) {
                  setPendingMedia({
                    path: payload.media_path,
                    type: payload.media_type as 'image' | 'video' | 'document' | 'audio',
                  })
                } else {
                  setPendingMedia(null)
                }

                setShowTemplatePicker(false)
                setTemplateQuery('')
                requestAnimationFrame(() => {
                  const el = textareaRef.current
                  if (el) {
                    el.value = resolved
                    applyResize(el)
                    el.focus()
                  }
                })
              }}
              onClose={() => {
                setShowTemplatePicker(false)
                setTemplateQuery('')
              }}
            />
          </div>
        )}

        {/* Chip de mídia pendente (selecionada via template) */}
        {pendingMedia && (
          <div className="flex items-center gap-2 px-3 py-1.5 mb-1 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-700">
            <span className="capitalize font-medium">{pendingMedia.type}</span>
            <span className="text-blue-400">•</span>
            <span className="truncate flex-1 text-blue-500 text-[11px]">{pendingMedia.path.split('/').pop()}</span>
            <button
              type="button"
              onClick={() => setPendingMedia(null)}
              className="text-blue-400 hover:text-blue-600 flex-shrink-0"
              title="Remover mídia"
            >
              ×
            </button>
          </div>
        )}

        <textarea
          value={message}
          onChange={handleAutoResize}
          onKeyPress={handleKeyPress}
          onFocus={() => setIsSecondaryMenuOpen(false)}
          placeholder={resolvedPlaceholder}
          disabled={disabled}
          rows={1}
          ref={textareaRef}
          className={`w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 resize-none disabled:opacity-50 ${isRecording ? 'hidden sm:block' : ''}`}
          style={{ minHeight: '40px', maxHeight: '120px', height: '40px', overflowY: 'hidden' }}
        />

        {isEmojiOpen && !disabled && (
          <div
            ref={emojiPickerRef}
            className="absolute bottom-14 left-0 z-40"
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

      {/* ── Desktop: botões secundários visíveis normalmente (≥ 640px) ───── */}
      <div className={`hidden ${audioBlobPreview ? '' : 'sm:flex'} items-end`}>
        <button
          type="button"
          onClick={() => !disabled && setIsEmojiOpen((prev) => !prev)}
          className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100"
          disabled={disabled}
          aria-label={t('input.actions.emoji')}
          title={t('input.actions.emoji')}
        >
          <span role="img" aria-hidden className="text-xl">😊</span>
        </button>

        <button
          type="button"
          onClick={handleToggleRecord}
          disabled={disabled}
          aria-label={isRecording ? t('input.states.releaseToSend') : t('input.actions.record')}
          title={isRecording ? t('input.states.releaseToSend') : t('input.actions.record')}
          className={`p-2 rounded-lg ${
            isRecording
              ? 'text-red-600 bg-red-50'
              : 'text-gray-400 hover:text-gray-600 hover:bg-gray-100'
          }`}
        >
          <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
            <path d="M10 2a2 2 0 00-2 2v5a2 2 0 104 0V4a2 2 0 00-2-2z" />
            <path d="M5 9a5 5 0 0010 0h-1.5a3.5 3.5 0 01-7 0H5z" />
            <path d="M8.5 14h3v2h-3z" />
          </svg>
        </button>

        <button
          type="button"
          onClick={handleAttachClick}
          className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100"
          aria-label={t('input.actions.attach')}
          title={t('input.actions.attach')}
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
          </svg>
        </button>

        <button
          type="button"
          onClick={onToggleSuggestion}
          disabled={disabled}
          aria-label="Sugerir resposta com IA"
          title="Sugerir resposta"
          className={`p-2 rounded-lg transition-colors ${
            isSuggestionActive
              ? 'text-purple-800 bg-purple-50'
              : 'text-purple-600 hover:text-purple-800 hover:bg-gray-100'
          }`}
        >
          <Sparkles className="w-5 h-5" />
        </button>
      </div>

      {/* input file — sempre oculto, acessado via ref */}
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={handleFileChange}
      />

      {/* ── Botão enviar texto — oculto no mobile durante gravação ou prévia ── */}
      <button
        type="submit"
        disabled={(!message.trim() && !pendingMedia) || disabled || sendingWithMedia}
        aria-label={t('input.actions.send')}
        title={t('input.actions.send')}
        className={`px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed flex-shrink-0 ${(isRecording || audioBlobPreview) ? 'hidden' : 'flex items-center'}`}
      >
        <svg className="w-5 h-5" aria-hidden fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
        </svg>
      </button>
    </form>
  )
}

export default ChatArea
