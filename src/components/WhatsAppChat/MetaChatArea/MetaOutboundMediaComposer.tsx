import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { metaWhatsAppApi } from '../../../services/metaWhatsAppApi'
import {
  beginMetaOptimistic,
  classifyMetaSendFailure,
  enqueueMetaSend,
  retainLocalPreview,
  settleMetaOptimistic,
} from '../../../services/chat/metaOptimisticSend'

const MEDIA_MIME: Record<string, number> = {
  'image/jpeg': 5 * 1024 * 1024,
  'image/png': 5 * 1024 * 1024,
  'video/mp4': 16 * 1024 * 1024,
  'video/3gpp': 16 * 1024 * 1024,
  'application/pdf': 30 * 1024 * 1024,
}

const UNSUPPORTED = 'Este formato não pode ser enviado pela API Oficial. Use JPEG, PNG, MP4, 3GPP ou PDF.'

type Preview = { file: File; url: string | null; operationId: string }

export function MetaOutboundMediaComposer({
  companyId,
  instanceId,
  conversationId,
  sessionAllowed,
  onSent,
  acceptRef,
  clearRef,
}: {
  companyId: string
  instanceId?: string | null
  conversationId: string
  sessionAllowed: boolean
  onSent: () => void
  acceptRef: MutableRefObject<(file: File) => void>
  clearRef: MutableRefObject<() => void>
}) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const optimisticIdRef = useRef<string | null>(null)
  const [uncertain, setUncertain] = useState(false)
  const [canRetryPersistence, setCanRetryPersistence] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const scope = `${companyId}:${instanceId ?? ''}:${conversationId}`

  function clearPreview() {
    setPreview((current) => {
      if (current?.url) URL.revokeObjectURL(current.url)
      return null
    })
    setNotice(null)
    setUncertain(false)
    setCanRetryPersistence(false)
  }

  useEffect(() => {
    optimisticIdRef.current = null
    clearPreview()
  }, [scope])

  useEffect(() => {
    acceptRef.current = (file: File) => {
      const limit = MEDIA_MIME[file.type.toLowerCase()]
      if (!limit || file.size < 1 || file.size > limit) {
        clearPreview()
        setNotice(UNSUPPORTED)
        return
      }
      setNotice(null)
      setUncertain(false)
      setCanRetryPersistence(false)
      const url = file.type.startsWith('image/') || file.type.startsWith('video/') ? URL.createObjectURL(file) : null
      setPreview((current) => {
        if (current?.url) URL.revokeObjectURL(current.url)
        return { file, url, operationId: crypto.randomUUID() }
      })
    }
    clearRef.current = clearPreview
  })

  async function confirm() {
    if (!preview || !instanceId || sendingRef.current || uncertain) return
    const current = preview
    const targetCompanyId = companyId
    const targetInstanceId = instanceId
    const targetConversationId = conversationId
    const kind = current.file.type.startsWith('image/')
      ? 'image'
      : current.file.type.startsWith('video/')
        ? 'video'
        : 'document'
    sendingRef.current = true
    setSending(true)
    setNotice(null)
    const item = optimisticIdRef.current
      ? { localId: optimisticIdRef.current }
      : beginMetaOptimistic({
        companyId: targetCompanyId,
        conversationId: targetConversationId,
        instanceId: targetInstanceId,
        kind,
        content: '',
        previewUrl: retainLocalPreview(current.file),
        filename: current.file.name || 'arquivo',
      })
    optimisticIdRef.current = item.localId
    try {
      await enqueueMetaSend(targetCompanyId, targetConversationId, targetInstanceId, async () => {
        const payload = {
          companyId: targetCompanyId,
          instanceId: targetInstanceId,
          conversationId: targetConversationId,
          operationId: current.operationId,
          mimeType: current.file.type,
          sizeBytes: current.file.size,
          filename: current.file.name || 'arquivo',
        }
        const prepared = await metaWhatsAppApi.presignOutboundMedia(payload)
        if (!prepared.alreadyStored && prepared.upload?.signedUrl && prepared.upload.token) {
          await metaWhatsAppApi.uploadOutboundMediaGrant(
            { signedUrl: prepared.upload.signedUrl, token: prepared.upload.token },
            current.file,
          )
        }
        await metaWhatsAppApi.sendOutboundMedia(payload)
      })
      settleMetaOptimistic(item.localId, { ok: true, wamid: null })
      optimisticIdRef.current = null
      if (`${companyId}:${instanceId ?? ''}:${conversationId}` !== `${targetCompanyId}:${targetInstanceId}:${targetConversationId}`) return
      clearPreview()
      onSent()
    } catch (error) {
      const code = (error as { code?: string; message?: string }).code || (error as { message?: string }).message || ''
      const outcome = classifyMetaSendFailure(code)
      settleMetaOptimistic(item.localId, { ok: false, phase: outcome.phase, notice: outcome.notice })
      if (code === 'operation_unknown' || code === 'operation_in_progress') {
        setUncertain(true)
        setNotice('Não foi possível confirmar o envio. Ele não será reenviado automaticamente.')
      } else if (code === 'persistence_pending') {
        setCanRetryPersistence(true)
        setNotice('A mensagem foi aceita. Use concluir para gravá-la sem enviar de novo.')
      } else if (code === 'unsupported_media' || code === 'object_mismatch') {
        setNotice(UNSUPPORTED)
      } else if (code === 'customer_service_window_closed' || code === 'customer_service_window_unproven') {
        setNotice('A janela de 24 horas não está aberta para este envio.')
      } else {
        setNotice(outcome.notice)
      }
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  return (
    <div data-testid="meta-outbound-media" className="flex flex-col-reverse items-start">
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,video/mp4,video/3gpp,application/pdf"
        className="hidden"
        data-testid="meta-media-input"
        onChange={(event) => {
          const list = event.target.files
          const file = list?.item?.(0) ?? list?.[0] ?? null
          event.target.value = ''
          if (file) acceptRef.current(file)
        }}
      />
      <button
        type="button"
        aria-label="Anexar mídia"
        data-testid="meta-media-attach"
        disabled={!sessionAllowed || !instanceId || sending}
        onClick={() => inputRef.current?.click()}
        className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600 disabled:opacity-50"
      >
        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
        </svg>
      </button>
      {notice && <p role="alert" data-testid="meta-media-notice" className="mb-2 text-xs text-amber-800">{notice}</p>}
      {preview && (
        <div data-testid="meta-media-preview" className="mb-2 rounded-xl border border-slate-200 p-3">
          {preview.url && preview.file.type.startsWith('image/') && <img src={preview.url} alt="" className="mb-2 max-h-40 rounded-lg" />}
          {preview.url && preview.file.type.startsWith('video/') && <video src={preview.url} className="mb-2 max-h-40" controls />}
          {!preview.url && <p className="mb-2 text-sm text-slate-700">{preview.file.name}</p>}
          <div className="flex gap-2">
            <button type="button" aria-label="Cancelar mídia" data-testid="meta-media-cancel" onClick={clearPreview} className="rounded-xl border px-3 py-2 text-sm">
              Cancelar
            </button>
            <button
              type="button"
              aria-label={canRetryPersistence ? 'Concluir envio' : 'Enviar mídia'}
              data-testid="meta-media-confirm"
              disabled={!sessionAllowed || sending || uncertain}
              onClick={() => { void confirm() }}
              className="rounded-xl bg-blue-500 px-3 py-2 text-sm text-white disabled:opacity-50"
            >
              {canRetryPersistence ? 'Concluir' : 'Enviar mídia'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
