import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import type { ConversationFilter } from '../../types/whatsapp-chat'
import type { ChatVisibilityContext } from '../../utils/chatVisibility'
import { isConversationVisibleForUser } from '../../utils/chatVisibility'
import {
  groupAuthorizedConversations,
  rowsFromInboxPayload,
  type UnifiedGroup,
} from '../../services/chat/unifiedInbox'

const PAGE_SIZE = 50
const COMPANY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Cursor = { activityAt: string | null; key: string }

export function useUnifiedInbox(
  enabled: boolean,
  companyId: string,
  userId: string,
  filter: ConversationFilter,
  search: string,
  visibility: ChatVisibilityContext | null,
) {
  const [groups, setGroups] = useState<UnifiedGroup[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pagesRef = useRef(1)
  const requestRef = useRef(0)
  const cursorRef = useRef<Cursor | null>(null)
  const refreshRef = useRef<() => void>(() => {})

  const loadWindow = useCallback(async (pages: number, append: boolean) => {
    if (!enabled || !COMPANY_UUID.test(companyId) || !userId) return
    const token = ++requestRef.current
    if (append) setLoadingMore(true)
    else setLoading(true)
    setError(null)
    try {
      const collected: UnifiedGroup[] = []
      let cursor: Cursor | null = null
      let more = false
      for (let page = 0; page < pages; page += 1) {
        const { data, error: rpcError } = await supabase.rpc('list_unified_inbox_page', {
          p_company_id: companyId,
          p_filter: filter.type,
          p_search: search.trim().length >= 2 ? search.trim() : null,
          p_limit: PAGE_SIZE,
          p_cursor_at: cursor?.activityAt ?? null,
          p_cursor_key: cursor?.key ?? null,
        })
        if (token !== requestRef.current) return
        if (rpcError || !data?.success) throw new Error('forbidden')
        const parsed = rowsFromInboxPayload(companyId, data)
        const visible = parsed.rows.filter((row) => (
          !visibility || isConversationVisibleForUser({ assigned_to: row.assignedTo }, visibility)
        ))
        collected.push(...groupAuthorizedConversations(companyId, visible))
        more = data.has_more === true
        cursor = parsed.cursor
        if (!more || !cursor) break
      }
      if (token !== requestRef.current) return
      const byKey = new Map<string, UnifiedGroup>()
      for (const group of collected) byKey.set(group.key, group)
      cursorRef.current = cursor
      setGroups([...byKey.values()])
      setHasMore(more)
    } catch {
      if (token !== requestRef.current) return
      if (!append) setGroups([])
      setError('Não foi possível carregar a lista unificada')
    } finally {
      if (token === requestRef.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [companyId, enabled, filter.type, search, userId, visibility])

  const refresh = useCallback(() => {
    void loadWindow(pagesRef.current, false)
  }, [loadWindow])
  refreshRef.current = refresh

  useEffect(() => {
    if (!enabled) {
      setGroups([])
      setHasMore(false)
      setError(null)
      return
    }
    pagesRef.current = 1
    void loadWindow(1, false)
  }, [enabled, loadWindow])

  useEffect(() => {
    if (!enabled || !COMPANY_UUID.test(companyId)) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => refreshRef.current(), 400)
    }
    const channel = supabase.channel(`unified-inbox-${companyId}`)
    for (const table of ['chat_conversations', 'meta_conversations', 'chat_messages', 'meta_messages']) {
      channel.on('postgres_changes', {
        event: '*',
        schema: 'public',
        table,
        filter: `company_id=eq.${companyId}`,
      }, schedule)
    }
    channel.subscribe()
    return () => {
      if (timer) clearTimeout(timer)
      void supabase.removeChannel(channel)
    }
  }, [companyId, enabled])

  const loadMore = useCallback(async () => {
    if (!hasMore || loadingMore) return
    pagesRef.current += 1
    await loadWindow(pagesRef.current, true)
  }, [hasMore, loadWindow, loadingMore])

  return { groups, hasMore, loading, loadingMore, error, loadMore, refresh }
}
