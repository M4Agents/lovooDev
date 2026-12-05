export type InboxProvider = 'uazapi' | 'meta'

export interface AuthorizedConversation {
  provider: InboxProvider
  id: string
  companyId: string
  instanceId: string
  instanceName?: string | null
  leadId: number | null
  contactName?: string | null
  contactPhone?: string | null
  preview?: string | null
  activityAt?: string | null
  unreadCount: number
  assignedTo?: string | null
}

export interface UnifiedGroup {
  key: string
  companyId: string
  leadId: number | null
  title: string
  phone: string
  preview: string
  activityAt: string | null
  unreadCount: number
  providers: InboxProvider[]
  conversations: AuthorizedConversation[]
}

export interface UnifiedHistoryMessage {
  provider: InboxProvider
  id: string
  conversationId: string
  instanceId: string
  instanceName?: string | null
  at: string
  direction: 'inbound' | 'outbound'
  text: string
  mediaUrl: string | null
  sourceType?: string
  chat?: import('../../types/whatsapp-chat').ChatMessage
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const GENERIC_INSTANCE_NAME = /^(uazapi|meta|whatsapp|api oficial)$/i

export function friendlyInstanceName(name?: string | null): string | null {
  const trimmed = name?.trim()
  if (!trimmed || UUID_RE.test(trimmed) || GENERIC_INSTANCE_NAME.test(trimmed)) return null
  return trimmed
}

export function metaInstanceLabelName(instance: {
  display_name?: string | null
  verified_name?: string | null
}): string | null {
  return friendlyInstanceName(instance.display_name) ?? friendlyInstanceName(instance.verified_name)
}

export function historySourceLabel(_provider: InboxProvider, instanceName?: string | null): string | null {
  return friendlyInstanceName(instanceName)
}

export function groupInstanceLabel(instanceIds: string[], labels: Record<string, string>): string | undefined {
  const names: string[] = []
  for (const id of instanceIds) {
    const name = friendlyInstanceName(labels[id])
    if (name && !names.includes(name)) names.push(name)
  }
  return names.length > 0 ? names.join(' · ') : undefined
}

export function leadPhotoByLeadId(
  rows: Array<{ company_id?: string | null; lead_id?: number | null; profile_picture_url?: string | null }>,
  companyId: string,
): Map<number, string> {
  const photos = new Map<number, string>()
  for (const row of rows) {
    if (row.company_id && row.company_id !== companyId) continue
    if (typeof row.lead_id !== 'number' || row.lead_id <= 0) continue
    const photo = row.profile_picture_url?.trim()
    if (!photo || photos.has(row.lead_id)) continue
    photos.set(row.lead_id, photo)
  }
  return photos
}

export function applyLeadPhoto<T extends { lead_id?: number | null; profile_picture_url?: string | null }>(
  row: T,
  photos: Map<number, string>,
): T {
  if (typeof row.lead_id !== 'number' || row.lead_id <= 0) return row
  const photo = photos.get(row.lead_id)
  if (!photo || row.profile_picture_url === photo) return row
  return { ...row, profile_picture_url: photo }
}

export function messageInstanceLabel(
  instanceId: string | null | undefined,
  labels: Record<string, string>,
): string | null {
  if (!instanceId) return null
  return historySourceLabel('uazapi', labels[instanceId])
}

export function canQuoteOnDestination(
  message: { provider: InboxProvider; conversationId: string },
  target: { provider: InboxProvider; conversationId: string },
): boolean {
  if (message.conversationId !== target.conversationId) return false
  if (message.provider === 'uazapi' && target.provider === 'uazapi') return true
  return message.provider === 'meta' && target.provider === 'meta'
}

export function replyMessageIdForSend(
  quote: { id: string; conversation_id: string } | null | undefined,
  destinationConversationId: string,
): string | undefined {
  if (!quote || quote.conversation_id !== destinationConversationId) return undefined
  return quote.id
}

export function buildInstanceLabels(rows: Array<{ id: string; name?: string | null }>): Record<string, string> {
  const labels: Record<string, string> = {}
  for (const row of rows) {
    const name = friendlyInstanceName(row.name)
    if (name) labels[row.id] = name
  }
  return labels
}

export interface HistoryCursor {
  at: string
  provider: InboxProvider
  id: string
}

function activityMs(value?: string | null): number | null {
  if (!value) return null
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : time
}

function compareActivityDesc(a?: string | null, b?: string | null): number {
  const left = activityMs(a)
  const right = activityMs(b)
  if (left === right) return 0
  if (left === null) return 1
  if (right === null) return -1
  return right - left
}

function compareConversation(a: AuthorizedConversation, b: AuthorizedConversation): number {
  const byTime = compareActivityDesc(a.activityAt, b.activityAt)
  if (byTime !== 0) return byTime
  if (a.provider !== b.provider) return a.provider < b.provider ? -1 : 1
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

export function selectLeadGroup(groups: UnifiedGroup[], leadId: number | null): UnifiedGroup | null {
  if (leadId == null || leadId <= 0) return null
  return groups.find((group) => group.leadId === leadId) ?? null
}

export function groupAuthorizedConversations(
  companyId: string,
  rows: AuthorizedConversation[],
): UnifiedGroup[] {
  const groups = new Map<string, AuthorizedConversation[]>()

  for (const row of rows) {
    if (row.companyId !== companyId || !row.id) continue
    const key = row.leadId != null && row.leadId > 0
      ? `lead:${companyId}:${row.leadId}`
      : `conv:${row.provider}:${row.id}`
    const current = groups.get(key)
    if (current) current.push(row)
    else groups.set(key, [row])
  }

  const result: UnifiedGroup[] = []
  for (const [key, conversations] of groups) {
    conversations.sort(compareConversation)
    const newest = conversations[0]
    const providers = [...new Set(conversations.map((row) => row.provider))].sort()
    result.push({
      key,
      companyId,
      leadId: newest.leadId != null && newest.leadId > 0 ? newest.leadId : null,
      title: newest.contactName || newest.contactPhone || 'Conversa',
      phone: newest.contactPhone || '',
      preview: newest.preview || '',
      activityAt: newest.activityAt ?? null,
      unreadCount: conversations.reduce((sum, row) => sum + (row.unreadCount > 0 ? row.unreadCount : 0), 0),
      providers,
      conversations,
    })
  }

  result.sort((a, b) => {
    const byTime = compareActivityDesc(a.activityAt, b.activityAt)
    if (byTime !== 0) return byTime
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  })
  return result
}

export function rowsFromInboxPayload(
  companyId: string,
  payload: unknown,
): { rows: AuthorizedConversation[]; cursor: { activityAt: string | null; key: string } | null } {
  const groups = payload && typeof payload === 'object'
    ? (payload as { groups?: unknown }).groups
    : null
  if (!Array.isArray(groups)) return { rows: [], cursor: null }
  const rows: AuthorizedConversation[] = []
  let cursor: { activityAt: string | null; key: string } | null = null
  for (const group of groups) {
    if (!group || typeof group !== 'object') continue
    const record = group as { key?: unknown; activity_at?: unknown; conversations?: unknown }
    if (typeof record.key === 'string') {
      cursor = {
        key: record.key,
        activityAt: typeof record.activity_at === 'string' ? record.activity_at : null,
      }
    }
    if (!Array.isArray(record.conversations)) continue
    for (const item of record.conversations) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      if (row.company_id !== companyId) continue
      if ((row.provider !== 'uazapi' && row.provider !== 'meta') || typeof row.id !== 'string') continue
      if (typeof row.instance_id !== 'string') continue
      rows.push({
        provider: row.provider,
        id: row.id,
        companyId,
        instanceId: row.instance_id,
        leadId: typeof row.lead_id === 'number' ? row.lead_id : null,
        contactName: typeof row.contact_name === 'string' ? row.contact_name : null,
        contactPhone: typeof row.contact_phone === 'string' ? row.contact_phone : null,
        preview: typeof row.preview === 'string' ? row.preview : null,
        activityAt: typeof row.activity_at === 'string' ? row.activity_at : null,
        unreadCount: typeof row.unread_count === 'number' ? row.unread_count : 0,
        assignedTo: typeof row.assigned_to === 'string' ? row.assigned_to : null,
      })
    }
  }
  return { rows, cursor }
}

export function listedConversationId(
  group: UnifiedGroup | null,
  list: { unified: boolean; provider?: InboxProvider; instanceId?: string },
): string | undefined {
  if (!group) return undefined
  if (list.unified || !list.provider || list.instanceId === 'all') return group.key
  return group.conversations.find((conversation) => (
    conversation.provider === list.provider && conversation.instanceId === list.instanceId
  ))?.id
}

export function pageGroups(
  groups: UnifiedGroup[],
  offset: number,
  limit: number,
): { page: UnifiedGroup[]; hasMore: boolean } {
  const start = Math.max(0, offset)
  const size = Math.max(1, limit)
  return {
    page: groups.slice(start, start + size),
    hasMore: start + size < groups.length,
  }
}

export function compareHistoryDesc(a: UnifiedHistoryMessage, b: UnifiedHistoryMessage): number {
  const byTime = compareActivityDesc(a.at, b.at)
  if (byTime !== 0) return byTime
  if (a.provider !== b.provider) return a.provider < b.provider ? -1 : 1
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

export function isBeforeCursor(message: UnifiedHistoryMessage, cursor: HistoryCursor): boolean {
  return compareHistoryDesc(message, {
    ...message,
    at: cursor.at,
    provider: cursor.provider,
    id: cursor.id,
  }) > 0
}

export function takeHistoryPage(
  messages: UnifiedHistoryMessage[],
  limit: number,
  cursor?: HistoryCursor | null,
): { page: UnifiedHistoryMessage[]; hasMore: boolean } {
  const seen = new Set<string>()
  const eligible: UnifiedHistoryMessage[] = []
  for (const message of messages) {
    const key = `${message.provider}:${message.id}`
    if (seen.has(key)) continue
    seen.add(key)
    if (cursor && !isBeforeCursor(message, cursor)) continue
    eligible.push(message)
  }
  eligible.sort(compareHistoryDesc)
  const size = Math.max(1, limit)
  return {
    page: eligible.slice(0, size),
    hasMore: eligible.length > size,
  }
}
