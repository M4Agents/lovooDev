const UAZAPI_BASE = 'https://lovoo.uazapi.com'

export function formatPhoneForUazapi(phone) {
  const clean = String(phone ?? '').replace(/[^0-9]/g, '')
  if (clean.startsWith('55')) return clean
  if (/^(11|21|31|41|51|61|71|81|91)/.test(clean)) return `55${clean}`
  return `5511${clean}`
}

function fileNameFromMediaUrl(url) {
  try {
    const name = new URL(url).pathname.split('/').pop()
    return name || 'arquivo'
  } catch {
    return 'arquivo'
  }
}

export function providerMessageId(body) {
  const value = body?.messageid ?? body?.messageId
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length < 1 || trimmed.length > 200) return null
  if (/[\s\u0000-\u001f]/.test(trimmed)) return null
  return trimmed
}

export function buildUazapiRequest(message, phone, replyId) {
  const text = message.message_type === 'text'
  return {
    endpoint: text ? `${UAZAPI_BASE}/send/text` : `${UAZAPI_BASE}/send/media`,
    payload: text
      ? {
          number: phone,
          text: message.content,
          delay: 1000,
          linkPreview: true,
          ...(replyId ? { replyid: replyId } : {}),
        }
      : {
          number: phone,
          type: message.message_type,
          file: message.media_url,
          text: message.content || '',
          delay: 1000,
          ...(replyId ? { replyid: replyId } : {}),
          ...(message.message_type === 'document' && message.media_url
            ? { docName: fileNameFromMediaUrl(message.media_url) }
            : {}),
        },
  }
}

export { UAZAPI_BASE }
