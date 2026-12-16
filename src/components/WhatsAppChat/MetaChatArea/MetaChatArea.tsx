// =============================================================================
// MetaChatArea — MVP3D + MVP4A
//
// Área de mensagens Meta WhatsApp com composer de texto e templates.
//
// Responsabilidade:
//   - Exibir header da conversa (contact_name / wa_id / status)
//   - Listar mensagens em ordem cronológica recebida do hook
//   - Distinguir inbound / outbound via estilo + data-direction
//   - Estados: loading, error (+ retry), empty, mensagens
//   - Scroll para o final ao carregar mensagens
//   - Composer de texto: envio por botão ou Enter
//   - Botão Template → abre MetaTemplatePicker → envia template textual
//
// Fora do escopo:
//   - LeadPanel, sugestões de IA
//   - Paginação histórica
//   - Envio de imagem/documento de sessão (áudio de sessão: compositor MP4 AAC-LC)
//
// Isolamento (invariantes de segurança):
//   - Zero wa_id/to usado para envio — destinatário resolvido pelo backend
//   - Zero imports Uazapi
//   - Zero acesso Supabase
//   - A bolha imediata fica no histórico visível, não nesta lista
//   - Zero console.log / secrets
//
// Anti-stale (mutation):
//   - sendGenRef: incrementado ao trocar conversationId
//   - Resultado de envio antigo não contamina conversa nova
//   - mountedRef: evita setState após unmount
// =============================================================================

import { useState, useRef, useEffect, useLayoutEffect, useCallback, type ButtonHTMLAttributes, type DragEvent, type MutableRefObject } from 'react'
import { AlertCircle, Check, CheckCheck, Clock } from 'lucide-react'
import data from '@emoji-mart/data'
// @ts-ignore - tipos de emoji-mart podem não estar instalados
import Picker from '@emoji-mart/react'
import { useMetaChatMessages }  from '../../../hooks/chat/useMetaChatMessages'
import { useMetaSendFailureHint } from './MetaSendFailureHint'
import { metaWhatsAppApi }      from '../../../services/metaWhatsAppApi'
import { META_WINDOW_CLOSED_NOTICE } from '../../../services/chat/metaWindowNotice'
import {
  beginMetaOptimistic,
  classifyMetaSendFailure,
  enqueueMetaSend,
  settleMetaOptimistic,
} from '../../../services/chat/metaOptimisticSend'
import { MetaTemplatePicker }   from './MetaTemplatePicker'
import { MetaOutboundAudioComposer } from './MetaOutboundAudioComposer'
import { MetaOutboundMediaComposer } from './MetaOutboundMediaComposer'
import { dragHasPayload, type ChatDropBridge } from '../chatDropBridge'
import {
  displayedCustomerServiceWindow,
  UNKNOWN_CUSTOMER_SERVICE_WINDOW,
} from '../../../utils/customerServiceWindow'
import {
  buildHistoricalTelHref,
  isSafeHistoricalHref,
} from '../../../utils/historicalTemplateButtons'
import type {
  MetaChatConversation,
  MetaChatMessage,
  MetaDeliveryStatus,
  MetaHistoricalTemplateButton,
  MetaMessageMedia,
  MetaWhatsAppTemplate,
  MetaTemplateParameterValues,
} from '../../../types/meta-whatsapp'
import type { ChatMessage } from '../../../types/whatsapp-chat'

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Formata timestamp ISO para HH:mm local.
 * Retorna string vazia se o valor for nulo, indefinido ou inválido.
 * Exportada para permitir teste unitário direto sem renderização.
 */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return ''
  try {
    const d = new Date(iso)
    if (isNaN(d.getTime())) return ''
    return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

/**
 * Formata tamanho de arquivo em bytes para exibição legível.
 * Exportada para permitir teste unitário direto.
 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024)            return `${bytes} B`
  if (bytes < 1024 * 1024)     return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Gera iniciais para avatar local — sem fetch de imagem. */
function getInitials(name: string | null | undefined, fallback: string): string {
  const src = (name || fallback).trim()
  if (!src) return '?'
  const parts = src.split(/\s+/)
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
  return src.substring(0, 2).toUpperCase()
}

/**
 * Mapeia erros do backend para mensagens seguras ao usuário.
 * Nunca expõe token, wa_id, stack ou payload bruto.
 */
// =============================================================================
// MVP4B.4D.2C — parsePickerId
// Valida e parseia picker_id opaco ('cml:<uuid>' | 'lmu:<uuid>').
// Fail-closed: retorna null para qualquer formato inválido.
// =============================================================================

const PICKER_ID_RE = /^(cml|lmu):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

function parsePickerId(pickerId: string): { source: 'cml' | 'lmu'; uuid: string } | null {
  const m = PICKER_ID_RE.exec(pickerId)
  if (!m) return null
  return { source: m[1].toLowerCase() as 'cml' | 'lmu', uuid: m[2].toLowerCase() }
}

// =============================================================================

function getSendErrorMessage(error: unknown): string {
  const code = error instanceof Error ? error.message : ''
  switch (code) {
    // ── Texto ──────────────────────────────────────────────────────────────────
    case 'conversation_not_found':
      return 'Conversa não encontrada. Atualize a lista e tente novamente.'
    case 'instance_not_found':
      return 'Instância não encontrada.'
    case 'instance_not_connected':
      return 'A instância não está conectada.'
    case 'invalid_request':
      return 'Mensagem inválida. Verifique o conteúdo.'
    case 'invalid_message':
      return 'Mensagem não aceita pelo provedor.'
    case 'credential_unavailable':
      return 'Erro de configuração da instância. Contate o suporte.'
    case 'internal_error':
      return 'Erro interno ao enviar a mensagem.'
    // ── Template (MVP4A) ───────────────────────────────────────────────────────
    case 'template_not_found':
      return 'Template não encontrado. Verifique se o template foi aprovado no Meta.'
    case 'template_language_not_found':
      return 'Idioma do template não disponível. Verifique as configurações do template.'
    case 'template_unsupported':
      return 'Este template contém formatos não suportados (mídia, botões, etc.).'
    case 'template_params_mismatch':
      return 'Os parâmetros fornecidos não correspondem ao template. Verifique os campos.'
    // ── Media template (MVP4B) ─────────────────────────────────────────────────
    case 'media_header_required':
      return 'Este template requer uma mídia de cabeçalho. Selecione uma imagem, vídeo ou documento.'
    case 'media_header_unexpected':
      return 'Este template não aceita mídia de cabeçalho.'
    case 'media_asset_not_found':
      return 'Mídia não encontrada. Ela pode ter sido removida da biblioteca.'
    case 'media_asset_too_large':
      return 'O arquivo é grande demais para ser enviado por este template.'
    case 'media_asset_type_unknown':
      return 'Não foi possível identificar o tipo do arquivo de mídia.'
    case 'media_asset_type_unsupported':
      return 'Formato de arquivo não suportado pelo Meta WhatsApp.'
    case 'media_asset_type_mismatch':
      return 'O arquivo selecionado não corresponde ao tipo de mídia do template.'
    case 'media_provider_unavailable':
      return 'Serviço de mídia temporariamente indisponível. Tente novamente.'
    // ── Import LMU→CML (MVP4B.4D.2C) ──────────────────────────────────────────
    case 'source_not_found':
      return 'Mídia não encontrada. Pode ter sido removida da conversa de origem.'
    case 'source_file_not_found':
      return 'Arquivo de origem indisponível no momento.'
    case 'media_too_large':
      return 'O arquivo excede o limite de tamanho permitido.'
    case 'media_type_unknown':
      return 'Não foi possível identificar o formato do arquivo.'
    case 'media_type_unsupported':
      return 'Formato de arquivo não suportado para envio.'
    case 'media_type_mismatch':
      return 'O tipo do arquivo é incompatível com o template selecionado.'
    case 'source_unavailable':
      return 'Arquivo temporariamente indisponível. Tente novamente.'
    case 'conflict_error':
      return 'Erro de sincronização. Tente novamente em instantes.'
    // ── Compartilhados ─────────────────────────────────────────────────────────
    case 'provider_unavailable':
      return 'Serviço temporariamente indisponível. Tente novamente.'
    case 'provider_error':
      return 'Não foi possível enviar a mensagem. Se a conversa estiver fora do prazo de 24h, é necessário usar um template aprovado.'
    case 'customer_service_window_closed':
    case '131047':
      return META_WINDOW_CLOSED_NOTICE
    case 'customer_service_window_unproven':
      return 'Não há uma mensagem recente do cliente para liberar texto ou áudio. Use um template aprovado.'
    default:
      return 'Não foi possível enviar a mensagem.'
  }
}

// ⚠ Mensagem especial: Graph pode já ter entregue a mensagem.
// Não limpar texto. Não chamar refresh. Não fazer retry automático.
function outcomeForSend(err: unknown): { phase: 'failed' | 'uncertain'; notice: string } {
  const code = err instanceof Error ? err.message : ''
  const outcome = classifyMetaSendFailure(code)
  if (code === 'send_persistence_failed') {
    return { phase: 'uncertain', notice: SEND_PERSISTENCE_FAILED_MSG }
  }
  if (outcome.phase === 'failed') return { phase: 'failed', notice: getSendErrorMessage(err) }
  return outcome
}

const SEND_PERSISTENCE_FAILED_MSG =
  'Mensagem possivelmente enviada, mas houve falha ao registrar o envio. ' +
  'Verifique a conversa antes de tentar novamente.'

// ── Props ─────────────────────────────────────────────────────────────────────

export interface MetaChatAreaProps {
  companyId:      string
  conversationId: string
  conversation:   MetaChatConversation | undefined
  composerOnly?:  boolean
  dropBridgeRef?: MutableRefObject<ChatDropBridge | null>
  replyQuote?: ChatMessage | null
  onReplyQuoteChange?: (message: ChatMessage | null) => void
  onOutboundSent?: () => void
}

// ── Header ────────────────────────────────────────────────────────────────────

interface MetaChatHeaderProps {
  conversation: MetaChatConversation | undefined
}

function MetaChatHeader({ conversation }: MetaChatHeaderProps) {
  const displayName = conversation?.contact_name || conversation?.wa_id || '—'
  const waId        = conversation?.wa_id ?? ''
  const status      = conversation?.status
  const initials    = getInitials(conversation?.contact_name, conversation?.wa_id ?? '?')

  return (
    <div className="flex items-center gap-3 px-4 py-3 bg-white border-b border-slate-200/60 shadow-sm flex-shrink-0">
      <div className="h-10 w-10 rounded-full bg-gradient-to-br from-blue-400 to-blue-600 flex items-center justify-center flex-shrink-0">
        <span className="text-white text-sm font-semibold select-none">{initials}</span>
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-semibold text-slate-800 truncate leading-tight">{displayName}</p>
        {waId && waId !== displayName && (
          <p className="text-xs text-slate-500 truncate">{waId}</p>
        )}
      </div>
      {status && (
        <span
          data-status={status}
          className={`text-xs font-medium px-2 py-0.5 rounded-full flex-shrink-0 ${
            status === 'active' ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-600'
          }`}
        >
          {status}
        </span>
      )}
    </div>
  )
}

// ── Message bubble ────────────────────────────────────────────────────────────

function HistoricalTemplateButtons({
  buttons,
  inbound,
}: {
  buttons: MetaHistoricalTemplateButton[] | null
  inbound: boolean
}) {
  if (!buttons || buttons.length === 0) return null

  const ordered = [...buttons].sort((a, b) => a.index - b.index)
  const visible = ordered.filter((button) =>
    button.type === 'QUICK_REPLY' ||
    button.type === 'COPY_CODE' ||
    (button.type === 'URL' && isSafeHistoricalHref(button.href)) ||
    (button.type === 'PHONE_NUMBER' && buildHistoricalTelHref(button.phone_number) != null),
  )
  if (visible.length === 0) return null

  const chipClass = inbound
    ? 'border-slate-200 bg-slate-50 text-slate-700'
    : 'border-white/30 bg-white/15 text-white'
  const linkClass = inbound
    ? 'border-slate-200 bg-white text-blue-700 underline'
    : 'border-white/40 bg-white/20 text-white underline'

  return (
    <div data-testid="hist-template-buttons" className="mt-2 flex flex-wrap gap-1.5">
      {visible.map((button, pos) => {
        const key = `hist-${button.type}-${button.index}-${pos}`
        if (button.type === 'QUICK_REPLY') {
          return (
            <span
              key={key}
              data-testid={`hist-qr-${button.index}`}
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs cursor-default ${chipClass}`}
            >
              {button.text}
            </span>
          )
        }
        if (button.type === 'COPY_CODE') {
          return (
            <span
              key={key}
              data-testid={`hist-copy-${button.index}`}
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs cursor-default ${chipClass}`}
            >
              {button.text}
            </span>
          )
        }
        if (button.type === 'PHONE_NUMBER') {
          const telHref = buildHistoricalTelHref(button.phone_number)
          if (!telHref) return null
          return (
            <a
              key={key}
              data-testid={`hist-phone-${button.index}`}
              href={telHref}
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs ${linkClass}`}
            >
              {button.text}
            </a>
          )
        }
        return (
          <a
            key={key}
            data-testid={`hist-url-${button.index}`}
            href={button.href}
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs ${linkClass}`}
          >
            {button.text}
          </a>
        )
      })}
    </div>
  )
}

const DELIVERY_STATUS_LABEL: Record<MetaDeliveryStatus, string> = {
  accepted:  'Mensagem aceita',
  sent:      'Mensagem enviada',
  delivered: 'Mensagem entregue',
  read:      'Mensagem lida',
  failed:    'Falha no envio',
}

function DeliveryTicks({
  status,
  failureButton,
}: {
  status: MetaDeliveryStatus | null | undefined
  failureButton?: ButtonHTMLAttributes<HTMLButtonElement> | null
}) {
  if (status == null) return null

  const label = DELIVERY_STATUS_LABEL[status]
  const iconClass = 'w-3 h-3 flex-shrink-0'

  if (status === 'failed') {
    return (
      <button
        type="button"
        data-testid="meta-delivery-status"
        data-status="failed"
        {...failureButton}
      >
        <AlertCircle className={`${iconClass} text-red-200`} aria-hidden="true" />
      </button>
    )
  }

  const icon =
    status === 'accepted'  ? <Clock className={`${iconClass} text-blue-100/80`} aria-hidden="true" /> :
    status === 'sent'      ? <Check className={`${iconClass} text-blue-100`} aria-hidden="true" /> :
    status === 'delivered' ? <CheckCheck className={`${iconClass} text-blue-100`} aria-hidden="true" /> :
    <CheckCheck className={`${iconClass} text-white`} aria-hidden="true" />

  const tickCount =
    status === 'sent' ? '1' :
    status === 'delivered' || status === 'read' ? '2' :
    undefined

  return (
    <span
      data-testid="meta-delivery-status"
      data-status={status}
      data-tick-count={tickCount}
      role="img"
      aria-label={label}
      title={label}
      className="inline-flex items-center"
    >
      {icon}
    </span>
  )
}

interface MetaMessageBubbleProps {
  message: MetaChatMessage
}

interface MetaInboundAudioPlayerProps {
  media: MetaMessageMedia
}

function MetaInboundAudioPlayer({ media }: MetaInboundAudioPlayerProps) {
  const [playbackFailed, setPlaybackFailed] = useState(false)
  const url = media.url
  if (!url) return null

  return (
    <div className="mb-2">
      {!playbackFailed ? (
        <audio
          data-testid="msg-media-audio"
          src={url}
          controls
          preload="metadata"
          className="w-full min-w-[200px]"
          onError={() => setPlaybackFailed(true)}
        />
      ) : (
        <p
          data-testid="msg-media-audio-unsupported"
          className="text-xs italic opacity-70 mb-1"
        >
          Este formato de áudio não pode ser reproduzido neste navegador.
        </p>
      )}
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="msg-media-audio-link"
        className="mt-1 flex items-center gap-2 text-xs underline underline-offset-2 opacity-80 hover:opacity-100"
      >
        {media.filename ?? 'Abrir arquivo de áudio'}
      </a>
    </div>
  )
}

function MetaMessageBubble({ message }: MetaMessageBubbleProps) {
  const isInbound = message.direction === 'inbound'
  const time      = formatTime(message.provider_timestamp ?? message.created_at)
  // message_type='template': renderiza body persistido — sem reinterpolação.
  // MVP4B.6C: exibe mídia de header (IMAGE/VIDEO/DOCUMENT) acima do body.
  // INBOUND-DOC-C2: document inbound com media.type='document' também é renderizável.
  // INBOUND-IMG: image inbound somente com media.type='image' e URL válida.
  // INBOUND-VID: video inbound somente com media.type='video' e URL válida.
  // INBOUND-AUD: audio inbound somente com media.type='audio' e URL válida.
  // Tipos desconhecidos continuam "Mensagem não suportada".
  const isInboundImageType =
    message.message_type === 'image' && message.media?.type === 'image'
  const isInboundVideoType =
    message.message_type === 'video' && message.media?.type === 'video'
  const isInboundAudioType =
    message.message_type === 'audio' && message.media?.type === 'audio'
  const isInboundImage = isInboundImageType && Boolean(message.media?.url)
  const isInboundVideo = isInboundVideoType && Boolean(message.media?.url)
  const isInboundAudio = isInboundAudioType && Boolean(message.media?.url)
  const isRenderable =
    message.message_type === 'text'     ||
    message.message_type === 'template' ||
    (message.message_type === 'document' && message.media?.type === 'document') ||
    isInboundImageType ||
    isInboundVideoType ||
    isInboundAudioType

  // Fail-closed: image/video/audio sem URL, sem media, ou media.type divergente → hasMedia = false.
  const hasMedia =
    (message.message_type === 'template' && message.media != null) ||
    (message.message_type === 'document' && message.media?.type === 'document') ||
    isInboundImage ||
    isInboundVideo ||
    isInboundAudio
  const mediaType = hasMedia ? message.media!.type : null
  const failed = !isInbound && message.delivery_status === 'failed'
  const failureHint = useMetaSendFailureHint(failed, message.failure_code)

  return (
    <div
      ref={failureHint.anchorRef}
      data-direction={message.direction}
      className={`flex mb-2 ${isInbound ? 'justify-start' : 'justify-end'}`}
      {...failureHint.bubbleHandlers}
    >
      <div
        className={`max-w-[75%] rounded-2xl px-3 py-2 shadow-sm ${
          isInbound
            ? 'bg-white text-slate-800 rounded-tl-sm border border-slate-200/60'
            : 'bg-blue-500 text-white rounded-tr-sm'
        }`}
      >
        {/* ── IMAGE header ──────────────────────────────────────────────────── */}
        {hasMedia && mediaType === 'image' && message.media!.url && (
          <div className="mb-2 -mx-3 -mt-2 rounded-t-2xl overflow-hidden">
            <img
              data-testid="msg-media-image"
              src={message.media!.url}
              alt={message.media!.filename ?? 'Imagem'}
              className="w-full max-h-48 object-contain bg-black/5"
              onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}
            />
          </div>
        )}

        {/* ── VIDEO header ──────────────────────────────────────────────────── */}
        {hasMedia && mediaType === 'video' && message.media!.url && (
          <div className="mb-2 -mx-3 -mt-2 rounded-t-2xl overflow-hidden">
            <video
              data-testid="msg-media-video"
              src={message.media!.url}
              controls
              preload="metadata"
              className="w-full max-h-48 bg-black/80"
            />
          </div>
        )}

        {/* ── AUDIO inbound ─────────────────────────────────────────────────── */}
        {hasMedia && mediaType === 'audio' && message.media!.url && (
          <MetaInboundAudioPlayer media={message.media!} />
        )}

        {/* ── DOCUMENT header ───────────────────────────────────────────────── */}
        {hasMedia && mediaType === 'document' && (
          message.media!.url
            ? (
              <a
                href={message.media!.url}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="msg-media-document"
                className="mb-2 flex items-center gap-2 p-2 rounded-lg bg-black/10 hover:bg-black/20 cursor-pointer"
              >
                <span aria-hidden="true" className="text-lg flex-shrink-0">📄</span>
                <span className="text-xs font-medium truncate flex-1">
                  {message.media!.filename ?? 'Documento'}
                </span>
                {message.media!.file_size != null && (
                  <span className="text-xs opacity-70 flex-shrink-0">
                    {formatFileSize(message.media!.file_size)}
                  </span>
                )}
              </a>
            )
            : (
              <div
                data-testid="msg-media-document"
                className="mb-2 flex items-center gap-2 p-2 rounded-lg bg-black/10"
              >
                <span aria-hidden="true" className="text-lg flex-shrink-0">📄</span>
                <span className="text-xs font-medium truncate flex-1">
                  {message.media!.filename ?? 'Documento'}
                </span>
                {message.media!.file_size != null && (
                  <span className="text-xs opacity-70 flex-shrink-0">
                    {formatFileSize(message.media!.file_size)}
                  </span>
                )}
              </div>
            )
        )}

        {/* ── Body / fallback ───────────────────────────────────────────────── */}
        {/* Fail-closed: se não renderizável → "Mensagem não suportada".          */}
        {/* Body somente quando há conteúdo real: evita <p> vazio para document   */}
        {/* / image / video / audio inbound (body=null). Não fabrica caption.     */}
        {/* TEXT e TEMPLATE sempre têm body não-nulo.                             */}
        {!isRenderable ? (
          <p className="text-sm italic opacity-70">
            Mensagem não suportada
          </p>
        ) : message.body ? (
          <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
            {message.body}
          </p>
        ) : null}
        <HistoricalTemplateButtons
          buttons={message.template_buttons}
          inbound={isInbound}
        />
        {time && (
          <div className="mt-1 flex items-center justify-end gap-0.5">
            <p className={`text-[10px] text-right leading-none ${
              isInbound ? 'text-slate-400' : 'text-blue-100'
            }`}>
              {time}
            </p>
            {!isInbound && (
              <DeliveryTicks
                status={message.delivery_status}
                failureButton={failureHint.buttonProps}
              />
            )}
          </div>
        )}
      </div>
      {failureHint.popover}
    </div>
  )
}

// ── Componente principal ──────────────────────────────────────────────────────

export function MetaChatArea({
  companyId,
  conversationId,
  conversation,
  composerOnly = false,
  dropBridgeRef,
  replyQuote = null,
  onReplyQuoteChange,
  onOutboundSent,
}: MetaChatAreaProps) {
  const localDropRef = useRef<ChatDropBridge | null>(null)
  const audioBridgeRef = dropBridgeRef ?? localDropRef
  const mediaAcceptRef = useRef<(file: File) => void>(() => {})
  const mediaClearRef = useRef<() => void>(() => {})
  const ownsDrop = !dropBridgeRef
  const [dragOver, setDragOver] = useState(false)
  const {
    messages,
    loading,
    error,
    refresh,
    customerServiceWindow: serverWindow = UNKNOWN_CUSTOMER_SERVICE_WINDOW,
    windowConfirmed = false,
  } = useMetaChatMessages(companyId, conversationId, { windowOnly: composerOnly })
  const [nowMs, setNowMs] = useState(() => Date.now())
  const identityMatches = !conversation || conversation.id === conversationId
  const windowReady = windowConfirmed && identityMatches
  const serviceWindow = displayedCustomerServiceWindow(
    windowReady ? serverWindow : UNKNOWN_CUSTOMER_SERVICE_WINDOW,
    nowMs,
  )
  const sessionOpen = windowReady && serviceWindow.state === 'open'

  // ── Composer state ──────────────────────────────────────────────────────────
  const [text, setText]               = useState('')
  const draftRef = useRef('')
  const [isSending, setIsSending]     = useState(false)
  const [sendError, setSendError]     = useState<string | null>(null)
  const [isPickerOpen, setIsPickerOpen] = useState(false)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  // ── Composer refs ───────────────────────────────────────────────────────────
  // sendingRef: guarda síncrona contra duplo envio (antes do rerender de isSending)
  const sendingRef = useRef(false)
  const templateLockRef = useRef(false)
  const previewHostRef = useRef<HTMLDivElement | null>(null)
  const [previewHost, setPreviewHost] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => { setPreviewHost(previewHostRef.current) }, [])
  // mountedRef: evita setState após unmount
  const mountedRef = useRef(true)
  // sendGenRef: contador de geração — incrementado ao trocar conversationId.
  //             Impede que resultado de envio antigo contamine a nova conversa.
  const sendGenRef = useRef(0)

  // ── Mount / unmount ─────────────────────────────────────────────────────────
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // ── Scroll ao carregar/atualizar mensagens ──────────────────────────────────
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [messages])

  // ── Resetar composer ao trocar de conversa ──────────────────────────────────
  // Fecha picker e incrementa sendGenRef para invalidar envios em andamento da
  // conversa anterior — evita que o resultado de A contamine B.
  useEffect(() => {
    draftRef.current = ''
    setText('')
    onReplyQuoteChange?.(null)
    setSendError(null)
    setIsPickerOpen(false)
    setEmojiOpen(false)
    setNowMs(Date.now())
    sendGenRef.current += 1
  }, [conversationId, onReplyQuoteChange])

  useEffect(() => {
    if (serviceWindow.state !== 'open' || !serviceWindow.expiresAt) return
    const delay = Date.parse(serviceWindow.expiresAt) - Date.now()
    if (!Number.isFinite(delay) || delay > 2_147_483_647) return
    const timer = window.setTimeout(() => setNowMs(Date.now()), Math.max(delay, 0))
    return () => window.clearTimeout(timer)
  }, [conversationId, serviceWindow.expiresAt, serviceWindow.state])

  // ── handleSend (texto) ──────────────────────────────────────────────────────
  const handleSend = useCallback(() => {
    const textToSend = draftRef.current
    if (!sessionOpen || !conversation?.instance_id || !textToSend.trim()) return

    const genAtSend = sendGenRef.current
    const targetConversationId = conversationId
    const targetInstanceId = conversation.instance_id
    const quote = replyQuote?.conversation_id === targetConversationId ? replyQuote : null
    draftRef.current = ''
    setText('')
    onReplyQuoteChange?.(null)
    if (textareaRef.current) textareaRef.current.style.height = '40px'
    setSendError(null)
    const item = beginMetaOptimistic({
      companyId,
      conversationId: targetConversationId,
      instanceId: targetInstanceId,
      kind: 'text',
      content: textToSend.trim(),
      replyToMessageId: quote?.id ?? null,
      replyToContent: quote?.content ?? null,
      replyToDirection: quote?.direction ?? null,
      replyToType: quote?.message_type ?? null,
    })

    void enqueueMetaSend(companyId, targetConversationId, targetInstanceId, async () => {
      try {
        const result = await metaWhatsAppApi.sendMessage(
          companyId,
          targetInstanceId,
          targetConversationId,
          textToSend,
          quote?.id,
        )
        settleMetaOptimistic(item.localId, { ok: true, wamid: result.message_id })
        if (!mountedRef.current || sendGenRef.current !== genAtSend) return
        refresh()
        onOutboundSent?.()
      } catch (err) {
        const outcome = outcomeForSend(err)
        settleMetaOptimistic(item.localId, { ok: false, phase: outcome.phase, notice: outcome.notice })
      }
    })
  }, [companyId, conversation, conversationId, onOutboundSent, onReplyQuoteChange, refresh, replyQuote, sessionOpen])

  // ── handleSendTemplate (MVP4A + MVP4B + MVP4B.4D.2C) ─────────────────────
  // Reutiliza os mesmos guards anti-stale do handleSend (sendingRef, sendGenRef, mountedRef).
  //
  // MVP4B.4D.2C: headerPickerId — picker_id opaco ('cml:<uuid>' ou 'lmu:<uuid>').
  //   TEXT template:  undefined (sem asset no payload).
  //   MEDIA template: string — parseado via parsePickerId().
  //     cml: → headerMediaAssetId = uuid (já em CML; import desnecessário).
  //     lmu: → importMedia() → recebe CML uuid → usa como headerMediaAssetId.
  //
  // Stale protection: snapshot de picker_id capturado ANTES do primeiro await.
  // Double-click protection: sendingRef.current = true ANTES de setIsSending.
  const handleSendTemplate = useCallback(async (
    template:        MetaWhatsAppTemplate,
    parameterValues: MetaTemplateParameterValues,
    headerPickerId?: string,
  ) => {
    if (templateLockRef.current || sendingRef.current || !conversation?.instance_id) return

    const pickerIdSnapshot = headerPickerId
    const genAtSend = sendGenRef.current
    const targetConversationId = conversationId
    const targetInstanceId = conversation.instance_id
    const templateName = template.name
    const templateLanguage = template.language
    const parameters = parameterValues

    if (pickerIdSnapshot && !parsePickerId(pickerIdSnapshot)) {
      setSendError(getSendErrorMessage(new Error('invalid_request')))
      return
    }

    templateLockRef.current = true
    sendingRef.current = true
    const item = beginMetaOptimistic({
      companyId,
      conversationId: targetConversationId,
      instanceId: targetInstanceId,
      kind: 'template',
      content: templateName,
    })
    let accepted = false
    try {
      enqueueMetaSend(companyId, targetConversationId, targetInstanceId, async () => {
        try {
          let headerMediaAssetId: string | undefined
          if (pickerIdSnapshot) {
            const parsed = parsePickerId(pickerIdSnapshot)
            if (!parsed) throw new Error('invalid_request')
            headerMediaAssetId = parsed.source === 'cml'
              ? parsed.uuid
              : (await metaWhatsAppApi.importMedia(companyId, parsed.uuid)).id
          }
          const result = await metaWhatsAppApi.sendTemplate(
            companyId,
            targetInstanceId,
            targetConversationId,
            templateName,
            templateLanguage,
            parameters,
            headerMediaAssetId,
          )
          settleMetaOptimistic(item.localId, { ok: true, wamid: result.message_id })
          if (!mountedRef.current || sendGenRef.current !== genAtSend) return
          refresh()
          onOutboundSent?.()
        } catch (err) {
          const outcome = outcomeForSend(err)
          settleMetaOptimistic(item.localId, { ok: false, phase: outcome.phase, notice: outcome.notice })
        }
      })
      accepted = true
    } catch (err) {
      const outcome = outcomeForSend(err)
      settleMetaOptimistic(item.localId, { ok: false, phase: outcome.phase, notice: outcome.notice })
      templateLockRef.current = false
    } finally {
      sendingRef.current = false
    }
    if (!accepted || !mountedRef.current) return
    setIsPickerOpen(false)
    setIsSending(false)
  }, [companyId, conversation, conversationId, onOutboundSent, refresh])

  // ── handleKeyDown (Enter envia; Shift+Enter quebra linha) ───────────────────
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        handleSend()
      }
    },
    [handleSend],
  )

  const canSend        = sessionOpen && !!conversation?.instance_id && !!text.trim()
  const canOpenPicker  = !isSending && !!conversation?.instance_id

  return (
    <div
      className={`${composerOnly ? 'shrink-0 border-t border-slate-200/60 bg-white' : 'relative flex flex-col h-full bg-white/60 backdrop-blur-sm'}`}
      {...(ownsDrop ? {
        onDragOver: (event: DragEvent<HTMLDivElement>) => {
          event.preventDefault()
          event.stopPropagation()
          if (dragHasPayload(event.dataTransfer.types)) setDragOver(true)
        },
        onDragLeave: (event: DragEvent<HTMLDivElement>) => {
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          const { clientX: x, clientY: y } = event
          if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) setDragOver(false)
        },
        onDrop: (event: DragEvent<HTMLDivElement>) => {
          event.preventDefault()
          event.stopPropagation()
          setDragOver(false)
          audioBridgeRef.current?.acceptTransfer(event.dataTransfer)
        },
      } : {})}
    >
      {ownsDrop && dragOver && (
        <div className="absolute inset-0 bg-green-50 bg-opacity-95 border-4 border-dashed border-green-400 z-[9999]" data-testid="meta-drop-overlay" />
      )}
      {/* Header — sempre presente, mesmo com conversation undefined */}
      {!composerOnly && <MetaChatHeader conversation={conversation} />}

      {/* Área de mensagens — flex-1 + overflow-y-auto */}
      <div
        hidden={composerOnly}
        ref={listRef}
        className="flex-1 overflow-y-auto px-4 py-3 bg-gradient-to-b from-slate-50/40 to-white/40"
      >
        {loading ? (
          <div className="flex items-center justify-center h-full">
            <div className="flex flex-col items-center gap-3">
              <div className="animate-spin h-8 w-8 rounded-full border-2 border-blue-500 border-t-transparent" />
              <p className="text-sm text-slate-500">Carregando mensagens...</p>
            </div>
          </div>
        ) : error ? (
          <div className="flex items-center justify-center h-full">
            <div className="text-center p-6 max-w-xs">
              <p className="text-sm text-red-600 mb-4 leading-relaxed">{error}</p>
              <button type="button" onClick={refresh}
                className="text-sm text-blue-600 hover:text-blue-700 font-medium transition-colors">
                Tentar novamente
              </button>
            </div>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex items-center justify-center h-full">
            <p className="text-sm text-slate-500">Nenhuma mensagem nesta conversa</p>
          </div>
        ) : (
          messages.map(msg => <MetaMessageBubble key={msg.id} message={msg} />)
        )}
      </div>

      {replyQuote && (
        <div className="border-t border-gray-200 bg-gray-50 px-4 py-2 flex items-center gap-3">
          <div className="flex-1 min-w-0 border-l-4 border-green-500 pl-3">
            <p className="text-xs font-semibold text-green-700 mb-0.5">
              {replyQuote.direction === 'outbound' ? 'Você' : 'Contato'}
            </p>
            <p className="text-xs text-gray-600 truncate">
              {replyQuote.reply_unavailable
                ? 'Mensagem indisponível'
                : (replyQuote.content || (replyQuote.message_type !== 'text' ? `[${replyQuote.message_type}]` : ''))}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onReplyQuoteChange?.(null)}
            className="flex-shrink-0 p-1 text-gray-400 hover:text-gray-600 rounded transition-colors"
            title="Cancelar resposta"
            aria-label="Cancelar resposta"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {/* Composer — MVP3D + MVP4A */}
      <div className="flex-shrink-0 border-t border-gray-200 bg-white p-4">
        {!windowReady && (
          <p data-testid="meta-window-checking" className="mb-1 text-xs text-slate-500">
            Verificando a janela de atendimento...
          </p>
        )}
        {windowReady && serviceWindow.state === 'open' && (
          <p data-testid="meta-window-open" className="mb-1 text-xs text-slate-500">
            Janela de atendimento aberta
          </p>
        )}
        {windowReady && serviceWindow.state === 'closed' && (
          <p data-testid="meta-window-closed" role="status" className="mb-1 text-xs leading-relaxed text-amber-800">
            {META_WINDOW_CLOSED_NOTICE}
          </p>
        )}
        {windowReady && serviceWindow.state === 'unknown' && (
          <p data-testid="meta-window-unknown" role="status" className="mb-1 text-xs leading-relaxed text-amber-800">
            Não há uma janela de atendimento comprovada. Texto e áudio ficam bloqueados até chegar uma mensagem recente do cliente. Você pode enviar um template aprovado.
          </p>
        )}
        {sendError && (
          <p role="alert" className="mb-1 text-xs leading-relaxed text-red-600">
            {sendError}
          </p>
        )}
        <div ref={previewHostRef} data-testid="meta-composer-banners" className="flex flex-col gap-2" />
        <div className="relative flex items-end gap-1">
        <button
          type="button"
          aria-label="Emoji"
          disabled={!sessionOpen || !conversation?.instance_id}
          onClick={() => setEmojiOpen((open) => !open)}
          className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span role="img" aria-hidden className="text-xl">😊</span>
        </button>
        {emojiOpen && sessionOpen && (
          <div className="absolute bottom-14 left-0 z-40">
            <Picker
              data={data}
              locale="pt"
              theme="light"
              onEmojiSelect={(emoji: { native?: string }) => {
                const native = emoji.native ?? ''
                if (!native) return
                const field = textareaRef.current
                const start = field?.selectionStart ?? text.length
                const end = field?.selectionEnd ?? text.length
                const next = text.slice(0, start) + native + text.slice(end)
                draftRef.current = next
                setText(next)
                setEmojiOpen(false)
              }}
            />
          </div>
        )}
        <MetaOutboundAudioComposer
          key={conversationId}
          companyId={companyId}
          instanceId={conversation?.instance_id}
          conversationId={conversationId}
          sessionAllowed={sessionOpen}
          onSent={() => {
            refresh()
            onOutboundSent?.()
          }}
          dropBridgeRef={audioBridgeRef}
          onForeignFile={(file) => mediaAcceptRef.current(file)}
          onForeignClear={() => mediaClearRef.current()}
          bannerHost={previewHost}
        />
        <MetaOutboundMediaComposer
          companyId={companyId}
          instanceId={conversation?.instance_id}
          conversationId={conversationId}
          sessionAllowed={sessionOpen}
          onSent={() => {
            refresh()
            onOutboundSent?.()
          }}
          acceptRef={mediaAcceptRef}
          clearRef={mediaClearRef}
          bannerHost={previewHost}
        />
          <button
            type="button"
            onClick={() => {
              templateLockRef.current = false
              setIsPickerOpen(true)
            }}
            disabled={!canOpenPicker}
            aria-label="Template"
            className="rounded-lg px-2 py-2 text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Template
          </button>
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(event) => {
              draftRef.current = event.target.value
              setText(event.target.value)
              const field = event.target
              field.style.height = '40px'
              field.style.height = `${Math.min(field.scrollHeight, 120)}px`
            }}
            onKeyDown={handleKeyDown}
            disabled={!sessionOpen || !conversation?.instance_id}
            placeholder={
              sessionOpen
                ? 'Digite uma mensagem...'
                : windowReady
                  ? 'Texto indisponível fora da janela de atendimento'
                  : 'Verificando a janela de atendimento...'
            }
            rows={1}
            aria-label="Mensagem"
            className="min-w-0 flex-1 resize-none rounded-lg border border-gray-300 px-4 py-2 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
            style={{ minHeight: '40px', maxHeight: '120px', height: '40px' }}
          />
          <button
            type="button"
            onClick={handleSend}
            disabled={!canSend}
            aria-label="Enviar"
            className="flex flex-shrink-0 items-center rounded-lg bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <svg className="h-5 w-5" aria-hidden fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
            </svg>
          </button>
        </div>
      </div>

      {/* Template picker overlay — MVP4A */}
      {conversation?.instance_id && (
        <MetaTemplatePicker
          companyId={companyId}
          instanceId={conversation.instance_id}
          open={isPickerOpen}
          sending={isSending}
          onClose={() => setIsPickerOpen(false)}
          onSend={handleSendTemplate}
        />
      )}
    </div>
  )
}
