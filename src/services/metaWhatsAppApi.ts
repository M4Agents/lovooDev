// =============================================================================
// META WHATSAPP — SERVICE FRONTEND
//
// Endpoints consumidos:
//   GET  /api/whatsapp/meta/instances?company_id=<uuid>
//   POST /api/whatsapp/meta/instances/disconnect
//   POST /api/whatsapp/meta/onboarding/start
//   POST /api/whatsapp/meta/onboarding/complete
//   POST /api/whatsapp/meta/messages/send            ← MVP3D
//
// Autenticação: Bearer JWT via supabase.auth.getSession().
//
// Segurança:
//   - Nenhum service_role, META_APP_SECRET ou META_TOKEN_ENC_KEY no frontend
//   - Nenhuma variável VITE_META_* — App ID/Config ID vêm da resposta do start
//   - company_id enviado somente em getInstances, startOnboarding e sendMessage
//   - completeOnboarding NÃO envia company_id (backend usa JWT/guard)
//   - sendMessage NUNCA envia `to`, wa_id, phone_number_id ou token de acesso
//   - Destinatário (wa_id) resolvido exclusivamente no backend via conversation_id
//   - Nenhum acesso direto às tabelas Supabase Meta
//   - Nenhum import Uazapi
//   - Nenhum window.FB / Facebook SDK
//   - Token nunca logado nem exposto no erro ao caller
//
// Modelo de erro (todos os métodos):
//   Erros lançam Error onde err.message == código/mensagem do backend.
//   Etapa 3 diferencia erros verificando err.message diretamente.
//   Erros especiais:
//     send_persistence_failed → Graph pode já ter enviado; NÃO reenviar.
//   Sem framework customizado de erro — padrão existente do service.
// =============================================================================

import { supabase } from '../lib/supabase'
import { sanitizeHistoricalTemplateButtons } from '../utils/historicalTemplateButtons'
import {
  META_OUTBOUND_AUDIO_FILENAME,
  isOutboundAudioOperationId,
} from '../utils/metaOutboundAudioSend'
import { META_OUTBOUND_AUDIO_MAX_BYTES } from '../../api/lib/meta-whatsapp/audioBytes.js'
import { readCustomerServiceWindow } from '../utils/customerServiceWindow'
import type {
  CompleteResult,
  GetMetaConversationsResponse,
  GetMetaInstancesResponse,
  GetMetaMessagesResponse,
  GetMetaAdminTemplatesResponse,
  GetMetaTemplatesResponse,
  GetMetaMediaPickerResponse,
  CustomerServiceWindow,
  MetaChatConversation,
  MetaChatMessage,
  MetaMediaType,
  MetaSendAudioResponse,
  MetaSendMessageResponse,
  MetaSendTemplateResponse,
  MetaAdminWhatsAppTemplate,
  MetaCreateTemplateInput,
  MetaCreateTemplateResponse,
  MetaTemplateAdminStatusFilter,
  MetaTemplateGraphStatus,
  MetaTemplateParameter,
  MetaTemplateParameterValues,
  MetaWabaSelectionOption,
  MetaDisconnectInstanceResponse,
  MetaDemoDiagnosis,
  MetaReconnectInstanceResponse,
  MetaWhatsAppInstance,
  MetaTemplateButton,
  MetaWhatsAppTemplate,
  OnboardingCompleteInstance,
  OnboardingCompletePayload,
  OnboardingCompleteResponse,
  OnboardingStartResponse,
} from '../types/meta-whatsapp'

// Tipos internos ao service usados para intersecção com { error?: string }.
type StartRaw = OnboardingStartResponse & { error?: string }

// CompleteRaw suporta ambos os shapes possíveis do POST /complete:
//   connected      → { instance: { id, ... } }
//   selection      → { status: 'selection_required', continuation_token, options }
type CompleteRaw = {
  instance?:           (OnboardingCompleteInstance & { id?: string }) | null
  status?:             string
  continuation_token?: unknown
  options?:            unknown
  error?:              string
}

// ── Auth helper ───────────────────────────────────────────────────────────────

async function getAccessToken(): Promise<string> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Sessão inválida ou expirada')
  return session.access_token
}

async function getAuthHeaders(): Promise<HeadersInit> {
  return {
    'Content-Type': 'application/json',
    Authorization:  `Bearer ${await getAccessToken()}`,
  }
}

async function getBearerAuthHeaders(): Promise<HeadersInit> {
  return { Authorization: `Bearer ${await getAccessToken()}` }
}

export class MetaOutboundAudioSendError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string) {
    super(code)
    this.name = 'MetaOutboundAudioSendError'
    this.status = status
    this.code = code
  }
}

/**
 * Preserva o DTO sanitizado `buttons` retornado pelo backend.
 * Nunca reconstrói a partir de components[].buttons.
 * Nunca copia payload ou phone_number.
 * Campo ausente/null → []; tipo inválido → throw (fail-closed).
 */
function mapSanitizedButtons(
  raw: unknown,
  options?: { includePhoneNumber?: boolean },
): MetaTemplateButton[] {
  if (raw == null) return []
  if (!Array.isArray(raw)) {
    throw new Error('Resposta inválida do servidor: template.buttons inválido')
  }

  const buttons: MetaTemplateButton[] = []

  for (const item of raw) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Resposta inválida do servidor: button não é objeto')
    }

    const b = item as Record<string, unknown>

    if (!Number.isInteger(b.index) || (b.index as number) < 0) {
      throw new Error('Resposta inválida do servidor: button.index inválido')
    }
    if (typeof b.type !== 'string' || !b.type) {
      throw new Error('Resposta inválida do servidor: button.type inválido')
    }

    const mapped: MetaTemplateButton = {
      index: b.index as number,
      type:  b.type,
    }
    if (typeof b.text === 'string') mapped.text = b.text
    if (typeof b.url === 'string') mapped.url = b.url
    if (b.url_kind === 'static' || b.url_kind === 'dynamic' || b.url_kind === 'unknown') {
      mapped.url_kind = b.url_kind
    }
    if (options?.includePhoneNumber && typeof b.phone_number === 'string' && b.phone_number) {
      mapped.phone_number = b.phone_number
    }
    buttons.push(mapped)
  }

  return buttons
}

function mapRejectedReason(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw === 'string') return raw
  throw new Error('Resposta inválida do servidor: template.rejected_reason inválido')
}

function mapQualityScore(raw: unknown): { score: string | null; date: number | null } | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Resposta inválida do servidor: template.quality_score inválido')
  }
  const value = raw as Record<string, unknown>
  const score = value.score === undefined || value.score === null
    ? null
    : typeof value.score === 'string'
      ? value.score
      : (() => { throw new Error('Resposta inválida do servidor: template.quality_score.score inválido') })()
  const date = value.date === undefined || value.date === null
    ? null
    : typeof value.date === 'number'
      ? value.date
      : (() => { throw new Error('Resposta inválida do servidor: template.quality_score.date inválido') })()
  return { score, date }
}

// ── API pública ───────────────────────────────────────────────────────────────

export const metaWhatsAppApi = {

  /**
   * Lista as instâncias Meta WhatsApp ativas da empresa.
   *
   * GET /api/whatsapp/meta/instances?company_id=<uuid>
   *
   * Retorna array vazio se a empresa não tiver instâncias configuradas.
   */
  async getInstances(companyId: string): Promise<MetaWhatsAppInstance[]> {
    const headers = await getAuthHeaders()
    const url = `/api/whatsapp/meta/instances?company_id=${encodeURIComponent(companyId)}`
    const res  = await fetch(url, {
      method:  'GET',
      headers: { Authorization: (headers as Record<string, string>)['Authorization'] },
    })

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as GetMetaInstancesResponse & { error?: string }

    if (!res.ok) {
      const failure = new Error(data.error ?? 'Erro ao carregar instâncias Meta WhatsApp')
      Object.assign(failure, { status: res.status })
      throw failure
    }

    return Array.isArray(data.instances) ? data.instances : []
  },

  /**
   * Desconecta uma instância Meta no Lovoo (não revoga autorização na Meta).
   *
   * POST /api/whatsapp/meta/instances/disconnect
   * body: { company_id, instance_id }
   *
   * company_id identifica o tenant solicitado — a autorização real é do backend.
   * Nunca envia token, PIN, phone_number_id, waba_id ou status.
   */
  async disconnectInstance(
    companyId:  string,
    instanceId: string,
  ): Promise<MetaDisconnectInstanceResponse> {
    if (!companyId)  throw new Error('company_id é obrigatório')
    if (!instanceId) throw new Error('instance_id é obrigatório')

    const headers = await getAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/instances/disconnect', {
      method:  'POST',
      headers,
      body:    JSON.stringify({
        company_id:  companyId,
        instance_id: instanceId,
      }),
    })

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as MetaDisconnectInstanceResponse & { error?: string }

    if (!res.ok) {
      throw new Error(data.error ?? 'Erro ao desconectar instância Meta WhatsApp')
    }

    if (
      data.ok !== true ||
      typeof data.instance_id !== 'string' ||
      !data.instance_id ||
      data.status !== 'disconnected'
    ) {
      throw new Error('Resposta inválida do servidor')
    }

    return { ok: true, instance_id: data.instance_id, status: 'disconnected' }
  },

  /**
   * Confirma a inscrição da WABA com a credencial já gravada.
   *
   * POST /api/whatsapp/meta/instances/reconnect
   * body: { company_id, instance_id }
   *
   * Não abre Embedded Signup e não envia token, PIN ou identificadores da Meta.
   * Sucesso só com o corpo público validado. Esse 200 confirma a inscrição;
   * o status connected da listagem não a comprova.
   */
  async reconnectInstance(
    companyId:  string,
    instanceId: string,
  ): Promise<MetaReconnectInstanceResponse> {
    if (!companyId)  throw new Error('company_id é obrigatório')
    if (!instanceId) throw new Error('instance_id é obrigatório')

    const headers = await getAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/instances/reconnect', {
      method:  'POST',
      headers,
      body:    JSON.stringify({
        company_id:  companyId,
        instance_id: instanceId,
      }),
    })

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as MetaReconnectInstanceResponse & { error?: string }

    if (!res.ok) {
      throw new Error(data.error ?? 'Erro ao reconectar instância Meta WhatsApp')
    }

    if (
      data.ok !== true ||
      typeof data.instance_id !== 'string' ||
      !data.instance_id ||
      data.status !== 'connected'
    ) {
      throw new Error('Resposta inválida do servidor')
    }

    return { ok: true, instance_id: data.instance_id, status: 'connected' }
  },

  /**
   * Lê subscribed_apps, o webhook do app e os metadados do número da Demo.
   * Não envia escrita à Graph e não devolve a credencial.
   */
  async diagnoseDemoInstance(
    companyId: string,
    instanceId: string,
  ): Promise<MetaDemoDiagnosis> {
    if (!companyId) throw new Error('company_id é obrigatório')
    if (!instanceId) throw new Error('instance_id é obrigatório')

    const headers = await getAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/instances/diagnose', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        company_id: companyId,
        instance_id: instanceId,
      }),
    })

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as MetaDemoDiagnosis & { error?: string }
    if (!res.ok) {
      throw new Error(data.error ?? 'Erro ao diagnosticar instância Meta WhatsApp')
    }
    if (data.ok !== true || !data.subscribed_apps || !data.phone || !data.credential) {
      throw new Error('Resposta inválida do servidor')
    }
    return data
  },

  /**
   * Inicia o fluxo de Embedded Signup da Meta.
   *
   * POST /api/whatsapp/meta/onboarding/start
   * body: { company_id }
   *
   * Retorna app_id, config_id e state para iniciar o popup do Facebook.
   * App secret nunca retorna ao frontend.
   */
  async startOnboarding(companyId: string): Promise<OnboardingStartResponse> {
    const headers = await getAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/onboarding/start', {
      method:  'POST',
      headers,
      body:    JSON.stringify({ company_id: companyId }),
    })

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as StartRaw

    if (!res.ok) {
      throw new Error(data.error ?? 'Erro ao iniciar onboarding Meta WhatsApp')
    }

    // Fail-closed: JSON 200 inválido não deve ser tratado como sucesso tipado.
    if (!data.state || !data.app_id || !data.config_id || !data.expires_at) {
      throw new Error('Resposta inválida do servidor')
    }

    return data
  },

  /**
   * Conclui o fluxo de Embedded Signup da Meta.
   *
   * POST /api/whatsapp/meta/onboarding/complete
   * body: { state, code, waba_id?, phone_number_id? }
   *
   * Retorna um discriminated union:
   *   { kind: 'connected', instance }         → fluxo concluído
   *   { kind: 'selection', continuation_token, options } → múltiplos WABAs; usuário precisa escolher
   *
   * IMPORTANTE: company_id NÃO é enviado — o backend o obtém via JWT/guard.
   */
  async completeOnboarding(payload: OnboardingCompletePayload): Promise<CompleteResult> {
    const headers = await getAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/onboarding/complete', {
      method:  'POST',
      headers,
      body:    JSON.stringify(payload),
    })

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as CompleteRaw

    if (!res.ok) {
      throw new Error(data.error ?? 'Erro ao concluir onboarding Meta WhatsApp')
    }

    // Caminho connected: instance com id presente → fluxo concluído.
    if (data.instance?.id) {
      return { kind: 'connected', instance: data.instance as OnboardingCompleteInstance }
    }

    // Caminho selection_required: múltiplos WABAs acessíveis.
    // Validação fail-closed: qualquer campo ausente ou malformado → rejeitar.
    if (data.status === 'selection_required') {
      if (typeof data.continuation_token !== 'string' || !data.continuation_token.trim()) {
        throw new Error('Resposta inválida do servidor')
      }

      const rawOptions = data.options
      if (!Array.isArray(rawOptions) || rawOptions.length === 0) {
        throw new Error('Resposta inválida do servidor')
      }

      const seenIndexes = new Set<number>()
      const options: MetaWabaSelectionOption[] = []

      for (const opt of rawOptions) {
        if (opt === null || typeof opt !== 'object') throw new Error('Resposta inválida do servidor')
        const { index, label, name } = opt as Record<string, unknown>
        if (!Number.isInteger(index) || (index as number) < 0)   throw new Error('Resposta inválida do servidor')
        if (typeof label !== 'string' || !label.trim())          throw new Error('Resposta inválida do servidor')
        if (name !== null && typeof name !== 'string')           throw new Error('Resposta inválida do servidor')
        if (seenIndexes.has(index as number))                    throw new Error('Resposta inválida do servidor')
        seenIndexes.add(index as number)
        options.push({ index: index as number, label, name: name as string | null })
      }

      return { kind: 'selection', continuation_token: data.continuation_token, options }
    }

    // Qualquer outro shape → fail-closed.
    throw new Error('Resposta inválida do servidor')
  },

  /**
   * Resolve a seleção explícita de WABA/número após receber status selection_required.
   *
   * POST /api/whatsapp/meta/onboarding/resolve-waba
   * body: { continuation_token, selected_index }
   *
   * NUNCA enviar company_id — o backend extrai via JWT e valida no token AEAD.
   */
  async resolveWabaSelection(
    continuationToken: string,
    selectedIndex:     number,
  ): Promise<OnboardingCompleteInstance> {
    const headers = await getAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/onboarding/resolve-waba', {
      method:  'POST',
      headers,
      body:    JSON.stringify({
        continuation_token: continuationToken,
        selected_index:     selectedIndex,
        // company_id: NUNCA — extraído pelo backend via JWT
      }),
    })

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as OnboardingCompleteResponse & { error?: string }

    if (!res.ok) {
      throw new Error(data.error ?? 'Erro ao selecionar número')
    }

    // Fail-closed: instance obrigatória na resposta.
    if (!data.instance?.id) {
      throw new Error('Resposta inválida do servidor')
    }

    return data.instance
  },

  /**
   * Lista as conversas Meta WhatsApp ativas da empresa.
   *
   * GET /api/whatsapp/meta/conversations
   *   ?company_id=<uuid>
   *   [&instance_id=<uuid>]
   *   [&id=<uuid>]
   *   [&filter=all|unread]
   *   [&limit=<n>]
   *
   * Parâmetros undefined/null NÃO são enviados na query string.
   * Retorna array vazio se não houver conversas.
   * Nunca acessa meta_conversations diretamente via Supabase.
   */
  async getConversations(
    companyId: string,
    options?: {
      instanceId?: string
      filter?:     'all' | 'unread' | 'assigned' | 'unassigned'
      limit?:      number
      id?:         string
      offset?:     number
      search?:     string
    }
  ): Promise<MetaChatConversation[]> {
    const headers = await getAuthHeaders()

    const params = new URLSearchParams({ company_id: companyId })
    if (options?.id         != null) params.set('id',          options.id)
    if (options?.instanceId != null) params.set('instance_id', options.instanceId)
    if (options?.filter     != null) params.set('filter',      options.filter)
    if (options?.limit      != null) params.set('limit',       String(options.limit))
    if (options?.offset     != null) params.set('offset',      String(options.offset))
    if (options?.search     != null) params.set('q',           options.search)

    const res = await fetch(`/api/whatsapp/meta/conversations?${params.toString()}`, {
      method:  'GET',
      headers: { Authorization: (headers as Record<string, string>)['Authorization'] },
    })

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as GetMetaConversationsResponse & { error?: string }

    if (!res.ok) {
      throw new Error(data.error ?? 'Erro ao carregar conversas Meta WhatsApp')
    }

    return Array.isArray(data.conversations) ? data.conversations : []
  },

  /**
   * Busca as mensagens de uma conversa Meta WhatsApp.
   *
   * GET /api/whatsapp/meta/conversations/:conversationId/messages
   *   ?company_id=<uuid>
   *   [&limit=<n>]
   *
   * conversationId é encodado na URL via encodeURIComponent.
   * Retorna mensagens em ordem cronológica (oldest -> newest).
   * Nunca acessa meta_messages diretamente via Supabase.
   */
  async getMessages(
    companyId:      string,
    conversationId: string,
    options?: {
      limit?: number
      before?: string
      beforeId?: string
    }
  ): Promise<MetaChatMessage[]> {
    const thread = await this.getConversationThread(companyId, conversationId, options)
    return thread.messages
  },

  /**
   * Lê mensagens e a janela de atendimento calculada no backend.
   * A janela não é derivada do lote paginado.
   */
  async getConversationThread(
    companyId:      string,
    conversationId: string,
    options?: {
      limit?: number
      before?: string
      beforeId?: string
    }
  ): Promise<{ messages: MetaChatMessage[], customerServiceWindow: CustomerServiceWindow }> {
    const headers = await getAuthHeaders()

    const params = new URLSearchParams({ company_id: companyId })
    if (options?.limit != null) params.set('limit', String(options.limit))
    if (options?.before != null) params.set('before', options.before)
    if (options?.beforeId != null) params.set('before_id', options.beforeId)
    params.set('media', 'defer')

    const encodedId = encodeURIComponent(conversationId)
    const res = await fetch(
      `/api/whatsapp/meta/conversations/${encodedId}/messages?${params.toString()}`,
      {
        method:  'GET',
        headers: { Authorization: (headers as Record<string, string>)['Authorization'] },
      }
    )

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as GetMetaMessagesResponse & { error?: string }

    if (!res.ok) {
      throw new Error(data.error ?? 'Erro ao carregar mensagens Meta WhatsApp')
    }

    const messages = Array.isArray(data.messages)
      ? data.messages.map((message) => ({
        ...message,
        template_buttons: sanitizeHistoricalTemplateButtons(message.template_buttons),
      }))
      : []

    return {
      messages,
      customerServiceWindow: readCustomerServiceWindow(data.customerServiceWindow),
    }
  },

  async getServiceWindow(
    companyId: string,
    conversationId: string,
  ): Promise<CustomerServiceWindow> {
    const headers = await getAuthHeaders()
    const params = new URLSearchParams({ company_id: companyId, scope: 'window' })
    const encodedId = encodeURIComponent(conversationId)
    const res = await fetch(
      `/api/whatsapp/meta/conversations/${encodedId}/messages?${params.toString()}`,
      {
        method: 'GET',
        headers: { Authorization: (headers as Record<string, string>)['Authorization'] },
      },
    )
    const data = await res.json().catch(() => ({} as Record<string, unknown>)) as { customerServiceWindow?: CustomerServiceWindow; error?: string }
    if (!res.ok) throw new Error(data.error ?? 'Erro ao carregar a janela de atendimento')
    return readCustomerServiceWindow(data.customerServiceWindow)
  },

  async resolveMedia(
    companyId: string,
    conversationId: string,
    messageIds: string[],
  ): Promise<Record<string, string>> {
    if (messageIds.length === 0) return {}
    const headers = await getAuthHeaders()
    const params = new URLSearchParams({
      company_id: companyId,
      ids: messageIds.join(','),
    })
    const encodedId = encodeURIComponent(conversationId)
    const res = await fetch(
      `/api/whatsapp/meta/conversations/${encodedId}/media?${params.toString()}`,
      {
        method: 'GET',
        headers: { Authorization: (headers as Record<string, string>)['Authorization'] },
      },
    )
    const data = await res.json().catch(() => ({} as { urls?: Record<string, string>; error?: string }))
    if (!res.ok) throw new Error(data.error ?? 'Erro ao carregar mídia')
    return data.urls ?? {}
  },

  /**
   * Envia uma mensagem de texto Meta WhatsApp vinculada a uma conversa existente.
   *
   * POST /api/whatsapp/meta/messages/send
   * body: { company_id, instance_id, conversation_id, message: { type, text: { body } } }
   *
   * O destinatário (wa_id) é resolvido exclusivamente no backend a partir de
   * conversation_id — nunca enviado pelo frontend.
   *
   * Validação defensiva local (pré-request):
   *   - companyId, instanceId, conversationId obrigatórios (string não vazia)
   *   - body.trim() não vazio (verificação rápida; backend valida também)
   *
   * Decisão de trim:
   *   A validação usa body.trim() para rejeitar strings de só espaços.
   *   O conteúdo enviado ao backend é body intacto (sem trim).
   *   O backend aplica trim antes de persistir em meta_messages.
   *   Isso preserva o texto digitado na wire sem alterar o que é armazenado.
   *
   * Erros propagados via err.message (verificar em Etapa 3):
   *   invalid_request, invalid_message, instance_not_found,
   *   conversation_not_found, instance_not_connected, credential_unavailable,
   *   provider_error, provider_unavailable, internal_error
   *
   * ⚠  send_persistence_failed:
   *   A Graph API pode já ter aceito e entregado a mensagem.
   *   NÃO reenviar automaticamente. Exibir aviso adequado ao usuário.
   */
  async sendMessage(
    companyId:      string,
    instanceId:     string,
    conversationId: string,
    body:           string,
    replyToMessageId?: string,
  ): Promise<MetaSendMessageResponse> {
    // Validação defensiva — rejeitar localmente sem request ao backend.
    // Segurança real (RBAC, tenant, conversa) continua sendo responsabilidade backend.
    if (!companyId)      throw new Error('company_id é obrigatório')
    if (!instanceId)     throw new Error('instance_id é obrigatório')
    if (!conversationId) throw new Error('conversation_id é obrigatório')
    if (!body.trim())    throw new Error('Mensagem não pode estar vazia')

    const headers = await getAuthHeaders()

    const res = await fetch('/api/whatsapp/meta/messages/send', {
      method:  'POST',
      headers,
      body:    JSON.stringify({
        company_id:      companyId,
        instance_id:     instanceId,
        conversation_id: conversationId,
        // `to` e wa_id: NUNCA enviados pelo frontend
        message: {
          type: 'text',
          text: { body },
          ...(replyToMessageId ? { context: { message_id: replyToMessageId } } : {}),
        },
      }),
    })

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as MetaSendMessageResponse & { error?: string }

    if (!res.ok) {
      throw new Error(data.error ?? 'Erro ao enviar mensagem Meta WhatsApp')
    }

    // Fail-closed: resposta malformada não deve ser tratada como sucesso.
    // ok deve ser explicitamente true e message_id uma string não vazia.
    if (data.ok !== true || typeof data.message_id !== 'string' || !data.message_id) {
      throw new Error('Resposta inválida do servidor')
    }

    return { ok: true, message_id: data.message_id }
  },

  async reactToMessage(
    companyId: string,
    instanceId: string,
    conversationId: string,
    messageId: string,
    emoji: string | null,
  ): Promise<void> {
    if (!companyId || !instanceId || !conversationId || !messageId) {
      throw new Error('invalid_request')
    }
    const headers = await getAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/messages/react', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        company_id: companyId,
        instance_id: instanceId,
        conversation_id: conversationId,
        message_id: messageId,
        emoji,
      }),
    })
    const data = await res.json().catch(() => ({} as { error?: string }))
    if (!res.ok) throw new Error(data.error ?? 'Erro ao reagir')
  },

  // ===========================================================================
  // MVP4A — TEMPLATES
  // ===========================================================================

  /**
   * Lista os templates de mensagem Meta WhatsApp aprovados da instância.
   *
   * GET /api/whatsapp/meta/templates
   *   ?company_id=<uuid>
   *   &instance_id=<uuid>
   *   [&after=<cursor>]
   *
   * NUNCA enviar: waba_id, phone_number_id, token, status, name, limit.
   * A paginação é controlada exclusivamente pelo backend via cursor opaco.
   *
   * Validação fail-closed no response:
   *   - response deve ser objeto com templates (array) e next_cursor (string|null).
   *   - Cada template e cada parâmetro são validados estruturalmente.
   *   - Qualquer malformação → throw; sem inventar defaults.
   */
  async listTemplates(
    companyId:  string,
    instanceId: string,
    options?: { after?: string },
  ): Promise<GetMetaTemplatesResponse> {
    if (!companyId)  throw new Error('company_id é obrigatório')
    if (!instanceId) throw new Error('instance_id é obrigatório')

    const headers = await getAuthHeaders()

    const params = new URLSearchParams({ company_id: companyId, instance_id: instanceId })
    if (options?.after != null) params.set('after', options.after)

    const res = await fetch(`/api/whatsapp/meta/templates?${params.toString()}`, {
      method:  'GET',
      headers: { Authorization: (headers as Record<string, string>)['Authorization'] },
    })

    const raw = await res.json().catch(() => ({}) as Record<string, unknown>) as Record<string, unknown> & { error?: string }

    if (!res.ok) {
      throw new Error(raw.error ?? 'Erro ao listar templates Meta WhatsApp')
    }

    // ── Validação estrutural fail-closed ─────────────────────────────────────
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Resposta inválida do servidor: corpo não é objeto')
    }

    if (!Array.isArray(raw.templates)) {
      throw new Error('Resposta inválida do servidor: templates não é array')
    }

    if (raw.next_cursor !== null && typeof raw.next_cursor !== 'string') {
      throw new Error('Resposta inválida do servidor: next_cursor inválido')
    }

    const templates: MetaWhatsAppTemplate[] = []

    for (const t of raw.templates as unknown[]) {
      if (t === null || typeof t !== 'object' || Array.isArray(t)) {
        throw new Error('Resposta inválida do servidor: template não é objeto')
      }

      const tmpl = t as Record<string, unknown>

      if (typeof tmpl.id         !== 'string' || !tmpl.id)         throw new Error('Resposta inválida do servidor: template.id inválido')
      if (typeof tmpl.name       !== 'string' || !tmpl.name)       throw new Error('Resposta inválida do servidor: template.name inválido')
      if (typeof tmpl.language   !== 'string' || !tmpl.language)   throw new Error('Resposta inválida do servidor: template.language inválido')
      if (tmpl.status            !== 'APPROVED')                   throw new Error('Resposta inválida do servidor: template.status não é APPROVED')
      if (typeof tmpl.category   !== 'string' || !tmpl.category)   throw new Error('Resposta inválida do servidor: template.category inválido')
      if (tmpl.parameter_format  !== 'POSITIONAL' && tmpl.parameter_format !== 'NAMED') {
        throw new Error('Resposta inválida do servidor: template.parameter_format inválido')
      }
      if (!Array.isArray(tmpl.components)) throw new Error('Resposta inválida do servidor: template.components não é array')
      if (!Array.isArray(tmpl.parameters)) throw new Error('Resposta inválida do servidor: template.parameters não é array')
      if (typeof tmpl.supported  !== 'boolean')                    throw new Error('Resposta inválida do servidor: template.supported inválido')
      if (tmpl.unsupported_reason !== null && typeof tmpl.unsupported_reason !== 'string') {
        throw new Error('Resposta inválida do servidor: template.unsupported_reason inválido')
      }
      // MVP4B.3 — header_media_format: null | 'IMAGE' | 'VIDEO' | 'DOCUMENT'
      if (
        tmpl.header_media_format !== null &&
        tmpl.header_media_format !== 'IMAGE' &&
        tmpl.header_media_format !== 'VIDEO' &&
        tmpl.header_media_format !== 'DOCUMENT'
      ) {
        throw new Error('Resposta inválida do servidor: template.header_media_format inválido')
      }

      const parameters: MetaTemplateParameter[] = []

      for (const p of tmpl.parameters as unknown[]) {
        if (p === null || typeof p !== 'object' || Array.isArray(p)) {
          throw new Error('Resposta inválida do servidor: parameter não é objeto')
        }

        const param = p as Record<string, unknown>

        if (param.component !== 'HEADER' && param.component !== 'BODY') {
          throw new Error('Resposta inválida do servidor: parameter.component inválido')
        }
        if (typeof param.key !== 'string' || !param.key) {
          throw new Error('Resposta inválida do servidor: parameter.key inválido')
        }
        if (param.position !== null && (!Number.isInteger(param.position) || (param.position as number) < 1)) {
          throw new Error('Resposta inválida do servidor: parameter.position inválido')
        }
        if (param.example !== null && typeof param.example !== 'string') {
          throw new Error('Resposta inválida do servidor: parameter.example inválido')
        }

        parameters.push({
          component: param.component as 'HEADER' | 'BODY',
          key:       param.key as string,
          position:  param.position as number | null,
          example:   param.example as string | null,
        })
      }

      templates.push({
        id:                  tmpl.id               as string,
        name:                tmpl.name             as string,
        language:            tmpl.language         as string,
        status:              'APPROVED',
        category:            tmpl.category         as string,
        parameter_format:    tmpl.parameter_format as 'POSITIONAL' | 'NAMED',
        components:          tmpl.components       as MetaWhatsAppTemplate['components'],
        parameters,
        supported:           tmpl.supported        as boolean,
        unsupported_reason:  tmpl.unsupported_reason as string | null,
        header_media_format: tmpl.header_media_format as 'IMAGE' | 'VIDEO' | 'DOCUMENT' | null, // MVP4B.3
        buttons:             mapSanitizedButtons(tmpl.buttons),
      })
    }

    return {
      templates,
      next_cursor: raw.next_cursor as string | null,
    }
  },

  /**
   * Listagem administrativa de templates (Settings → Modelos → API Oficial).
   *
   * GET /api/whatsapp/meta/templates
   *   ?company_id=&instance_id=&status=ALL|APPROVED|PENDING|...
   *   [&after=]
   *
   * O chat continua usando listTemplates() — este método NÃO é chamado pelo picker.
   * Sem status na URL o backend permanece APPROVED; aqui o gerenciador envia ALL.
   */
  async listAdminTemplates(
    companyId:  string,
    instanceId: string,
    options?: { after?: string; status?: MetaTemplateAdminStatusFilter },
  ): Promise<GetMetaAdminTemplatesResponse> {
    if (!companyId)  throw new Error('company_id é obrigatório')
    if (!instanceId) throw new Error('instance_id é obrigatório')

    const headers = await getAuthHeaders()
    const params = new URLSearchParams({ company_id: companyId, instance_id: instanceId })
    if (options?.after != null) params.set('after', options.after)
    if (options?.status) params.set('status', options.status)

    const res = await fetch(`/api/whatsapp/meta/templates?${params.toString()}`, {
      method:  'GET',
      headers: { Authorization: (headers as Record<string, string>)['Authorization'] },
    })

    const raw = await res.json().catch(() => ({}) as Record<string, unknown>) as Record<string, unknown> & { error?: string }

    if (!res.ok) {
      throw new Error(raw.error ?? 'Erro ao listar templates Meta WhatsApp')
    }

    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Resposta inválida do servidor: corpo não é objeto')
    }
    if (!Array.isArray(raw.templates)) {
      throw new Error('Resposta inválida do servidor: templates não é array')
    }
    if (raw.next_cursor !== null && typeof raw.next_cursor !== 'string') {
      throw new Error('Resposta inválida do servidor: next_cursor inválido')
    }

    const allowedStatus: ReadonlySet<string> = new Set([
      'APPROVED',
      'PENDING',
      'REJECTED',
      'PAUSED',
      'DISABLED',
      'IN_APPEAL',
      'PENDING_DELETION',
    ])

    const templates: MetaAdminWhatsAppTemplate[] = []
    for (const t of raw.templates as unknown[]) {
      if (t === null || typeof t !== 'object' || Array.isArray(t)) {
        throw new Error('Resposta inválida do servidor: template não é objeto')
      }
      const tmpl = t as Record<string, unknown>
      if (typeof tmpl.id       !== 'string' || !tmpl.id)       throw new Error('Resposta inválida do servidor: template.id inválido')
      if (typeof tmpl.name     !== 'string' || !tmpl.name)     throw new Error('Resposta inválida do servidor: template.name inválido')
      if (typeof tmpl.language !== 'string' || !tmpl.language) throw new Error('Resposta inválida do servidor: template.language inválido')
      if (typeof tmpl.status   !== 'string' || !allowedStatus.has(tmpl.status)) {
        throw new Error('Resposta inválida do servidor: template.status inválido')
      }
      if (typeof tmpl.category !== 'string' || !tmpl.category) {
        throw new Error('Resposta inválida do servidor: template.category inválido')
      }
      if (tmpl.parameter_format !== 'POSITIONAL' && tmpl.parameter_format !== 'NAMED') {
        throw new Error('Resposta inválida do servidor: template.parameter_format inválido')
      }
      if (!Array.isArray(tmpl.components)) throw new Error('Resposta inválida do servidor: template.components não é array')
      if (!Array.isArray(tmpl.parameters)) throw new Error('Resposta inválida do servidor: template.parameters não é array')
      if (typeof tmpl.supported !== 'boolean') {
        throw new Error('Resposta inválida do servidor: template.supported inválido')
      }
      if (tmpl.unsupported_reason !== null && typeof tmpl.unsupported_reason !== 'string') {
        throw new Error('Resposta inválida do servidor: template.unsupported_reason inválido')
      }
      if (
        tmpl.header_media_format !== null &&
        tmpl.header_media_format !== 'IMAGE' &&
        tmpl.header_media_format !== 'VIDEO' &&
        tmpl.header_media_format !== 'DOCUMENT'
      ) {
        throw new Error('Resposta inválida do servidor: template.header_media_format inválido')
      }

      templates.push({
        id:                  tmpl.id as string,
        name:                tmpl.name as string,
        language:            tmpl.language as string,
        status:              tmpl.status as MetaTemplateGraphStatus,
        category:            tmpl.category as string,
        parameter_format:    tmpl.parameter_format as 'POSITIONAL' | 'NAMED',
        components:          tmpl.components as MetaWhatsAppTemplate['components'],
        parameters:          tmpl.parameters as MetaWhatsAppTemplate['parameters'],
        supported:           tmpl.supported as boolean,
        unsupported_reason:  tmpl.unsupported_reason as string | null,
        header_media_format: tmpl.header_media_format as 'IMAGE' | 'VIDEO' | 'DOCUMENT' | null,
        buttons:             mapSanitizedButtons(tmpl.buttons, { includePhoneNumber: true }),
        rejected_reason:     mapRejectedReason(tmpl.rejected_reason),
        quality_score:       mapQualityScore(tmpl.quality_score),
      })
    }

    return {
      templates,
      next_cursor: raw.next_cursor as string | null,
    }
  },

  /**
   * Submete um template textual à Graph para análise.
   * POST /api/whatsapp/meta/templates/create
   * Nunca envia waba_id, token ou components Graph crus.
   */
  async createTemplate(input: MetaCreateTemplateInput): Promise<MetaCreateTemplateResponse> {
    if (!input.companyId) throw new Error('company_id é obrigatório')
    if (!input.instanceId) throw new Error('instance_id é obrigatório')

    const headers = await getAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/templates/create', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        company_id: input.companyId,
        instance_id: input.instanceId,
        name: input.name,
        language: input.language,
        category: input.category,
        header_text: input.header_text ?? '',
        header_format: input.header_format,
        ...(input.header_media_asset_id ? { header_media_asset_id: input.header_media_asset_id } : {}),
        body_text: input.body_text,
        footer_text: input.footer_text ?? '',
        ...(input.buttons && input.buttons.length > 0 ? { buttons: input.buttons } : {}),
        examples: input.examples,
      }),
    })

    const raw = await res.json().catch(() => ({})) as Record<string, unknown> & { error?: string }
    if (!res.ok) {
      const code = typeof raw.error === 'string' ? raw.error : 'Erro ao criar modelo Meta'
      if (code === 'provider_error' && typeof raw.message === 'string' && raw.message.trim()) {
        throw new Error(raw.message.trim())
      }
      throw new Error(code)
    }
    if (typeof raw.id !== 'string' || !raw.id) throw new Error('Resposta inválida do servidor: id inválido')
    if (typeof raw.name !== 'string' || !raw.name) throw new Error('Resposta inválida do servidor: name inválido')
    if (typeof raw.language !== 'string' || !raw.language) {
      throw new Error('Resposta inválida do servidor: language inválido')
    }
    if (typeof raw.status !== 'string' || !raw.status) {
      throw new Error('Resposta inválida do servidor: status inválido')
    }
    if (typeof raw.category !== 'string' || !raw.category) {
      throw new Error('Resposta inválida do servidor: category inválido')
    }

    return {
      id: raw.id,
      name: raw.name,
      language: raw.language,
      status: raw.status as MetaTemplateGraphStatus,
      category: raw.category,
      message: typeof raw.message === 'string' ? raw.message : undefined,
    }
  },

  /**
   * Envia um template de mensagem Meta WhatsApp vinculado a uma conversa.
   *
   * POST /api/whatsapp/meta/messages/send-template
   * body: {
   *   company_id, instance_id, conversation_id,
   *   template_name, template_language, parameter_values
   * }
   *
   * NUNCA incluir no body: to, wa_id, waba_id, phone_number_id, token,
   *   access_token, components, status, category, parameter_format.
   *
   * O destinatário (wa_id) é resolvido exclusivamente no backend.
   * O backend é autoridade para validação semântica de parâmetros.
   *
   * Erros propagados via err.message:
   *   template_not_found, template_language_not_found, template_unsupported,
   *   template_params_mismatch, provider_unavailable, provider_error,
   *   send_persistence_failed (⚠ NÃO reenviar)
   */
  async sendTemplate(
    companyId:           string,
    instanceId:          string,
    conversationId:      string,
    templateName:        string,
    templateLanguage:    string,
    parameterValues:     MetaTemplateParameterValues,
    headerMediaAssetId?: string,
  ): Promise<MetaSendTemplateResponse> {
    // ── Validação defensiva pré-request ──────────────────────────────────────
    if (!companyId)              throw new Error('company_id é obrigatório')
    if (!instanceId)             throw new Error('instance_id é obrigatório')
    if (!conversationId)         throw new Error('conversation_id é obrigatório')
    if (!templateName?.trim())   throw new Error('template_name é obrigatório')
    if (!templateLanguage?.trim()) throw new Error('template_language é obrigatório')

    // parameterValues: deve ser objeto não-null, não-array, com body como objeto não-null, não-array.
    if (
      parameterValues === null ||
      typeof parameterValues !== 'object' ||
      Array.isArray(parameterValues)
    ) {
      throw new Error('parameter_values inválido')
    }

    if (
      !Object.prototype.hasOwnProperty.call(parameterValues, 'body') ||
      parameterValues.body === null ||
      typeof parameterValues.body !== 'object' ||
      Array.isArray(parameterValues.body)
    ) {
      throw new Error('parameter_values.body inválido')
    }

    if (parameterValues.header !== undefined) {
      if (
        parameterValues.header === null ||
        typeof parameterValues.header !== 'object' ||
        Array.isArray(parameterValues.header)
      ) {
        throw new Error('parameter_values.header inválido')
      }
    }

    // 4C.3C: url, se presente, deve ser objeto (não null/array). Suffix opaco — sem mutar.
    if (parameterValues.url !== undefined) {
      if (
        parameterValues.url === null ||
        typeof parameterValues.url !== 'object' ||
        Array.isArray(parameterValues.url)
      ) {
        throw new Error('parameter_values.url inválido')
      }
    }

    const headers = await getAuthHeaders()

    const res = await fetch('/api/whatsapp/meta/messages/send-template', {
      method:  'POST',
      headers,
      body:    JSON.stringify({
        company_id:       companyId,
        instance_id:      instanceId,
        conversation_id:  conversationId,
        template_name:    templateName,
        template_language: templateLanguage,
        parameter_values: parameterValues,
        // MVP4B: header_media_asset_id presente somente para templates media.
        //   Ausente (campo omitido) para templates textuais — não enviar null/undefined.
        //   NUNCA incluir: to, wa_id, waba_id, phone_number_id, token, access_token,
        //   components, status, category, parameter_format, media_id, mime, filename, url.
        ...(headerMediaAssetId ? { header_media_asset_id: headerMediaAssetId } : {}),
      }),
    })

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as MetaSendTemplateResponse & { error?: string; message?: string }

    if (!res.ok) {
      throw new Error(
        typeof data.message === 'string' && data.message
          ? data.message
          : (data.error ?? 'Erro ao enviar template Meta WhatsApp'),
      )
    }

    // Fail-closed: resposta 2xx malformada não deve ser tratada como sucesso.
    if (data.ok !== true || typeof data.message_id !== 'string' || !data.message_id) {
      throw new Error('Resposta inválida do servidor')
    }

    return { ok: true, message_id: data.message_id }
  },

  async requestFirstTemplate(input: {
    companyId: string
    instanceId: string
    leadId: number
    templateName: string
    templateLanguage: string
    parameterValues: MetaTemplateParameterValues
    headerMediaAssetId?: string
  }): Promise<{ ok: true; message_id: string }> {
    const headers = await getAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/messages/send-template', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        company_id: input.companyId,
        instance_id: input.instanceId,
        lead_id: input.leadId,
        template_name: input.templateName,
        template_language: input.templateLanguage,
        parameter_values: input.parameterValues,
        ...(input.headerMediaAssetId ? { header_media_asset_id: input.headerMediaAssetId } : {}),
      }),
    })
    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as { error?: string; message?: string; ok?: boolean; message_id?: string }
    if (!res.ok || data.ok !== true || !data.message_id) {
      throw new Error(data.message || 'O envio proativo pela API Oficial está bloqueado. Este telefone tem um opt-out vigente na empresa.')
    }
    return { ok: true, message_id: data.message_id }
  },

  // ── MVP4B.4D.2C — Picker unificado CML + LMU ─────────────────────────────

  /**
   * Lista assets elegíveis para HEADER de template Meta.
   * Retorna items de company_media_library (cml:*) e lead_media_unified (lmu:*).
   *
   * GET /api/whatsapp/meta/media/picker?company_id=<uuid>&media_type=IMAGE|VIDEO|DOCUMENT
   */
  async getMediaPicker(
    companyId: string,
    mediaType: MetaMediaType,
  ): Promise<GetMetaMediaPickerResponse> {
    const headers = await getAuthHeaders()
    const url = `/api/whatsapp/meta/media/picker?company_id=${encodeURIComponent(companyId)}&media_type=${encodeURIComponent(mediaType)}`
    const res = await fetch(url, { method: 'GET', headers })

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as GetMetaMediaPickerResponse & { error?: string }

    if (!res.ok) {
      throw new Error(data.error ?? `HTTP ${res.status}`)
    }

    return {
      items:     Array.isArray(data.items) ? data.items : [],
      truncated: Boolean(data.truncated),
    }
  },

  /**
   * Importa idempotentemente um asset de lead_media_unified para company_media_library.
   * Retorna o id do asset resultante em company_media_library.
   *
   * POST /api/whatsapp/meta/media/import
   * Body: { company_id, source_id }
   */
  async importMedia(
    companyId: string,
    sourceId:  string,
  ): Promise<{ id: string }> {
    const headers = await getAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/media/import', {
      method:  'POST',
      headers,
      body:    JSON.stringify({ company_id: companyId, source_id: sourceId }),
    })

    const data = await res.json().catch(() => ({}) as Record<string, unknown>) as { id?: string; error?: string }

    if (!res.ok) {
      throw new Error(data.error ?? `HTTP ${res.status}`)
    }

    if (!data.id || typeof data.id !== 'string') {
      throw new Error('internal_error')
    }

    return { id: data.id }
  },

  /**
   * Envia áudio de sessão Meta (multipart).
   * POST /api/whatsapp/meta/messages/send-audio
   *
   * company_id vai no formulário porque o handler lê o campo, mas a
   * autoridade continua JWT + company_users. Nunca envia to/token/wamid.
   * Não define boundary. Retries devem reutilizar a mesma operation_id e o mesmo File.
   */
  async sendAudio(input: {
    companyId: string
    instanceId: string
    conversationId: string
    operationId: string
    audio: Blob
  }): Promise<MetaSendAudioResponse> {
    if (!input.companyId) throw new MetaOutboundAudioSendError(400, 'invalid_request')
    if (!input.instanceId) throw new MetaOutboundAudioSendError(400, 'invalid_request')
    if (!input.conversationId) throw new MetaOutboundAudioSendError(400, 'invalid_request')
    if (!isOutboundAudioOperationId(input.operationId)) {
      throw new MetaOutboundAudioSendError(400, 'invalid_operation_id')
    }
    if (!input.audio || input.audio.size === 0) {
      throw new MetaOutboundAudioSendError(400, 'invalid_audio')
    }
    if (input.audio.size > META_OUTBOUND_AUDIO_MAX_BYTES) {
      throw new MetaOutboundAudioSendError(400, 'audio_too_large')
    }

    const headers = await getBearerAuthHeaders()
    const form = new FormData()
    form.append('company_id', input.companyId)
    form.append('instance_id', input.instanceId)
    form.append('conversation_id', input.conversationId)
    form.append('operation_id', input.operationId.toLowerCase())
    const file = input.audio instanceof File
      ? input.audio
      : new File([input.audio], META_OUTBOUND_AUDIO_FILENAME, { type: 'audio/mp4' })
    form.append('file', file, META_OUTBOUND_AUDIO_FILENAME)

    let res: Response
    try {
      res = await fetch('/api/whatsapp/meta/messages/send-audio', {
        method: 'POST',
        headers,
        body: form,
      })
    } catch {
      throw new MetaOutboundAudioSendError(0, 'network_error')
    }

    const data = await res.json().catch(() => ({})) as { ok?: unknown; error?: unknown }

    if (res.ok) {
      if (data.ok !== true) {
        throw new MetaOutboundAudioSendError(res.status, 'invalid_response')
      }
      return { ok: true }
    }

    const code = typeof data.error === 'string' && data.error.length > 0
      ? data.error
      : 'internal_error'
    throw new MetaOutboundAudioSendError(res.status, code)
  },

  /**
   * GET /api/whatsapp/meta/conversations/:conversationId/leads/search
   * Não vincula e não cria lead.
   */
  async searchConversationLeads(
    companyId: string,
    conversationId: string,
    query: string,
  ): Promise<Array<{ id: number; name: string; phone: string | null; email: string | null }>> {
    const q = query.trim()
    if (q.length < 2 || q.length > 80) {
      throw new Error('q deve ter entre 2 e 80 caracteres')
    }
    const headers = await getAuthHeaders()
    const params = new URLSearchParams({ company_id: companyId, q })
    const encodedId = encodeURIComponent(conversationId)
    const res = await fetch(
      `/api/whatsapp/meta/conversations/${encodedId}/leads/search?${params.toString()}`,
      {
        method: 'GET',
        headers: { Authorization: (headers as Record<string, string>).Authorization },
      },
    )
    const data = await res.json().catch(() => ({})) as { leads?: unknown; error?: string }
    if (!res.ok) {
      throw new Error('search_failed')
    }
    if (!Array.isArray(data.leads)) return []
    return data.leads.flatMap((row) => {
      if (row == null || typeof row !== 'object') return []
      const lead = row as Record<string, unknown>
      if (!Number.isInteger(lead.id) || (lead.id as number) <= 0) return []
      return [{
        id: lead.id as number,
        name: typeof lead.name === 'string' ? lead.name : '',
        phone: lead.phone == null ? null : String(lead.phone),
        email: lead.email == null ? null : String(lead.email),
      }]
    })
  },

  /**
   * POST /api/whatsapp/meta/conversations/:conversationId/leads/link
   * Body somente company_id, lead_id e expected_lead_id. Sem retry.
   */
  async linkConversationLead(
    companyId: string,
    conversationId: string,
    leadId: number,
    expectedLeadId: number | null,
    isStillCurrent: () => boolean = () => true,
  ): Promise<
    | { status: 'linked' | 'already_linked'; leadId: number }
    | { status: 'aborted' | 'conflict' | 'forbidden' | 'not_found' | 'error' }
  > {
    const headers = await getAuthHeaders()
    if (!isStillCurrent()) return { status: 'aborted' }

    const encodedId = encodeURIComponent(conversationId)
    const res = await fetch(
      `/api/whatsapp/meta/conversations/${encodedId}/leads/link`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          company_id: companyId,
          lead_id: leadId,
          expected_lead_id: expectedLeadId,
        }),
      },
    )
    const data = await res.json().catch(() => ({})) as {
      result?: unknown
      lead_id?: unknown
    }

    if (res.status === 200 && (data.result === 'linked' || data.result === 'already_linked')) {
      const linkedId = data.lead_id
      if (linkedId !== leadId) return { status: 'error' }
      return { status: data.result, leadId }
    }
    if (res.status === 409) return { status: 'conflict' }
    if (res.status === 403) return { status: 'forbidden' }
    if (res.status === 404) return { status: 'not_found' }
    return { status: 'error' }
  },

  async presignOutboundMedia(input: {
    companyId: string
    instanceId: string
    conversationId: string
    operationId: string
    mimeType: string
    sizeBytes: number
    filename: string
  }) {
    const headers = await getBearerAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/messages/media/presign', {
      method: 'POST',
      headers: { ...headers as Record<string, string>, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        company_id: input.companyId,
        instance_id: input.instanceId,
        conversation_id: input.conversationId,
        operation_id: input.operationId,
        mime_type: input.mimeType,
        size_bytes: input.sizeBytes,
        filename: input.filename,
      }),
    })
    const data = await res.json().catch(() => ({})) as {
      ok?: boolean
      error?: string
      alreadyStored?: boolean
      upload?: { signedUrl?: string; token?: string }
    }
    if (!res.ok || data.ok !== true) {
      throw Object.assign(new Error(data.error || 'presign_failed'), { status: res.status, code: data.error || 'presign_failed' })
    }
    return data
  },

  async uploadOutboundMediaGrant(upload: { signedUrl: string; token: string }, file: File) {
    const url = new URL(upload.signedUrl)
    url.searchParams.set('token', upload.token)
    const body = new FormData()
    body.append('cacheControl', '3600')
    body.append('', file)
    const res = await fetch(url.toString(), { method: 'PUT', headers: { 'x-upsert': 'false' }, body })
    if (!res.ok) throw Object.assign(new Error('upload_failed'), { code: 'upload_failed' })
  },

  async sendOutboundMedia(input: {
    companyId: string
    instanceId: string
    conversationId: string
    operationId: string
    mimeType: string
    sizeBytes: number
    filename: string
    caption?: string | null
  }) {
    const headers = await getBearerAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/messages/media/send', {
      method: 'POST',
      headers: { ...headers as Record<string, string>, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        company_id: input.companyId,
        instance_id: input.instanceId,
        conversation_id: input.conversationId,
        operation_id: input.operationId,
        mime_type: input.mimeType,
        size_bytes: input.sizeBytes,
        filename: input.filename,
        caption: input.caption ?? null,
      }),
    })
    const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string }
    if (!res.ok || data.ok !== true) {
      throw Object.assign(new Error(data.error || 'send_failed'), { status: res.status, code: data.error || 'send_failed' })
    }
    return data
  },

  async listScheduledMessages(companyId: string, instanceId: string, conversationId: string) {
    const headers = await getAuthHeaders()
    const params = new URLSearchParams({ company_id: companyId, instance_id: instanceId, conversation_id: conversationId })
    const res = await fetch(`/api/whatsapp/meta/scheduled?${params}`, { headers })
    const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; message?: string; messages?: unknown[] }
    if (!res.ok || data.ok !== true) throw new Error(data.message || 'Não foi possível consultar os agendamentos.')
    return data.messages || []
  },

  async createScheduledMessage(payload: Record<string, unknown>) {
    const headers = await getAuthHeaders()
    const res = await fetch('/api/whatsapp/meta/scheduled', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; message?: string; id?: string }
    if (!res.ok || data.ok !== true) throw new Error(data.message || 'Não foi possível criar o agendamento.')
    return data.id
  },

  async updateScheduledMessage(id: string, payload: Record<string, unknown>) {
    const headers = await getAuthHeaders()
    const res = await fetch(`/api/whatsapp/meta/scheduled/${id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; message?: string }
    if (!res.ok || data.ok !== true) throw new Error(data.message || 'Não foi possível atualizar o agendamento.')
  },

  async cancelScheduledMessage(id: string, payload: Record<string, unknown>) {
    const headers = await getAuthHeaders()
    const res = await fetch(`/api/whatsapp/meta/scheduled/${id}`, {
      method: 'DELETE',
      headers,
      body: JSON.stringify(payload),
    })
    const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; message?: string }
    if (!res.ok || data.ok !== true) throw new Error(data.message || 'Não foi possível cancelar o agendamento.')
  },
}
