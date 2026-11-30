import { useCallback, useEffect, useRef, useState } from 'react'
import { chatApi } from '../../../services/chat/chatApi'
import { metaWhatsAppApi } from '../../../services/metaWhatsAppApi'
import { supabase } from '../../../lib/supabase'
import { ChatArea } from '../ChatArea/ChatArea'
import { MetaChatArea } from '../MetaChatArea/MetaChatArea'
import type { MetaChatConversation } from '../../../types/meta-whatsapp'
import {
  compareHistoryDesc,
  takeHistoryPage,
  type UnifiedGroup,
  type UnifiedHistoryMessage,
} from '../../../services/chat/unifiedInbox'

const PAGE_SIZE = 30

export function UnifiedHistory({
  companyId,
  userId,
  group,
}: {
  companyId: string
  userId: string
  group: UnifiedGroup
}) {
  const [loaded, setLoaded] = useState<UnifiedHistoryMessage[]>([])
  const [shown, setShown] = useState(PAGE_SIZE)
  const [exhausted, setExhausted] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const groupRef = useRef(group)
  groupRef.current = group

  const loadInitial = useCallback(async () => {
    const current = groupRef.current
    setLoading(true)
    setError(null)
    try {
      const batches = await Promise.all(current.conversations.map(async (conversation) => {
        const page = await fetchPage(companyId, userId, conversation, null)
        return { key: sourceKey(conversation), page }
      }))
      const nextExhausted: Record<string, boolean> = {}
      const rows: UnifiedHistoryMessage[] = []
      for (const batch of batches) {
        nextExhausted[batch.key] = batch.page.length < PAGE_SIZE
        rows.push(...batch.page)
      }
      setLoaded(rows)
      setExhausted(nextExhausted)
      setShown(PAGE_SIZE)
    } catch {
      setError('Não foi possível carregar o histórico')
    } finally {
      setLoading(false)
    }
  }, [companyId, userId])

  useEffect(() => {
    void loadInitial()
  }, [loadInitial, group.key])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const refreshRecent = () => {
      void (async () => {
        const batches = await Promise.all(groupRef.current.conversations.map((conversation) => (
          fetchPage(companyId, userId, conversation, null)
        )))
        const fresh = batches.flat()
        setLoaded((current) => {
          const seen = new Set(current.map((message) => `${message.provider}:${message.id}`))
          const extra = fresh.filter((message) => !seen.has(`${message.provider}:${message.id}`))
          return extra.length > 0 ? [...current, ...extra] : current
        })
      })()
    }
    const channel = supabase.channel(`unified-history-${companyId}-${group.key}`)
    for (const table of ['chat_messages', 'meta_messages']) {
      channel.on('postgres_changes', {
        event: '*',
        schema: 'public',
        table,
        filter: `company_id=eq.${companyId}`,
      }, () => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(refreshRecent, 400)
      })
    }
    channel.subscribe()
    return () => {
      if (timer) clearTimeout(timer)
      void supabase.removeChannel(channel)
    }
  }, [companyId, group.key, userId])

  const loadOlder = async () => {
    if (loaded.length > shown) {
      setShown((count) => count + PAGE_SIZE)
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
    } catch {
      setError('Não foi possível carregar o histórico')
    } finally {
      setLoading(false)
    }
  }

  const visible = takeHistoryPage(loaded, shown).page.slice().reverse()
  const hasMore = loaded.length > shown || Object.values(exhausted).some((done) => !done)

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="unified-history">
      <div className="border-b border-slate-200 px-4 py-3">
        <h3 className="text-sm font-semibold text-slate-800">{group.title}</h3>
        <p className="text-xs text-slate-500">{group.providers.join(' · ')}</p>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3">
        {hasMore && (
          <button type="button" disabled={loading} onClick={() => void loadOlder()} className="text-xs text-blue-600 hover:underline disabled:opacity-50">
            Carregar anteriores
          </button>
        )}
        {visible.map((message) => (
          <article key={`${message.provider}:${message.id}`} className="rounded-lg bg-white px-3 py-2 text-sm shadow-sm">
            <p className="text-[11px] text-slate-500">{message.provider} · {message.instanceName || message.instanceId}</p>
            {message.text && <p className="text-slate-800">{message.text}</p>}
            {message.mediaUrl && (
              <a href={message.mediaUrl} target="_blank" rel="noreferrer" className="text-xs text-blue-600">Abrir mídia</a>
            )}
          </article>
        ))}
        {error && <p className="text-xs text-red-500">{error}</p>}
        {loading && <p className="text-xs text-slate-400">Carregando</p>}
      </div>
    </div>
  )
}

function sourceKey(conversation: UnifiedGroup['conversations'][number]): string {
  return `${conversation.provider}:${conversation.id}`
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
      at: row.timestamp.toISOString(),
      direction: row.direction,
      text: row.content || '',
      mediaUrl: row.media_url || null,
    }))
  }

  const rows = await metaWhatsAppApi.getMessages(companyId, conversation.id, {
    limit: PAGE_SIZE,
    before: oldest?.at,
    beforeId: oldest?.id,
  })
  return rows.map((row) => ({
    provider: 'meta' as const,
    id: row.id,
    conversationId: row.conversation_id,
    instanceId: row.instance_id,
    at: row.created_at,
    direction: row.direction,
    text: row.body || '',
    mediaUrl: row.media?.url || null,
  }))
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
}: {
  companyId: string
  userId: string
  group: UnifiedGroup
  sendTarget: SendDestination
}) {
  const metaConversation: MetaChatConversation | undefined = sendTarget.provider === 'meta'
    ? metaComposerConversation(group, sendTarget)
    : undefined
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">
        <UnifiedHistory key={group.key} companyId={companyId} userId={userId} group={group} />
      </div>
      {sendTarget.provider === 'meta' ? (
        <MetaChatArea
          composerOnly
          companyId={companyId}
          conversationId={sendTarget.conversationId}
          conversation={metaConversation}
        />
      ) : (
        <ChatArea
          composerOnly
          conversationId={sendTarget.conversationId}
          companyId={companyId}
          userId={userId}
        />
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
