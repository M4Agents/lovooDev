import type { ChatMessage } from '../../types/whatsapp-chat'

export type MetaDeliveryState = NonNullable<ChatMessage['meta_delivery_status']>

const RANK: Record<MetaDeliveryState, number> = {
  pending: 0,
  accepted: 1,
  sent: 2,
  failed: 3,
  delivered: 4,
  read: 5,
}

export function metaDeliveryState(status: string | null | undefined): MetaDeliveryState {
  if (
    status === 'pending'
    || status === 'accepted'
    || status === 'sent'
    || status === 'delivered'
    || status === 'read'
    || status === 'failed'
  ) {
    return status
  }
  return 'pending'
}

export function chatStatusForMeta(state: MetaDeliveryState): ChatMessage['status'] {
  if (state === 'failed') return 'failed'
  if (state === 'read') return 'read'
  if (state === 'delivered') return 'delivered'
  if (state === 'sent') return 'sent'
  return 'sending'
}

export function preferMetaDelivery(
  current: MetaDeliveryState | undefined,
  incoming: MetaDeliveryState | undefined,
): MetaDeliveryState | undefined {
  if (!current) return incoming
  if (!incoming) return current
  return RANK[incoming] >= RANK[current] ? incoming : current
}

export function metaDeliveryMark(state: MetaDeliveryState): {
  ticks: 0 | 1 | 2
  tone: 'clock' | 'gray' | 'blue' | 'failed'
  label: string
} {
  if (state === 'pending') return { ticks: 0, tone: 'clock', label: 'Aguardando envio' }
  if (state === 'accepted') return { ticks: 0, tone: 'clock', label: 'Mensagem aceita pela Meta' }
  if (state === 'sent') return { ticks: 1, tone: 'gray', label: 'Enviada' }
  if (state === 'delivered') return { ticks: 2, tone: 'gray', label: 'Entregue' }
  if (state === 'read') return { ticks: 2, tone: 'blue', label: 'Lida' }
  return { ticks: 0, tone: 'failed', label: 'Falha no envio' }
}
