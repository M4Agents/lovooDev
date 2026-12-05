import type { ChatMessage } from '../../types/whatsapp-chat'
import { META_WINDOW_CLOSED_NOTICE } from './metaWindowNotice'

export type MetaOptimisticKind = 'text' | 'audio' | 'image' | 'video' | 'document' | 'template'
export type MetaOptimisticPhase = 'sending' | 'failed' | 'uncertain'

export interface MetaOptimisticItem {
  localId: string
  companyId: string
  conversationId: string
  instanceId: string
  kind: MetaOptimisticKind
  content: string
  previewUrl: string | null
  filename: string | null
  phase: MetaOptimisticPhase
  notice: string | null
  wamid: string | null
  historyId: string | null
  provisional: boolean
  createdAt: number
  sequence: number
  seenIds: string[]
  replyToMessageId: string | null
  replyToContent: string | null
  replyToDirection: 'inbound' | 'outbound' | null
  replyToType: ChatMessage['reply_to_message_type'] | null
}

export interface MetaHistoryClaim {
  id: string
  instanceId: string
  direction: 'inbound' | 'outbound'
  messageType: string
  body: string
  at: number
  hasMedia: boolean
}

interface BufferedClaim extends MetaHistoryClaim {
  wamid: string | null
  companyId: string
  conversationId: string
}

const CLOCK_SKEW_MS = 20_000
const STATUS_RANK: Record<string, number> = {
  sending: 0,
  sent: 1,
  failed: 2,
  delivered: 3,
  read: 4,
}

const CONFIRMED_FAILURE = new Set([
  'provider_error',
  'invalid_request',
  'invalid_message',
  'conversation_not_found',
  'instance_not_found',
  'instance_not_connected',
  'credential_unavailable',
  'customer_service_window_closed',
  'customer_service_window_unproven',
  '131047',
  'template_not_found',
  'template_language_not_found',
  'template_unsupported',
  'template_params_mismatch',
  'media_header_required',
  'media_header_unexpected',
  'media_asset_not_found',
  'media_asset_too_large',
  'media_asset_type_unknown',
  'media_asset_type_unsupported',
  'media_asset_type_mismatch',
  'unsupported_media',
  'object_mismatch',
  'invalid_audio',
  'audio_too_large',
  'audio_send_not_enabled',
  'source_not_found',
  'source_file_not_found',
  'media_too_large',
  'media_type_unknown',
  'media_type_unsupported',
  'media_type_mismatch',
  'media_provider_unavailable',
  'presign_failed',
  'upload_failed',
])

const items = new Map<string, MetaOptimisticItem>()
const listeners = new Set<() => void>()
const observed = new Map<string, string[]>()
const buffered = new Map<string, BufferedClaim[]>()
const retained = new Map<string, string>()
const queues = new Map<string, Promise<void>>()
let sequence = 0

function scopeKey(companyId: string, conversationId: string) {
  return `${companyId}:${conversationId}`
}

function emit() {
  for (const listener of listeners) listener()
}

function revokeUrl(url: string | null) {
  if (!url || typeof URL.revokeObjectURL !== 'function') return
  URL.revokeObjectURL(url)
}

export function retainLocalPreview(file: Blob): string | null {
  if (typeof URL.createObjectURL !== 'function') return null
  return URL.createObjectURL(file)
}

export function preferChatStatus(
  current: ChatMessage['status'],
  incoming: ChatMessage['status'],
): ChatMessage['status'] {
  return (STATUS_RANK[incoming] ?? 0) >= (STATUS_RANK[current] ?? 0) ? incoming : current
}

export function classifyMetaSendFailure(code: string): { phase: 'failed' | 'uncertain'; notice: string } {
  if (code === 'send_persistence_failed') {
    return {
      phase: 'uncertain',
      notice: 'Mensagem possivelmente enviada, mas houve falha ao registrar o envio. Verifique a conversa antes de tentar novamente.',
    }
  }
  if (CONFIRMED_FAILURE.has(code)) {
    return { phase: 'failed', notice: noticeForConfirmed(code) }
  }
  if (code === 'persistence_pending') {
    return { phase: 'uncertain', notice: 'A mensagem foi aceita. Conclua o registro sem enviar de novo.' }
  }
  return { phase: 'uncertain', notice: 'Não foi possível confirmar o envio. Ele não será reenviado automaticamente.' }
}

function noticeForConfirmed(code: string): string {
  if (code === 'instance_not_found') return 'Instância não encontrada.'
  if (code === 'conversation_not_found') return 'Conversa não encontrada. Atualize a lista e tente novamente.'
  if (code === 'instance_not_connected') return 'A instância não está conectada.'
  if (code === 'customer_service_window_closed' || code === '131047') {
    return META_WINDOW_CLOSED_NOTICE
  }
  if (code === 'provider_error') {
    return 'Não foi possível enviar a mensagem. Se a conversa estiver fora do prazo de 24h, é necessário usar um template aprovado.'
  }
  return 'Não foi possível enviar a mensagem.'
}

export function subscribeMetaOptimistic(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function listMetaOptimistic(companyId: string, conversationIds: string[]): MetaOptimisticItem[] {
  const allowed = new Set(conversationIds)
  return [...items.values()]
    .filter((item) => item.companyId === companyId && allowed.has(item.conversationId))
    .sort((left, right) => left.sequence - right.sequence)
}

export function metaOptimisticPreview(historyId: string): string | null {
  return retained.get(historyId) ?? null
}

export function beginMetaOptimistic(input: {
  companyId: string
  conversationId: string
  instanceId: string
  kind: MetaOptimisticKind
  content: string
  previewUrl?: string | null
  filename?: string | null
  replyToMessageId?: string | null
  replyToContent?: string | null
  replyToDirection?: 'inbound' | 'outbound' | null
  replyToType?: ChatMessage['reply_to_message_type'] | null
}): MetaOptimisticItem {
  const item: MetaOptimisticItem = {
    localId: `meta-opt-${crypto.randomUUID()}`,
    companyId: input.companyId,
    conversationId: input.conversationId,
    instanceId: input.instanceId,
    kind: input.kind,
    content: input.content,
    previewUrl: input.previewUrl ?? null,
    filename: input.filename ?? null,
    phase: 'sending',
    notice: null,
    wamid: null,
    historyId: null,
    provisional: false,
    createdAt: Date.now(),
    sequence: ++sequence,
    seenIds: [...(observed.get(scopeKey(input.companyId, input.conversationId)) ?? [])],
    replyToMessageId: input.replyToMessageId ?? null,
    replyToContent: input.replyToContent ?? null,
    replyToDirection: input.replyToDirection ?? null,
    replyToType: input.replyToType ?? null,
  }
  items.set(item.localId, item)
  emit()
  return item
}

export function enqueueMetaSend(
  companyId: string,
  conversationId: string,
  instanceId: string,
  task: () => Promise<void>,
): Promise<void> {
  const key = `${companyId}:${conversationId}:${instanceId}`
  const previous = queues.get(key)
  let run: Promise<void>
  if (previous) {
    run = previous.catch(() => undefined).then(task)
  } else {
    try {
      run = Promise.resolve(task())
    } catch (error) {
      run = Promise.reject(error)
    }
  }
  const settled = run.then(() => undefined, () => undefined)
  queues.set(key, settled)
  void settled.finally(() => {
    if (queues.get(key) === settled) queues.delete(key)
  })
  return run
}

export function settleMetaOptimistic(
  localId: string,
  result: { ok: true; wamid: string | null } | { ok: false; phase: 'failed' | 'uncertain'; notice: string },
) {
  const item = items.get(localId)
  if (!item) return
  if (result.ok) {
    item.phase = 'sending'
    item.notice = null
    if (result.wamid) {
      if (item.provisional && item.wamid && item.wamid !== result.wamid) {
        item.historyId = null
        item.provisional = false
      }
      item.wamid = result.wamid
      const match = (buffered.get(scopeKey(item.companyId, item.conversationId)) ?? [])
        .find((row) => row.wamid === result.wamid && row.instanceId === item.instanceId)
      if (match) {
        item.historyId = match.id
        item.provisional = false
      }
    }
    releaseIfVisible(item)
  } else if (!item.wamid && !item.historyId) {
    item.phase = result.phase
    item.notice = result.notice
  }
  emit()
}

export function claimMetaRealtime(row: BufferedClaim) {
  if (row.direction !== 'outbound' || !row.id) return
  const key = scopeKey(row.companyId, row.conversationId)
  const bucket = buffered.get(key) ?? []
  if (!bucket.some((item) => item.id === row.id)) bucket.push(row)
  buffered.set(key, bucket.slice(-50))
  const exact = [...items.values()].find((item) => (
    item.companyId === row.companyId
    && item.conversationId === row.conversationId
    && item.instanceId === row.instanceId
    && item.wamid
    && row.wamid
    && item.wamid === row.wamid
  ))
  if (exact) {
    exact.historyId = row.id
    exact.provisional = false
    releaseIfVisible(exact)
    emit()
    return
  }
  const pending = [...items.values()]
    .filter((item) => item.historyId == null && matches(item, row))
    .sort((left, right) => left.sequence - right.sequence)[0]
  if (!pending) return
  pending.historyId = row.id
  pending.wamid = row.wamid
  pending.provisional = true
  emit()
}

export function coveredOptimisticIds(
  companyId: string,
  conversationId: string,
  rows: MetaHistoryClaim[],
): Set<string> {
  const covered = new Set<string>()
  const claimed = new Set<string>()
  const pending = [...items.values()]
    .filter((item) => item.companyId === companyId && item.conversationId === conversationId)
    .sort((left, right) => left.sequence - right.sequence)
  for (const item of pending) {
    if (item.historyId && rows.some((row) => row.id === item.historyId)) {
      covered.add(item.localId)
      claimed.add(item.historyId)
      continue
    }
    const row = selectRow(item, rows, claimed)
    if (!row || !rows.some((candidate) => candidate.id === row.id)) continue
    claimed.add(row.id)
    covered.add(item.localId)
  }
  return covered
}

export function reconcileMetaHistory(companyId: string, conversationId: string, rows: MetaHistoryClaim[]) {
  observed.set(scopeKey(companyId, conversationId), rows.map((row) => row.id))
  const present = new Map(rows.map((row) => [row.id, row]))
  for (const item of [...items.values()]) {
    if (item.companyId !== companyId || item.conversationId !== conversationId || !item.historyId) continue
    const row = present.get(item.historyId)
    if (row) release(item, row.hasMedia)
  }
  const claimed = new Set([...items.values()].map((item) => item.historyId).filter((id): id is string => Boolean(id)))
  const pending = [...items.values()]
    .filter((item) => item.companyId === companyId && item.conversationId === conversationId && item.historyId == null)
    .sort((left, right) => left.sequence - right.sequence)
  for (const item of pending) {
    const row = selectRow(item, rows, claimed)
    if (!row || !present.has(row.id)) continue
    claimed.add(row.id)
    item.historyId = row.id
    item.provisional = false
    release(item, row.hasMedia)
  }
  emit()
}

function selectRow(item: MetaOptimisticItem, rows: MetaHistoryClaim[], claimed: Set<string>) {
  const bucket = buffered.get(scopeKey(item.companyId, item.conversationId)) ?? []
  if (item.wamid) {
    const exact = bucket.find((row) => row.wamid === item.wamid && !claimed.has(row.id))
    if (exact) return exact
  }
  return rows
    .filter((row) => !claimed.has(row.id) && matches(item, row))
    .filter((row) => {
      const known = bucket.find((bufferedRow) => bufferedRow.id === row.id)
      return !item.wamid || !known?.wamid || known.wamid === item.wamid
    })
    .sort((left, right) => left.at - right.at)[0] ?? null
}

function matches(item: MetaOptimisticItem, row: MetaHistoryClaim) {
  if (row.direction !== 'outbound' || row.instanceId !== item.instanceId) return false
  if (row.at + CLOCK_SKEW_MS < item.createdAt) return false
  if (item.seenIds.includes(row.id)) return false
  if (item.kind === 'text') return row.messageType === 'text' && row.body.trim() === item.content.trim()
  if (item.kind === 'template') return row.messageType === 'template'
  return row.messageType === item.kind && (item.content.trim() === '' || row.body.trim() === item.content.trim())
}

function releaseIfVisible(item: MetaOptimisticItem) {
  if (!item.historyId) return
  const ids = observed.get(scopeKey(item.companyId, item.conversationId)) ?? []
  if (ids.includes(item.historyId)) release(item, false)
}

function release(item: MetaOptimisticItem, rowHasMedia: boolean) {
  if (item.previewUrl) {
    if (rowHasMedia || !item.historyId) revokeUrl(item.previewUrl)
    else retained.set(item.historyId, item.previewUrl)
  }
  items.delete(item.localId)
}

export function releaseMetaPreview(historyId: string) {
  const url = retained.get(historyId)
  if (!url) return
  revokeUrl(url)
  retained.delete(historyId)
}

export function resetMetaOptimisticForTests() {
  for (const item of items.values()) revokeUrl(item.previewUrl)
  for (const url of retained.values()) revokeUrl(url)
  items.clear()
  retained.clear()
  buffered.clear()
  observed.clear()
  queues.clear()
  listeners.clear()
  sequence = 0
}
