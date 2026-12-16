import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { chatApi } from '../../../services/chat/chatApi'
import { metaWhatsAppApi } from '../../../services/metaWhatsAppApi'
import { META_MEDIA_RENEW_MS } from '../../../services/chat/metaMediaRefresh'
import { supabase } from '../../../lib/supabase'
import { ChatArea, DateIndicator, MessageBubble, actualChatMessageType, safeVideoUrl } from '../ChatArea/ChatArea'
import { MetaChatArea } from '../MetaChatArea/MetaChatArea'
import { dragHasPayload, type ChatDropBridge } from '../chatDropBridge'
import type { ChatConversation, ChatMessage } from '../../../types/whatsapp-chat'
import { chatStatusForMeta, metaDeliveryState, preferMetaDelivery } from '../metaDeliveryStatus'
import type { MetaChatConversation, MetaChatMessage } from '../../../types/meta-whatsapp'
import {
  canQuoteOnDestination,
  compareHistoryDesc,
  messageInstanceLabel,
  takeHistoryPage,
  type UnifiedGroup,
  type UnifiedHistoryMessage,
} from '../../../services/chat/unifiedInbox'
import {
  claimMetaRealtime,
  coveredOptimisticIds,
  listMetaOptimistic,
  metaOptimisticPreview,
  preferChatStatus,
  reconcileMetaHistory,
  releaseMetaPreview,
  subscribeMetaOptimistic,
  type MetaHistoryClaim,
  type MetaOptimisticItem,
} from '../../../services/chat/metaOptimisticSend'

const PAGE_SIZE = 30

export function UnifiedHistory({
  companyId,
  userId,
  group,
  instanceLabels = {},
  sendTarget = null,
  onQuote,
  reloadToken = 0,
}: {
  companyId: string
  userId: string
  group: UnifiedGroup
  instanceLabels?: Record<string, string>
  sendTarget?: SendDestination | null
  onQuote?: (message: ChatMessage, provider: 'uazapi' | 'meta') => void
  reloadToken?: number
}) {
  const [loaded, setLoaded] = useState<UnifiedHistoryMessage[]>([])
  const [pending, setPending] = useState<MetaOptimisticItem[]>([])
  const [shown, setShown] = useState(PAGE_SIZE)
  const [exhausted, setExhausted] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { t } = useTranslation('chat')
  const listRef = useRef<HTMLDivElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const atBottomRef = useRef(true)
  const preserveScrollRef = useRef(false)
  const [expandedVideoId, setExpandedVideoId] = useState<string | null>(null)
  const [videoErrors, setVideoErrors] = useState<Set<string>>(new Set())
  const [visibleDate, setVisibleDate] = useState('')
  const [showDate, setShowDate] = useState(false)
  const [reactingMessageId, setReactingMessageId] = useState<string | null>(null)
  const groupRef = useRef(group)
  groupRef.current = group
  const renewersRef = useRef<Array<() => void>>([])
  const trackRenew = useCallback((cancel: () => void) => {
    renewersRef.current.push(cancel)
  }, [])
  useEffect(() => () => {
    for (const cancel of renewersRef.current) cancel()
    renewersRef.current = []
  }, [group.key])

  const loadInitial = useCallback(async () => {
    const current = groupRef.current
    const generation = current.key
    setLoading(true)
    setError(null)
    setLoaded([])
    setExhausted({})
    setShown(PAGE_SIZE)
    if (current.conversations.length === 0) {
      setLoading(false)
      return
    }
    let pending = current.conversations.length
    await Promise.all(current.conversations.map(async (conversation) => {
      try {
        const page = await fetchPage(companyId, userId, conversation, null)
        if (groupRef.current.key !== generation) return
        setLoaded((existing) => mergeHistory(existing, page))
        setExhausted((existing) => ({
          ...existing,
          [sourceKey(conversation)]: page.length < PAGE_SIZE,
        }))
        scheduleMedia(companyId, page, () => groupRef.current.key === generation, setLoaded, trackRenew)
      } catch {
        if (groupRef.current.key === generation) setError('Não foi possível carregar o histórico')
      } finally {
        pending -= 1
        if (pending === 0 && groupRef.current.key === generation) setLoading(false)
      }
    }))
  }, [companyId, userId, trackRenew])

  useEffect(() => {
    void loadInitial()
  }, [loadInitial, group.key])

  useEffect(() => {
    if (!reloadToken) return
    const current = groupRef.current
    const generation = current.key
    void Promise.all(current.conversations.map(async (conversation) => {
      try {
        const page = await fetchPage(companyId, userId, conversation, null)
        if (groupRef.current.key !== generation) return
        setLoaded((existing) => mergeHistory(existing, page))
        scheduleMedia(companyId, page, () => groupRef.current.key === generation, setLoaded, trackRenew)
      } catch {
        if (groupRef.current.key === generation) setError('Não foi possível carregar o histórico')
      }
    }))
  }, [companyId, reloadToken, trackRenew, userId])

  useEffect(() => {
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    let connected = false
    const refreshConversation = (conversation: UnifiedGroup['conversations'][number]) => {
      void fetchPage(companyId, userId, conversation, null)
        .then((page) => {
          if (groupRef.current.key !== group.key) return
          setLoaded((current) => mergeHistory(current, page))
          scheduleMedia(companyId, page, () => groupRef.current.key === group.key, setLoaded, trackRenew)
        })
        .catch(() => undefined)
    }
    const schedule = (conversation: UnifiedGroup['conversations'][number]) => {
      const key = sourceKey(conversation)
      const existing = timers.get(key)
      if (existing) clearTimeout(existing)
      timers.set(key, setTimeout(() => refreshConversation(conversation), 400))
    }
    const channel = supabase.channel(`unified-history-${companyId}-${group.key}`)
    for (const conversation of group.conversations) {
      const table = conversation.provider === 'meta' ? 'meta_messages' : 'chat_messages'
      channel.on('postgres_changes', {
        event: '*',
        schema: 'public',
        table,
        filter: `conversation_id=eq.${conversation.id}`,
      }, (payload: unknown) => {
        const row = payload && typeof payload === 'object' ? (payload as { new?: Record<string, unknown> }).new : null
        if (row && typeof row.company_id === 'string' && row.company_id !== companyId) return
        if (row && typeof row.conversation_id === 'string' && row.conversation_id !== conversation.id) return
        if (row && conversation.provider === 'meta') claimMetaRealtime(realtimeClaim(row, companyId, conversation.id))
        schedule(conversation)
      })
      if (conversation.provider === 'meta') {
        channel.on('postgres_changes', {
          event: '*',
          schema: 'public',
          table: 'meta_message_reactions',
          filter: `conversation_id=eq.${conversation.id}`,
        }, (payload: unknown) => {
          const row = payload && typeof payload === 'object' ? (payload as { new?: Record<string, unknown> }).new : null
          if (row && typeof row.company_id === 'string' && row.company_id !== companyId) return
          if (row && typeof row.conversation_id === 'string' && row.conversation_id !== conversation.id) return
          schedule(conversation)
        })
      }
    }
    channel.subscribe((status: string) => {
      if (status === 'SUBSCRIBED') {
        if (connected) {
          for (const conversation of groupRef.current.conversations) refreshConversation(conversation)
        }
        connected = true
        return
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') connected = true
    })
    return () => {
      for (const timer of timers.values()) clearTimeout(timer)
      void supabase.removeChannel(channel)
    }
  }, [companyId, group.key, group.conversations, userId, trackRenew])

  const loadOlder = async () => {
    const container = listRef.current
    const scrollHeight = container?.scrollHeight ?? 0
    const scrollTop = container?.scrollTop ?? 0
    preserveScrollRef.current = true
    if (loaded.length > shown) {
      setShown((count) => count + PAGE_SIZE)
      requestAnimationFrame(() => {
        if (!container) return
        container.scrollTop = scrollTop + container.scrollHeight - scrollHeight
      })
      return
    }
    setLoading(true)
    try {
      const batches = await Promise.all(group.conversations.map(async (conversation) => {
        const key = sourceKey(conversation)
        if (exhausted[key]) return []
        const oldest = oldestMessage(loaded, conversation.id, conversation.provider)
        return fetchPage(companyId, userId, conversation, oldest)
      }))
      const extra = batches.flat()
      const nextExhausted = { ...exhausted }
      group.conversations.forEach((conversation, index) => {
        if (batches[index].length < PAGE_SIZE) nextExhausted[sourceKey(conversation)] = true
      })
      setExhausted(nextExhausted)
      setLoaded((current) => [...current, ...extra])
      setShown((count) => count + PAGE_SIZE)
      scheduleMedia(companyId, extra, () => groupRef.current.key === group.key, setLoaded, trackRenew)
    } catch {
      setError('Não foi possível carregar o histórico')
    } finally {
      setLoading(false)
      requestAnimationFrame(() => {
        if (!container) return
        container.scrollTop = scrollTop + container.scrollHeight - scrollHeight
      })
    }
  }

  const conversationIds = group.conversations.filter((conversation) => conversation.provider === 'meta').map((conversation) => conversation.id)
  useEffect(() => {
    const refresh = () => setPending(listMetaOptimistic(companyId, conversationIds))
    refresh()
    return subscribeMetaOptimistic(refresh)
  }, [companyId, group.key, conversationIds.join('|')])
  useEffect(() => {
    for (const conversationId of conversationIds) {
      const rows = loaded
        .filter((message) => message.provider === 'meta' && message.conversationId === conversationId)
        .map(historyClaim)
      reconcileMetaHistory(companyId, conversationId, rows)
      for (const row of rows) {
        if (row.hasMedia) releaseMetaPreview(row.id)
      }
    }
  }, [companyId, conversationIds.join('|'), loaded])

  const covered = new Set(conversationIds.flatMap((conversationId) => [...coveredOptimisticIds(
    companyId,
    conversationId,
    loaded.filter((message) => message.provider === 'meta' && message.conversationId === conversationId).map(historyClaim),
  )]))
  const pendingRows = pending
    .filter((item) => !covered.has(item.localId))
    .map((item) => optimisticHistoryMessage(item))
  const visible = takeHistoryPage([...loaded, ...pendingRows], shown).page.slice().reverse()
  const hasMore = loaded.length > shown || Object.values(exhausted).some((done) => !done)

  const reactTo = async (message: UnifiedHistoryMessage, messageId: string, emoji: string | null) => {
    if ((message.provider !== 'uazapi' && message.provider !== 'meta') || reactingMessageId === messageId) return
    setReactingMessageId(messageId)
    let previous: UnifiedHistoryMessage[] | null = null
    setLoaded((current) => {
      previous = current
      return current.map((item) => item.id === messageId && item.chat
        ? { ...item, chat: { ...item.chat, my_reaction: emoji || undefined } }
        : item)
    })
    try {
      if (message.provider === 'meta') {
        await metaWhatsAppApi.reactToMessage(companyId, message.instanceId, message.conversationId, messageId, emoji)
      } else {
        await chatApi.reactToMessage(messageId, message.conversationId, companyId, emoji)
      }
    } catch {
      if (previous) setLoaded(previous)
    } finally {
      setReactingMessageId(null)
    }
  }

  useEffect(() => {
    if (preserveScrollRef.current) {
      preserveScrollRef.current = false
      return
    }
    if (atBottomRef.current) endRef.current?.scrollIntoView?.()
  }, [visible.length])

  const onScroll = () => {
    const container = listRef.current
    if (!container) return
    atBottomRef.current = container.scrollTop + container.clientHeight >= container.scrollHeight - 50
    if (atBottomRef.current) {
      setShowDate(false)
      return
    }
    const containerTop = container.getBoundingClientRect().top
    const nodes = container.querySelectorAll<HTMLElement>('[data-message-date]')
    for (const node of nodes) {
      const top = node.getBoundingClientRect().top
      if (top >= containerTop && top <= containerTop + 100) {
        const raw = node.dataset.messageDate
        if (!raw) return
        const date = new Date(raw)
        if (Number.isNaN(date.getTime()) || date.toDateString() === new Date().toDateString()) {
          setShowDate(false)
          return
        }
        const yesterday = new Date()
        yesterday.setDate(yesterday.getDate() - 1)
        setVisibleDate(date.toDateString() === yesterday.toDateString() ? t('dates.yesterday') : date.toLocaleDateString('pt-BR'))
        setShowDate(true)
        return
      }
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="unified-history">
      <div
        ref={listRef}
        className="relative min-h-0 flex-1 space-y-4 overflow-y-auto bg-[#f5f2eb] p-4"
        onScroll={onScroll}
      >
        <DateIndicator date={visibleDate} visible={showDate} />
        {hasMore && (
          <div className="mb-4 border-b border-gray-200 pb-3 text-center">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadOlder()}
              className="inline-flex items-center rounded-lg px-4 py-2 text-sm text-blue-600 hover:bg-blue-50 hover:text-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loading ? t('chatArea.loadMoreLoading') : t('chatArea.loadMore')}
            </button>
          </div>
        )}
        {visible.map((message, index) => {
          const chat = withRetainedPreview(message.chat || fallbackChat(message, companyId), message)
          const optimistic = pending.find((item) => item.localId === message.id)
          const previous = index > 0 ? (visible[index - 1].chat || fallbackChat(visible[index - 1], companyId)) : null
          const label = messageInstanceLabel(message.instanceId, instanceLabels)
          const quoteAllowed = Boolean(sendTarget && canQuoteOnDestination(message, sendTarget))
          return (
            <div
              key={`${message.provider}:${message.id}`}
              data-message-date={chat.timestamp.toISOString()}
              data-optimistic={optimistic ? optimistic.phase : undefined}
            >
              {label && (
                <p className={`mb-1 px-1 text-[10px] text-gray-400 ${chat.direction === 'outbound' ? 'text-right' : 'text-left'}`}>
                  {label}
                </p>
              )}
              <MessageBubble
                message={chat}
                isOwn={chat.direction === 'outbound'}
                showTimestamp={showsTimeSeparator(chat, previous)}
                expandedVideoId={expandedVideoId}
                onToggleVideoExpansion={(messageId, event) => {
                  event.stopPropagation()
                  event.preventDefault()
                  setExpandedVideoId((current) => current === messageId ? null : messageId)
                }}
                getActualMessageType={actualChatMessageType}
                videoErrors={videoErrors}
                getSafeVideoUrl={safeVideoUrl}
                onVideoError={(messageId) => setVideoErrors((current) => new Set(current).add(messageId))}
                onResetVideoError={(messageId) => setVideoErrors((current) => {
                  const next = new Set(current)
                  next.delete(messageId)
                  return next
                })}
                onReply={quoteAllowed && onQuote ? () => onQuote(chat, message.provider === 'meta' ? 'meta' : 'uazapi') : undefined}
                onReact={message.provider === 'uazapi' || chat.reaction_target
                  ? (messageId, emoji) => { void reactTo(message, messageId, emoji) }
                  : undefined}
                reactingMessageId={reactingMessageId}
              />
              {optimistic?.notice && (
                <p role="status" data-testid="meta-optimistic-notice" data-phase={optimistic.phase} className="mt-1 text-right text-[11px] text-amber-800">
                  {optimistic.notice}
                </p>
              )}
            </div>
          )
        })}
        {error && <p className="text-xs text-red-500">{error}</p>}
        <div ref={endRef} />
      </div>
    </div>
  )
}

function combineHistory(current: UnifiedHistoryMessage, incoming: UnifiedHistoryMessage): UnifiedHistoryMessage {
  const mediaUrl = incoming.mediaUrl || current.mediaUrl
  const status = current.chat && incoming.chat
    ? preferChatStatus(current.chat.status, incoming.chat.status)
    : incoming.chat?.status
  const metaDelivery = preferMetaDelivery(
    current.chat?.meta_delivery_status,
    incoming.chat?.meta_delivery_status,
  )
  return {
    ...incoming,
    mediaUrl,
    chat: incoming.chat
      ? {
          ...incoming.chat,
          status: metaDelivery ? chatStatusForMeta(metaDelivery) : (status ?? incoming.chat.status),
          meta_delivery_status: metaDelivery,
          failure_code: retainedFailureCode(metaDelivery, incoming.chat, current.chat),
          media_url: mediaUrl || incoming.chat.media_url,
        }
      : current.chat,
  }
}

function historyClaim(message: UnifiedHistoryMessage): MetaHistoryClaim {
  return {
    id: message.id,
    instanceId: message.instanceId,
    direction: message.direction,
    messageType: message.sourceType || message.chat?.message_type || 'text',
    body: message.text,
    at: Date.parse(message.at),
    hasMedia: Boolean(message.mediaUrl),
  }
}

function realtimeClaim(row: Record<string, unknown>, companyId: string, conversationId: string) {
  const at = typeof row.provider_timestamp === 'string'
    ? row.provider_timestamp
    : typeof row.created_at === 'string' ? row.created_at : new Date().toISOString()
  return {
    id: typeof row.id === 'string' ? row.id : '',
    instanceId: typeof row.instance_id === 'string' ? row.instance_id : '',
    direction: row.direction === 'inbound' ? 'inbound' as const : 'outbound' as const,
    messageType: typeof row.message_type === 'string' ? row.message_type : 'text',
    body: typeof row.body === 'string' ? row.body : '',
    at: Date.parse(at),
    hasMedia: false,
    wamid: typeof row.meta_message_id === 'string' ? row.meta_message_id : null,
    companyId: typeof row.company_id === 'string' ? row.company_id : companyId,
    conversationId: typeof row.conversation_id === 'string' ? row.conversation_id : conversationId,
  }
}

function optimisticHistoryMessage(item: MetaOptimisticItem): UnifiedHistoryMessage {
  const at = new Date(item.createdAt + item.sequence).toISOString()
  const messageType = item.kind === 'template' || item.kind === 'text' ? 'text' : item.kind
  const stamp = new Date(at)
  return {
    provider: 'meta',
    id: item.localId,
    conversationId: item.conversationId,
    instanceId: item.instanceId,
    at,
    direction: 'outbound',
    text: item.content,
    mediaUrl: item.previewUrl,
    chat: {
      id: item.localId,
      conversation_id: item.conversationId,
      company_id: item.companyId,
      instance_id: item.instanceId,
      message_type: messageType,
      content: item.content || item.filename || '',
      media_url: item.previewUrl || undefined,
      direction: 'outbound',
      status: item.phase === 'failed' ? 'failed' : 'sending',
      meta_delivery_status: item.phase === 'failed' ? 'failed' : 'pending',
      is_scheduled: false,
      timestamp: stamp,
      created_at: stamp,
      updated_at: stamp,
      reply_to_message_id: item.replyToMessageId || undefined,
      reply_to_content: item.replyToContent || undefined,
      reply_to_direction: item.replyToDirection || undefined,
      reply_to_message_type: item.replyToType || undefined,
    },
  }
}

function withRetainedPreview(chat: ChatMessage, message: UnifiedHistoryMessage): ChatMessage {
  if (message.mediaUrl || message.provider !== 'meta') return chat
  const preview = metaOptimisticPreview(message.id)
  return preview ? { ...chat, media_url: preview } : chat
}

function sourceKey(conversation: UnifiedGroup['conversations'][number]): string {
  return `${conversation.provider}:${conversation.id}`
}

function mergeHistory(current: UnifiedHistoryMessage[], page: UnifiedHistoryMessage[]): UnifiedHistoryMessage[] {
  const incoming = new Map(page.map((message) => [`${message.provider}:${message.id}`, message]))
  const next = current.map((message) => {
    const fresh = incoming.get(`${message.provider}:${message.id}`)
    return fresh ? combineHistory(message, fresh) : message
  })
  const seen = new Set(next.map((message) => `${message.provider}:${message.id}`))
  for (const message of page) {
    const key = `${message.provider}:${message.id}`
    if (!seen.has(key)) next.push(message)
  }
  return next
}

const META_HISTORY_TYPES = new Set(['audio', 'image', 'video', 'document'])

function scheduleMedia(
  companyId: string,
  page: UnifiedHistoryMessage[],
  isCurrent: () => boolean,
  setLoaded: (update: (current: UnifiedHistoryMessage[]) => UnifiedHistoryMessage[]) => void,
  track: (cancel: () => void) => void,
) {
  const pending = page.filter((message) => (
    message.provider === 'meta'
    && !message.mediaUrl
    && META_HISTORY_TYPES.has(message.chat?.message_type ?? '')
  ))
  if (pending.length === 0 || typeof metaWhatsAppApi.resolveMedia !== 'function') return
  const ids = pending.map((message) => message.id)
  const conversationId = pending[0].conversationId
  const apply = (urls: Record<string, string>, renewing: boolean) => {
    setLoaded((current) => current.map((message) => {
      const url = urls[message.id]
      if (!url || !message.chat) return message
      if (renewing && message.chat.message_type === 'audio' && message.mediaUrl) return message
      return { ...message, mediaUrl: url, chat: { ...message.chat, media_url: url } }
    }))
  }
  void metaWhatsAppApi.resolveMedia(companyId, conversationId, ids)
    .then((urls) => {
      if (!isCurrent()) return
      apply(urls, false)
      const renew = setTimeout(() => {
        if (!isCurrent()) return
        void metaWhatsAppApi.resolveMedia(companyId, conversationId, ids)
          .then((next) => {
            if (!isCurrent()) return
            apply(next, true)
          })
          .catch(() => undefined)
      }, META_MEDIA_RENEW_MS)
      track(() => clearTimeout(renew))
    })
    .catch(() => undefined)
}

function oldestMessage(
  messages: UnifiedHistoryMessage[],
  conversationId: string,
  provider: UnifiedHistoryMessage['provider'],
): UnifiedHistoryMessage | null {
  const own = messages.filter((message) => message.conversationId === conversationId && message.provider === provider)
  own.sort(compareHistoryDesc)
  return own.length > 0 ? own[own.length - 1] : null
}

async function fetchPage(
  companyId: string,
  userId: string,
  conversation: UnifiedGroup['conversations'][number],
  oldest: UnifiedHistoryMessage | null,
): Promise<UnifiedHistoryMessage[]> {
  if (conversation.provider === 'uazapi') {
    const rows = oldest
      ? await chatApi.getOlderMessages(conversation.id, companyId, new Date(oldest.at), PAGE_SIZE)
      : await chatApi.getRecentMessages(conversation.id, companyId, PAGE_SIZE, userId)
    return rows.map((row) => ({
      provider: 'uazapi' as const,
      id: row.id,
      conversationId: row.conversation_id,
      instanceId: row.instance_id,
      instanceName: conversation.instanceName,
      at: row.timestamp.toISOString(),
      direction: row.direction,
      text: row.content || '',
      mediaUrl: row.media_url || null,
      chat: row,
    }))
  }

  const rows = await metaWhatsAppApi.getMessages(companyId, conversation.id, {
    limit: PAGE_SIZE,
    before: oldest?.at,
    beforeId: oldest?.id,
  })
  return rows.map((row) => {
    const chat = metaToChatMessage(row, companyId)
    return {
      provider: 'meta' as const,
      id: row.id,
      conversationId: row.conversation_id,
      instanceId: row.instance_id,
      instanceName: conversation.instanceName,
      at: chat.timestamp.toISOString(),
      direction: row.direction,
      text: row.body || '',
      mediaUrl: row.media?.url || null,
      sourceType: row.message_type,
      chat,
    }
  })
}

export type SendDestination = {
  provider: 'uazapi' | 'meta'
  conversationId: string
  instanceId: string
}

export function UnifiedChatPane({
  companyId,
  userId,
  group,
  sendTarget,
  instanceLabels = {},
  leadPhoto = null,
}: {
  companyId: string
  userId: string
  group: UnifiedGroup
  sendTarget: SendDestination
  instanceLabels?: Record<string, string>
  leadPhoto?: string | null
}) {
  const [historyReload, setHistoryReload] = useState(0)
  const [replyQuote, setReplyQuote] = useState<{ message: ChatMessage; provider: 'uazapi' | 'meta' } | null>(null)
  const [sharedConversation, setSharedConversation] = useState<ChatConversation | null>(null)
  const quoted = replyQuote && canQuoteOnDestination(
    { provider: replyQuote.provider, conversationId: replyQuote.message.conversation_id },
    sendTarget,
  ) ? replyQuote : null
  useEffect(() => {
    if (replyQuote && !quoted) setReplyQuote(null)
  }, [replyQuote, quoted])
  const headerConversation = group.conversations.find((conversation) => conversation.provider === 'uazapi')
    || group.conversations[0]
  const metaConversation: MetaChatConversation | undefined = sendTarget.provider === 'meta'
    ? metaComposerConversation(group, sendTarget)
    : undefined
  const { t } = useTranslation('chat')
  const dropBridgeRef = useRef<ChatDropBridge | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const destinationKey = `${companyId}:${sendTarget.provider}:${sendTarget.conversationId}:${sendTarget.instanceId}`
  useEffect(() => {
    setDragOver(false)
    dropBridgeRef.current?.clearPending()
  }, [destinationKey])
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (dragHasPayload(event.dataTransfer.types)) setDragOver(true)
  }
  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    const rect = event.currentTarget.getBoundingClientRect()
    const { clientX: x, clientY: y } = event
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) setDragOver(false)
  }
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    setDragOver(false)
    dropBridgeRef.current?.acceptTransfer(event.dataTransfer)
  }
  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      data-testid="unified-drop"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {headerConversation && (
        <ChatArea
          chrome="header"
          conversationId={headerConversation.id}
          companyId={companyId}
          userId={userId}
          contactHint={{ name: group.title, phone: group.phone, photo: leadPhoto }}
          onConversationLoaded={setSharedConversation}
        />
      )}
      <div className="min-h-0 flex-1">
        <UnifiedHistory
          key={group.key}
          companyId={companyId}
          userId={userId}
          group={group}
          instanceLabels={instanceLabels}
          sendTarget={sendTarget}
          onQuote={(message, provider) => setReplyQuote({ message, provider })}
          reloadToken={historyReload}
        />
      </div>
      {sendTarget.provider === 'meta' ? (
        <MetaChatArea
          composerOnly
          companyId={companyId}
          conversationId={sendTarget.conversationId}
          conversation={metaConversation}
          dropBridgeRef={dropBridgeRef}
          replyQuote={quoted?.provider === 'meta' ? quoted.message : null}
          onReplyQuoteChange={(message) => setReplyQuote(message ? { message, provider: 'meta' } : null)}
          onOutboundSent={() => setHistoryReload((token) => token + 1)}
        />
      ) : (
        <ChatArea
          composerOnly
          conversationId={sendTarget.conversationId}
          companyId={companyId}
          userId={userId}
          replyQuote={quoted?.provider === 'uazapi' ? quoted.message : null}
          onReplyQuoteChange={(message) => setReplyQuote(message ? { message, provider: 'uazapi' } : null)}
          knownConversation={sharedConversation?.id === sendTarget.conversationId ? sharedConversation : null}
          dropBridgeRef={dropBridgeRef}
        />
      )}
      {dragOver && (
        <div className="absolute inset-0 bg-green-50 bg-opacity-95 border-4 border-dashed border-green-400 flex items-center justify-center z-[9999]" data-testid="unified-drop-overlay">
          <div className="text-center bg-white p-8 rounded-xl shadow-lg border border-green-200">
            <div className="text-6xl mb-4">📎</div>
            <div className="text-green-700 text-2xl font-semibold mb-2">{t('chatArea.dragTitle')}</div>
            <div className="text-green-600 text-lg">{t('chatArea.dragSubtitle')}</div>
            <div className="text-green-500 text-sm mt-3">{t('chatArea.dragLimits')}</div>
          </div>
        </div>
      )}
    </div>
  )
}

function metaComposerConversation(group: UnifiedGroup, target: SendDestination): MetaChatConversation {
  const row = group.conversations.find((conversation) => conversation.id === target.conversationId)
  const at = row?.activityAt || new Date(0).toISOString()
  return {
    id: target.conversationId,
    instance_id: target.instanceId,
    wa_id: row?.contactPhone || group.phone || '',
    contact_name: row?.contactName || group.title || null,
    status: 'active',
    unread_count: row?.unreadCount || 0,
    last_message_at: row?.activityAt || null,
    last_message_preview: row?.preview || null,
    created_at: at,
    updated_at: at,
    lead_id: group.leadId,
    assigned_to: row?.assignedTo ?? null,
    profile_picture_url: null,
  }
}

function showsTimeSeparator(message: ChatMessage, previous: ChatMessage | null): boolean {
  if (!previous) return true
  const current = message.timestamp.getTime()
  const prior = previous.timestamp.getTime()
  if (Number.isNaN(current) || Number.isNaN(prior)) return true
  return Math.abs(current - prior) > 300000
}

function fallbackChat(message: UnifiedHistoryMessage, companyId: string): ChatMessage {
  return {
    id: message.id,
    conversation_id: message.conversationId,
    company_id: companyId,
    instance_id: message.instanceId,
    message_type: message.mediaUrl ? 'document' : 'text',
    content: message.text,
    media_url: message.mediaUrl || undefined,
    direction: message.direction,
    status: 'sent',
    is_scheduled: false,
    timestamp: new Date(message.at),
    created_at: new Date(message.at),
    updated_at: new Date(message.at),
  }
}

function retainedFailureCode(
  delivery: ChatMessage['meta_delivery_status'],
  incoming: ChatMessage,
  current: ChatMessage | undefined,
): number | null | undefined {
  if (delivery !== 'failed') return undefined
  if (incoming.failure_code != null) return incoming.failure_code
  return current?.failure_code
}

export function metaToChatMessage(row: MetaChatMessage, companyId: string): ChatMessage {
  const mediaType = row.media?.type === 'image' || row.media?.type === 'video' || row.media?.type === 'audio' || row.media?.type === 'document'
    ? row.media.type
    : row.message_type === 'image' || row.message_type === 'video' || row.message_type === 'audio' || row.message_type === 'document'
      ? row.message_type
      : null
  const messageType = mediaType ?? 'text'
  const metaDelivery = row.direction === 'outbound'
    ? metaDeliveryState(row.delivery_status)
    : undefined
  const status = metaDelivery ? chatStatusForMeta(metaDelivery) : 'sent'
  const at = row.provider_timestamp || row.created_at
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    company_id: companyId,
    instance_id: row.instance_id,
    message_type: messageType,
    content: row.body || '',
    media_url: row.media?.url || undefined,
    direction: row.direction,
    status,
    meta_delivery_status: metaDelivery,
    ...(metaDelivery === 'failed' ? { failure_code: row.failure_code ?? null } : {}),
    is_scheduled: false,
    timestamp: new Date(at),
    created_at: new Date(row.created_at),
    updated_at: new Date(row.created_at),
    reply_to_message_id: row.reply_to?.id || (row.reply_unavailable ? row.id : undefined),
    reply_to_content: row.reply_unavailable
      ? 'Mensagem indisponível'
      : (row.reply_to?.body || undefined),
    reply_to_direction: row.reply_to?.direction,
    reply_to_message_type: replyTypeOf(row.reply_to?.message_type),
    reactions: row.reactions,
    my_reaction: row.my_reaction || undefined,
    reaction_target: row.direction === 'inbound',
    reply_unavailable: row.reply_unavailable,
  }
}

function replyTypeOf(value: string | undefined): ChatMessage['reply_to_message_type'] | undefined {
  if (value === 'text' || value === 'image' || value === 'document' || value === 'audio' || value === 'video') {
    return value
  }
  return undefined
}
