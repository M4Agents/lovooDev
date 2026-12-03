// =============================================================================
// Compositor de áudio Meta — gravação MP4 AAC-LC e envio idempotente.
// Reutiliza useAudioRecorder e AudioPreviewBar. Sem Uazapi, Graph ou S3 no UI.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import { type ChatDropBridge } from '../chatDropBridge'
import { fileFromLibraryPayload } from '../libraryDropFile'
import { Mic } from 'lucide-react'
import { useAudioRecorder } from '../../../hooks/useAudioRecorder'
import { AudioPreviewBar } from '../ChatArea/AudioPreviewBar'
import {
  META_AUDIO_DIAGNOSTIC_MAX_SECONDS,
  selectSupportedMp4MimeType,
} from '../../../utils/metaAudioRecorderDiagnostic'
import { readDiagnosticBlobBytes } from '../../../utils/metaOutboundAudioValidation'
import {
  classifyMetaOutboundAudioSend,
  freezeOutboundAudioFile,
  messageForMetaAudioSend,
  mintOutboundAudioOperationId,
  type MetaAudioSendUiKind,
  validateOutboundAudioBytesForSend,
} from '../../../utils/metaOutboundAudioSend'
import {
  metaWhatsAppApi,
  MetaOutboundAudioSendError,
} from '../../../services/metaWhatsAppApi'
import {
  beginMetaOptimistic,
  enqueueMetaSend,
  retainLocalPreview,
  settleMetaOptimistic,
} from '../../../services/chat/metaOptimisticSend'

export type MetaOutboundAudioPhase =
  | 'idle'
  | 'recording'
  | 'preview'
  | 'sending'
  | 'not_enabled'
  | 'recoverable'
  | 'blocked'
  | 'error'

export interface MetaOutboundAudioComposerProps {
  companyId: string
  instanceId: string | undefined
  conversationId: string
  sessionAllowed?: boolean
  onSent: () => void
  dropBridgeRef?: MutableRefObject<ChatDropBridge | null>
  onForeignFile?: (file: File) => void
  onForeignClear?: () => void
}

function micErrorMessage(code: string | null): string | null {
  if (code === 'permission_denied') {
    return 'Permissão de microfone negada. Autorize o microfone neste navegador.'
  }
  if (code === 'unavailable') return 'Nenhum microfone foi encontrado neste dispositivo.'
  if (code === 'unknown') return 'Não foi possível iniciar a gravação de áudio.'
  return null
}

function recorderErrorMessage(code: string | null): string | null {
  if (code === 'unsupported_mime') {
    return 'Este navegador não grava MP4 AAC-LC. O envio de áudio permanece indisponível.'
  }
  if (code === 'start_failed') return 'Falha ao iniciar a gravação.'
  if (code === 'stop_failed') return 'Falha ao encerrar a gravação.'
  return null
}

export function MetaOutboundAudioComposer({
  companyId,
  instanceId,
  conversationId,
  sessionAllowed = true,
  onSent,
  dropBridgeRef,
  onForeignFile,
  onForeignClear,
}: MetaOutboundAudioComposerProps) {
  const {
    isRecording,
    recordingSeconds,
    audioBlobPreview,
    audioPreviewUrl,
    previewDurationSeconds,
    micError,
    recorderError,
    startRecording,
    stopRecording,
    cancelRecording,
    clearPreview,
    adoptPreview,
  } = useAudioRecorder()

  const [phase, setPhase] = useState<MetaOutboundAudioPhase>('idle')
  const [statusKind, setStatusKind] = useState<MetaAudioSendUiKind | null>(null)
  const [statusCode, setStatusCode] = useState<string | null>(null)
  const [eligible, setEligible] = useState(false)
  const mp4Mime = selectSupportedMp4MimeType()
  const canUseMic = Boolean(mp4Mime) && Boolean(instanceId) && sessionAllowed

  useEffect(() => {
    if (sessionAllowed || !isRecording) return
    stopRecording()
  }, [isRecording, sessionAllowed, stopRecording])

  const sendingRef = useRef(false)
  const optimisticIdRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  const scopeRef = useRef({ companyId, instanceId, conversationId })
  scopeRef.current = { companyId, instanceId, conversationId }
  const operationIdRef = useRef<string | null>(null)
  const frozenFileRef = useRef<File | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const resetDraft = useCallback(() => {
    operationIdRef.current = null
    frozenFileRef.current = null
    setEligible(false)
    setStatusKind(null)
    setStatusCode(null)
    setPhase('idle')
    cancelRecording()
    clearPreview()
  }, [cancelRecording, clearPreview])

  useEffect(() => {
    resetDraft()
  }, [companyId, instanceId, conversationId, resetDraft])

  const resetRef = useRef(resetDraft)
  resetRef.current = resetDraft
  const adoptRef = useRef(adoptPreview)
  adoptRef.current = adoptPreview
  const foreignFileRef = useRef(onForeignFile)
  const foreignClearRef = useRef(onForeignClear)
  foreignFileRef.current = onForeignFile
  foreignClearRef.current = onForeignClear
  useEffect(() => {
    if (!dropBridgeRef) return
    const bridge: ChatDropBridge = {
      acceptTransfer: (dataTransfer) => {
        const libraryPayload = dataTransfer.getData('mediaFile')
        if (libraryPayload) {
          void fileFromLibraryPayload(libraryPayload)
            .then((file) => foreignFileRef.current?.(file))
            .catch(() => {})
          return
        }
        const file = dataTransfer.files?.item(0) ?? null
        if (!file) return
        if (file.type.toLowerCase().startsWith('audio/')) {
          adoptRef.current(file)
          return
        }
        foreignFileRef.current?.(file)
      },
      clearPending: () => {
        resetRef.current()
        foreignClearRef.current?.()
      },
    }
    dropBridgeRef.current = bridge
    return () => {
      if (dropBridgeRef.current === bridge) dropBridgeRef.current = null
    }
  }, [dropBridgeRef])

  useEffect(() => {
    if (isRecording && recordingSeconds >= META_AUDIO_DIAGNOSTIC_MAX_SECONDS) {
      stopRecording()
    }
  }, [isRecording, recordingSeconds, stopRecording])

  useEffect(() => {
    if (isRecording) {
      setPhase('recording')
      setStatusKind(null)
      setStatusCode(null)
    }
  }, [isRecording])

  useEffect(() => {
    if (!audioBlobPreview) {
      setEligible(false)
      return
    }
    if (frozenFileRef.current) {
      setEligible(true)
      return
    }
    let cancelled = false
    void (async () => {
      const buffer = await readDiagnosticBlobBytes(audioBlobPreview)
      if (cancelled || !mountedRef.current) return
      if (!buffer) {
        setEligible(false)
        setPhase('error')
        setStatusKind('error')
        setStatusCode('invalid_audio')
        return
      }
      const { remuxMetaOutboundAudioToProgressiveMp4 } = await import(
        '../../../utils/metaOutboundAudioRemux'
      )
      if (cancelled || !mountedRef.current) return
      const remuxed = await remuxMetaOutboundAudioToProgressiveMp4(new Uint8Array(buffer))
      if (cancelled || !mountedRef.current) return
      if (!remuxed.ok) {
        setEligible(false)
        setPhase('error')
        setStatusKind('error')
        setStatusCode(remuxed.code)
        return
      }
      const validation = validateOutboundAudioBytesForSend(remuxed.bytes)
      if (cancelled || !mountedRef.current) return
      if (!validation.ok) {
        setEligible(false)
        setPhase('error')
        setStatusKind('error')
        setStatusCode(validation.code)
        return
      }
      if (!operationIdRef.current) {
        operationIdRef.current = mintOutboundAudioOperationId()
      }
      if (!frozenFileRef.current) {
        frozenFileRef.current = freezeOutboundAudioFile(remuxed.bytes)
      }
      setEligible(true)
      setPhase((current) => (
        current === 'sending'
        || current === 'recoverable'
        || current === 'blocked'
        || current === 'not_enabled'
          ? current
          : 'preview'
      ))
    })()
    return () => { cancelled = true }
  }, [audioBlobPreview])

  const submit = useCallback(async () => {
    if (!sessionAllowed || sendingRef.current || !instanceId) return
    const operationId = operationIdRef.current
    const audio = frozenFileRef.current
    if (!operationId || !audio || !eligible) return

    const targetCompanyId = companyId
    const targetInstanceId = instanceId
    const targetConversationId = conversationId
    sendingRef.current = true
    setPhase('sending')
    setStatusKind(null)
    setStatusCode(null)
    const item = optimisticIdRef.current
      ? { localId: optimisticIdRef.current }
      : beginMetaOptimistic({
        companyId: targetCompanyId,
        conversationId: targetConversationId,
        instanceId: targetInstanceId,
        kind: 'audio',
        content: '',
        previewUrl: retainLocalPreview(audio),
        filename: audio.name || 'audio.m4a',
      })
    optimisticIdRef.current = item.localId
    let accepted = false

    try {
      await enqueueMetaSend(targetCompanyId, targetConversationId, targetInstanceId, async () => {
        await metaWhatsAppApi.sendAudio({
          companyId: targetCompanyId,
          instanceId: targetInstanceId,
          conversationId: targetConversationId,
          operationId,
          audio,
        })
      })
      settleMetaOptimistic(item.localId, { ok: true, wamid: null })
      accepted = true
    } catch (err) {
      const status = err instanceof MetaOutboundAudioSendError ? err.status : 0
      const code = err instanceof MetaOutboundAudioSendError ? err.code : 'network_error'
      const classified = classifyMetaOutboundAudioSend(status, code)
      const failed = classified.kind === 'error' || classified.kind === 'not_enabled'
      settleMetaOptimistic(item.localId, {
        ok: false,
        phase: failed ? 'failed' : 'uncertain',
        notice: messageForMetaAudioSend(classified.kind, classified.code),
      })
      if (!mountedRef.current) return
      setStatusKind(classified.kind)
      setStatusCode(classified.code)
      if (classified.kind === 'blocked') setPhase('blocked')
      else if (classified.kind === 'not_enabled') setPhase('not_enabled')
      else if (classified.kind === 'recoverable') setPhase('recoverable')
      else setPhase('error')
    } finally {
      sendingRef.current = false
    }
    if (!accepted || !mountedRef.current) return
    if (
      scopeRef.current.conversationId !== targetConversationId
      || scopeRef.current.instanceId !== targetInstanceId
      || scopeRef.current.companyId !== targetCompanyId
    ) return
    optimisticIdRef.current = null
    resetDraft()
    onSent()
  }, [companyId, conversationId, eligible, instanceId, onSent, resetDraft, sessionAllowed])

  const handleMic = useCallback(async () => {
    if (!canUseMic || sendingRef.current) return
    if (isRecording) {
      stopRecording()
      return
    }
    if (audioBlobPreview || phase === 'recoverable' || phase === 'blocked' || phase === 'not_enabled') return
    await startRecording({ mimeType: mp4Mime! })
  }, [audioBlobPreview, canUseMic, isRecording, mp4Mime, phase, startRecording, stopRecording])

  const handleCancelPreview = useCallback(() => {
    if (phase === 'sending' || phase === 'recoverable' || phase === 'blocked') return
    resetDraft()
  }, [phase, resetDraft])

  const remaining = Math.max(0, META_AUDIO_DIAGNOSTIC_MAX_SECONDS - recordingSeconds)
  const permissionText = micErrorMessage(micError)
  const recorderText = recorderErrorMessage(recorderError)
  const statusText = statusKind && statusCode
    ? messageForMetaAudioSend(statusKind, statusCode)
    : recorderText || permissionText
  const showSend = eligible && (
    phase === 'preview' || phase === 'error' || phase === 'sending' || phase === 'not_enabled'
  )
  const showRecover = phase === 'recoverable'
  const lockCancel = phase === 'sending' || phase === 'recoverable' || phase === 'blocked'
  const statusClass =
    statusKind === 'not_enabled' ? 'text-amber-700'
      : statusKind === 'recoverable' ? 'text-amber-800'
        : statusKind === 'blocked' ? 'text-slate-700'
          : 'text-red-600'

  return (
    <div data-testid="meta-outbound-audio-root" data-phase={phase} className="flex flex-col-reverse items-start">
      {!mp4Mime && (
        <p data-testid="meta-outbound-audio-unavailable" className="order-1 basis-full text-[11px] text-slate-500 mb-2">
          Áudio indisponível neste navegador. É necessário gravar em MP4 AAC-LC.
        </p>
      )}

      {phase === 'sending' && (
        <p data-testid="meta-outbound-audio-sending" className="order-1 basis-full text-xs text-slate-600 mb-2 leading-relaxed">
          Enviando áudio...
        </p>
      )}

      {statusText && (
        <p
          role="alert"
          data-testid="meta-outbound-audio-error"
          data-kind={statusKind ?? 'local'}
          data-code={statusCode ?? undefined}
          className={`order-1 basis-full text-xs mb-2 leading-relaxed ${statusClass}`}
        >
          {statusText}
        </p>
      )}

      {isRecording && (
        <div
          data-testid="meta-outbound-audio-recording"
          className="order-1 basis-full flex items-center gap-2 mb-2 text-sm text-red-700"
        >
          <span className="inline-block h-2 w-2 rounded-full bg-red-500 animate-pulse" />
          <span>Gravando {recordingSeconds}s (restam {remaining}s)</span>
          <button type="button" onClick={stopRecording} className="rounded-lg border border-red-200 px-2 py-1 text-xs">
            Encerrar
          </button>
          <button
            type="button"
            onClick={resetDraft}
            className="rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-600"
          >
            Cancelar
          </button>
        </div>
      )}

      {audioBlobPreview && audioPreviewUrl && (
        <div data-testid="meta-outbound-audio-preview" className="order-1 basis-full">
          <AudioPreviewBar
            audioUrl={audioPreviewUrl}
            durationSeconds={previewDurationSeconds}
            isSending={phase === 'sending'}
            showSendButton={showSend}
            allowCancel={!lockCancel}
            onCancel={handleCancelPreview}
            onSend={showSend && sessionAllowed ? () => void submit() : undefined}
          />
          {showRecover && (
            <button
              type="button"
              data-testid="meta-outbound-audio-recover"
              disabled={!sessionAllowed}
              onClick={() => { if (sessionAllowed) void submit() }}
              className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Recuperar envio
            </button>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={() => void handleMic()}
        disabled={!canUseMic || !!audioBlobPreview || phase === 'sending' || phase === 'recoverable' || phase === 'blocked' || phase === 'not_enabled'}
        data-testid="meta-outbound-audio-mic"
        data-session-allowed={sessionAllowed ? 'true' : 'false'}
        aria-label={isRecording ? 'Encerrar gravação' : 'Gravar áudio'}
        className={`rounded-lg p-2 disabled:cursor-not-allowed disabled:opacity-50 ${
          isRecording
            ? 'bg-red-50 text-red-600'
            : 'text-gray-400 hover:bg-gray-100 hover:text-gray-600'
        }`}
      >
        <Mic className="h-5 w-5" aria-hidden="true" />
      </button>
    </div>
  )
}
