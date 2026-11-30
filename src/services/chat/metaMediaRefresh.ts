export const META_MEDIA_RENEW_MS = 240_000

const MEDIA_TYPES = new Set(['image', 'video', 'document', 'audio'])

type MediaMessage = {
  id: string
  media?: { type?: string | null; url?: string | null } | null
}

export function pendingMetaMessageIds(messages: MediaMessage[]): string[] {
  return messages
    .filter((message) => {
      const type = message.media?.type
      return typeof type === 'string' && MEDIA_TYPES.has(type) && !message.media?.url
    })
    .map((message) => message.id)
}

export function applyResolvedMediaUrls<T extends MediaMessage>(
  messages: T[],
  urls: Record<string, string>,
  mode: 'fill' | 'renew',
): T[] {
  return messages.map((message) => {
    const url = urls[message.id]
    if (!url || !message.media) return message
    if (message.media.type === 'audio' && message.media.url) return message
    if (mode === 'fill' && message.media.url) return message
    return { ...message, media: { ...message.media, url } }
  })
}
