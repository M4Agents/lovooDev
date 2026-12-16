// =============================================================================
// META WHATSAPP — TIPOS TYPESCRIPT
//
// Tipos baseados nos contratos reais dos endpoints:
//   GET  /api/whatsapp/meta/instances
//   POST /api/whatsapp/meta/onboarding/start
//   POST /api/whatsapp/meta/onboarding/complete
//
// Isolados do sistema Uazapi/WhatsApp Life.
// Nenhum campo de credencial ou secret pertence a estes tipos.
// =============================================================================

// ── Status da instância ───────────────────────────────────────────────────────

export type MetaWhatsAppInstanceStatus =
  | 'connected'
  | 'disconnected'
  | 'error'
  | 'token_revoked'

// ── Instância Meta WhatsApp ───────────────────────────────────────────────────
// Espelho dos 9 campos públicos retornados por GET /instances.
// Nunca incluir: company_id, connected_by, deleted_at, access_token_enc.

export interface MetaWhatsAppInstance {
  id:              string
  phone_number_id: string
  waba_id:         string
  display_name:    string | null
  phone_number:    string | null
  verified_name:   string | null
  status:          MetaWhatsAppInstanceStatus
  created_at:      string
  updated_at:      string
}

// ── GET /api/whatsapp/meta/instances ─────────────────────────────────────────

export interface GetMetaInstancesResponse {
  instances: MetaWhatsAppInstance[]
}

// ── POST /api/whatsapp/meta/instances/disconnect ─────────────────────────────
// Resposta pública de desconexão. Sem token, PIN, ciphertext ou deleted_at.

export interface MetaDisconnectInstanceResponse {
  ok:          true
  instance_id: string
  status:      'disconnected'
}

// 200 deste endpoint significa inscrição confirmada na WABA.
// O status connected da lista não comprova essa inscrição.

export interface MetaReconnectInstanceResponse {
  ok:          true
  instance_id: string
  status:      'connected'
}

export interface MetaDemoFieldReport {
  available: boolean
  error: string | null
  graph_status: number | null
  meta_error_code: number | null
  meta_subcode: number | null
}

export interface MetaDemoScopeTarget {
  present: boolean
  target_mode: string
  waba_included: boolean | null
}

export interface MetaDemoDiagnosis {
  ok: true
  subscribed_apps: MetaDemoFieldReport & {
    app_ids?: string[]
    configured_app_subscribed?: boolean | null
    override_callback_uri_present?: boolean | null
    override_matches_prod_webhook?: boolean | null
    override_host?: string | null
    override_path?: string | null
    other_override_present?: boolean
  }
  app_webhook: MetaDemoFieldReport & {
    active?: boolean | null
    fields?: string[]
    messages_subscribed?: boolean
    matches_prod_webhook?: boolean | null
    host?: string | null
    path?: string | null
  }
  effective_callback: {
    source: string
    matches_prod_webhook: boolean | null
    host: string | null
    path: string | null
  }
  waba: MetaDemoFieldReport & {
    unavailable_fields?: string[]
    account_mode?: string | null
    business_verification_status?: string | null
    ownership_type?: string | null
    account_review_status?: string | null
  }
  phone: MetaDemoFieldReport & {
    unavailable_fields?: string[]
    account_mode?: string | null
    platform_type?: string | null
    code_verification_status?: string | null
    name_status?: string | null
    quality_rating?: string | null
    status?: string | null
    messaging_limit_tier?: string | null
    throughput_level?: string | null
    is_official_business_account?: boolean | null
    is_pin_enabled?: boolean | null
    is_on_biz_app?: boolean | null
    webhook_override_present?: boolean | null
    webhook_override_matches_prod?: boolean | null
    webhook_host?: string | null
    webhook_path?: string | null
  }
  credential: MetaDemoFieldReport & {
    type?: string | null
    is_valid?: boolean | null
    expires_at?: number | null
    scopes?: string[]
    app_id_matches?: boolean | null
    management?: MetaDemoScopeTarget
    messaging?: MetaDemoScopeTarget
  }
}

// ── POST /api/whatsapp/meta/onboarding/start ─────────────────────────────────
// Resposta inclui App ID, Config ID, state e expires_at (TTL da sessão).
// App secret nunca aparece aqui.
// Contrato real: start.js linha 103-108.

export interface OnboardingStartResponse {
  state:      string
  app_id:     string
  config_id:  string
  expires_at: string   // ISO-8601 — TTL da sessão de onboarding (now + 10 min)
}

// ── POST /api/whatsapp/meta/onboarding/complete ───────────────────────────────
// Payload enviado pelo frontend ao encerrar o Embedded Signup.
// company_id NÃO pertence a este payload — o backend extrai via JWT/guard.
//
// waba_id é opcional:
//   presente  → caminho normal (FINISH chegou com wabaId)
//   ausente   → caminho discovery (FINISH não chegou; backend usa debug_token)

export interface OnboardingCompletePayload {
  state:             string
  code:              string
  waba_id?:          string   // opcional — ausente no caminho discovery
  phone_number_id?:  string
}

// Subconjunto da instância retornado por complete.js (linhas 325-332).
// O backend constrói explicitamente somente estes 6 campos na resposta —
// display_name, created_at e updated_at NÃO são retornados pelo complete.
// Usar MetaWhatsAppInstance aqui seria incorreto (9 campos obrigatórios).

export interface OnboardingCompleteInstance {
  id:              string
  phone_number_id: string
  waba_id:         string
  phone_number:    string | null
  verified_name:   string | null
  status:          MetaWhatsAppInstanceStatus
}

// Resposta de conclusão do onboarding.

export interface OnboardingCompleteResponse {
  instance: OnboardingCompleteInstance
}

// ── S7: Seleção de WABA ───────────────────────────────────────────────────────
// Usada quando /complete retorna status: 'selection_required' (múltiplos WABAs
// acessíveis). O frontend apresenta a lista ao usuário e chama /resolve-waba
// com o índice escolhido + continuation_token.
//
// index: identificador opaco da opção no backend — enviar como selected_index.
//        NÃO assumir sequencialidade — validar via options.some(o => o.index === idx).
// label: número de telefone formatado para exibição (ex: "+55 11 99999-9999").
// name:  verified_name se disponível — null se ausente.

export interface MetaWabaSelectionOption {
  index: number
  label: string
  name:  string | null
}

// Resultado discriminado de completeOnboarding.
//   connected  → fluxo concluído; instance disponível para uso.
//   selection  → usuário precisa escolher WABA/número antes de prosseguir.

export type CompleteResult =
  | { kind: 'connected'; instance: OnboardingCompleteInstance }
  | { kind: 'selection'; continuation_token: string; options: MetaWabaSelectionOption[] }

// ── OnboardingStep ────────────────────────────────────────────────────────────
// Máquina de estados do fluxo Embedded Signup Meta.
// Usada pelo hook useMetaOnboarding (1D.2) e pelo painel MetaWhatsAppPanel (1D.3).
//
// Fluxo normal:
//   idle → loading_session → ready → popup_open → completing → idle
//
// Fluxo selection (múltiplos WABAs):
//   completing → awaiting_selection → resolving_selection → idle
//
// Erros levam de qualquer estado para idle + onboardingError preenchido.
// CANCEL do Meta leva para idle sem erro.

export type OnboardingStep =
  | 'idle'                  // sem sessão pré-criada (estado inicial)
  | 'loading_session'       // POST /start em andamento no mount do painel
  | 'ready'                 // sessão + SDK prontos — botão habilitado
  | 'popup_open'            // FB.login aberto — aguardando code + waba_id
  | 'completing'            // POST /complete em andamento
  | 'awaiting_selection'    // aguardando seleção explícita do usuário (múltiplos WABAs)
  | 'resolving_selection'   // POST /resolve-waba em andamento

// ── Provider view-model ───────────────────────────────────────────────────────
// Tipo de apresentação/routing no frontend.
// NÃO representa unificação de tabelas, autenticação ou credenciais.
// provider_token, waba_id, phone_number_id e credentials nunca pertencem aqui.

export type WhatsAppProvider = 'uazapi' | 'meta'

export interface WhatsAppChatInstance {
  id:          string
  provider:    WhatsAppProvider
  /** Nome para exibição: display_name, phone_number, verified_name ou id como fallback */
  label:       string
  phoneNumber: string | null
  status:      string
}

// ── META CHAT — Conversation ──────────────────────────────────────────────────
// Espelho dos campos públicos retornados por:
//   GET /api/whatsapp/meta/conversations
//
// Campos explicitamente excluídos pelo backend: company_id, meta_message_id.
// lead_id é o vínculo explícito CRM (leads.id); null = sem vínculo.
// O DTO NÃO faz JOIN com leads e NÃO inclui dados pessoais do lead.
// Nullability reflete o schema real: last_message_at e last_message_preview
// podem ser null em conversas sem mensagem ainda.

export interface MetaChatConversation {
  id:                   string
  instance_id:          string
  wa_id:                string
  contact_name:         string | null
  status:               'active' | 'archived'
  unread_count:         number
  last_message_at:      string | null   // ISO-8601 | null
  last_message_preview: string | null
  created_at:           string
  updated_at:           string
  lead_id:              number | null
  assigned_to?:         string | null
  // Foto do contato — enriquecida pelo backend via chat_contacts (MVP3F).
  // null quando não há correspondência por telefone na mesma company.
  profile_picture_url:  string | null
}

// ── META CHAT — Message ───────────────────────────────────────────────────────
// Espelho dos campos públicos retornados por:
//   GET /api/whatsapp/meta/conversations/:id/messages
//
// Campos explicitamente excluídos pelo backend: company_id, meta_message_id, updated_at.
// media_asset_id: usado internamente pelo backend para resolução de mídia; nunca exposto.
// delivery_status: enriquecido internamente via tracking outbound (MVP5.B1.1).
// message_type é string (não literal union) porque o MVP3A entrega 'text' e
// futuros tipos (image, document, etc.) serão adicionados sem breaking change.

// MVP4B.6C — DTO de mídia para templates IMAGE / VIDEO / DOCUMENT.
// MVP5.B3.2.C — inbound AUDIO reutiliza o mesmo shape.
// url = preview_url do asset (campo público do storage).
// type vem do file_type do asset — 'image' | 'video' | 'document' | 'audio'.
// Campos não expostos: media_asset_id, s3_key, company_id do asset, Meta media_id.
export interface MetaMessageMedia {
  type:      'image' | 'video' | 'document' | 'audio'
  url:       string | null
  filename:  string | null
  mime_type: string | null
  file_size: number | null
}

// Status público de entrega outbound. inbound e ausência de tracking → null.
export type MetaDeliveryStatus =
  | 'accepted'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'

// MVP4C.4C — botão histórico sanitizado do GET messages.
// Distinto de MetaTemplateButton (definição do picker: url / url_kind).
// Nunca inclui payload, parameter_values, wrapper v, nem components Graph.
export type MetaHistoricalTemplateButton =
  | {
      type:  'QUICK_REPLY'
      index: number
      text:  string
    }
  | {
      type:  'URL'
      index: number
      text:  string
      href:  string
    }
  | {
      type:         'PHONE_NUMBER'
      index:        number
      text:         string
      phone_number: string
    }
  | {
      type:  'COPY_CODE'
      index: number
      text:  string
    }

export interface MetaChatMessage {
  id:                 string
  conversation_id:    string
  instance_id:        string
  direction:          'inbound' | 'outbound'
  message_type:       string          // 'text' no MVP3A; 'template' no MVP4A; expansível sem breaking change
  body:               string
  provider_timestamp: string | null   // ISO-8601 | null
  created_at:         string
  // MVP4A — template metadata (nulos em mensagens de texto, presentes em template)
  template_name?:     string | null
  template_language?: string | null
  // MVP4B.6C — mídia de header de template; null para mensagens sem mídia
  media:              MetaMessageMedia | null
  // MVP4C.4C — snapshot histórico; null em mensagens antigas ou sem botões
  template_buttons:   MetaHistoricalTemplateButton[] | null
  // MVP5.B1.1 — entrega outbound. inbound / sem tracking → null.
  // Opcional para compatibilidade com mocks e mensagens em memória anteriores.
  delivery_status?:   MetaDeliveryStatus | null
  // Código público da falha. Só vem quando delivery_status é failed e o número é válido.
  failure_code?:      number | null
  reply_to?: {
    id: string
    body: string | null
    direction: 'inbound' | 'outbound'
    message_type: string
  } | null
  reply_unavailable?: boolean
  reactions?: Array<{ emoji: string; count: number; reacted_by_me: boolean }>
  my_reaction?: string | null
}

// ── Response shapes ───────────────────────────────────────────────────────────

export interface GetMetaConversationsResponse {
  conversations: MetaChatConversation[]
}

export interface CustomerServiceWindow {
  state: 'open' | 'closed' | 'unknown'
  expiresAt: string | null
}

export interface GetMetaMessagesResponse {
  messages: MetaChatMessage[]
  customerServiceWindow?: CustomerServiceWindow
}

// ── POST /api/whatsapp/meta/messages/send ─────────────────────────────────────
// Resposta de envio bem-sucedido de mensagem de texto Meta WhatsApp (MVP3D).
//
// ok:         sempre true em respostas 200 (garante fail-closed no service).
// message_id: wamid retornado pela Graph API (identificador opaco Meta).
//
// Contrato do payload de ENVIO (side frontend → backend):
//   company_id:      UUID da empresa — extraído via JWT/guard pelo backend
//   instance_id:     UUID da instância Meta
//   conversation_id: UUID da conversa — o backend resolve o destinatário (wa_id)
//                    server-side a partir deste campo. `to` nunca vai no payload.
//   message.type:    'text'
//   message.text.body: conteúdo da mensagem
//
// Erros distintos retornados pelo backend (propagados como err.message):
//   invalid_request         → campos inválidos/ausentes
//   invalid_message         → rejeitado pela Graph API (ex: 131047 window expirada)
//   instance_not_found      → instância inexistente ou outro tenant
//   conversation_not_found  → conversa inexistente, outro tenant ou outra instance
//   instance_not_connected  → instância sem status 'connected'
//   credential_unavailable  → token ausente ou decrypt falhou
//   send_persistence_failed → Graph aceitou, mas falhou ao salvar localmente
//                             ⚠ NÃO reenviar — mensagem pode já ter sido entregue
//   provider_error          → Graph rejeitou (502)
//   provider_unavailable    → timeout/rede com Graph (503)
//   internal_error          → erro interno inesperado

export interface MetaSendMessageResponse {
  ok:         true
  message_id: string
}

export interface MetaSendAudioResponse {
  ok: true
}

// =============================================================================
// MVP4A — MESSAGE TEMPLATES
//
// Tipos para o contrato de templates textuais retornados por:
//   GET  /api/whatsapp/meta/templates
//   POST /api/whatsapp/meta/messages/send-template
//
// Apenas templates aprovados (status=APPROVED) são retornados pela API.
// buttons é o DTO sanitizado do backend (index/type/text/url_kind).
// Carousel e authentication continuam fora deste contrato.
// =============================================================================

// ── Formato dos parâmetros do template ───────────────────────────────────────
// POSITIONAL: parâmetros por posição ({1}, {2}, ...) — legado Meta
// NAMED:      parâmetros por nome ({{name}}, {{code}}, ...) — padrão atual

export type MetaTemplateParameterFormat = 'POSITIONAL' | 'NAMED'

// ── Parâmetro de preenchimento do template ────────────────────────────────────
// Extraído pelo templateEngine.js — espelha a tabela meta_template_parameters.

export interface MetaTemplateParameter {
  component: 'HEADER' | 'BODY'
  key:       string        // nome do parâmetro (ex: 'name', '1')
  position:  number | null // 1-indexed para POSITIONAL, null para NAMED
  example:   string | null // exemplo de valor (pode ser null)
}

// ── Componente do template (Graph API raw) ────────────────────────────────────
// Os campos type e text cobrem HEADER e BODY textuais.
// Campos adicionais são preservados via index signature sem modelagem profunda.

export interface MetaTemplateComponent {
  type:     string
  format?:  string
  text?:    string
  [key: string]: unknown
}

// ── Botão sanitizado do template (MVP4C.2C) ──────────────────────────────────
// Espelha o DTO top-level do GET. Nunca inclui payload, phone_number
// nem component Graph de runtime.

export interface MetaTemplateButton {
  index:      number
  type:       string
  text?:      string
  url?:       string
  url_kind?:  'static' | 'dynamic' | 'unknown'
  phone_number?: string
}

export interface MetaTemplateQualityScore {
  score: string | null
  date:  number | null
}

// ── Template de mensagem completo ─────────────────────────────────────────────
// Retornado pelo endpoint GET /templates após análise do templateEngine.
// MVP4B.3: header_media_format classifica o tipo de mídia do HEADER.
//   null            → sem HEADER de mídia (TEXT ou ausente)
//   'IMAGE'         → HEADER IMAGE (suportado desde MVP4B.2)
//   'VIDEO'         → HEADER VIDEO (suportado desde MVP4B.2)
//   'DOCUMENT'      → HEADER DOCUMENT (suportado desde MVP4B.2)
// O envio real de mídia e o campo asset_id pertencem à etapa 4B.4.

export type MetaTemplateGraphStatus =
  | 'APPROVED'
  | 'PENDING'
  | 'REJECTED'
  | 'PAUSED'
  | 'DISABLED'
  | 'IN_APPEAL'
  | 'PENDING_DELETION'

export type MetaTemplateAdminStatusFilter = MetaTemplateGraphStatus | 'ALL'

export interface MetaWhatsAppTemplate {
  id:                  string
  name:                string
  language:            string
  status:              'APPROVED'
  category:            string
  parameter_format:    MetaTemplateParameterFormat
  components:          MetaTemplateComponent[]
  parameters:          MetaTemplateParameter[]
  supported:           boolean
  unsupported_reason:  string | null
  header_media_format: 'IMAGE' | 'VIDEO' | 'DOCUMENT' | null  // MVP4B.3
  buttons:             MetaTemplateButton[]                   // MVP4C.2C
}

// ── Resposta de listagem de templates ────────────────────────────────────────

export interface GetMetaTemplatesResponse {
  templates:   MetaWhatsAppTemplate[]
  next_cursor: string | null
}

export interface MetaAdminWhatsAppTemplate extends Omit<MetaWhatsAppTemplate, 'status'> {
  status:           MetaTemplateGraphStatus
  rejected_reason?: string | null
  quality_score?:   MetaTemplateQualityScore | null
}

export interface GetMetaAdminTemplatesResponse {
  templates:   MetaAdminWhatsAppTemplate[]
  next_cursor: string | null
}

export interface MetaCreateTemplateInput {
  companyId: string
  instanceId: string
  name: string
  language: string
  category: 'UTILITY' | 'MARKETING'
  header_text?: string
  header_format?: 'NONE' | 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT'
  header_media_asset_id?: string
  body_text: string
  footer_text?: string
  buttons?: Array<Record<string, unknown>>
  examples?: {
    header?: Record<string, string>
    body?: Record<string, string>
  }
}

export interface MetaCreateTemplateResponse {
  id: string
  name: string
  language: string
  status: MetaTemplateGraphStatus
  category: string
  message?: string
}

// ── Valores dos parâmetros fornecidos pelo agente no picker ──────────────────
// Espelha a estrutura aceita pelo backend send-template.js.
// header é opcional (templates sem componente HEADER não o enviam).

export interface MetaTemplateParameterValues {
  header?: Record<string, string>
  body:    Record<string, string>
  url?:    Record<string, string>  // suffix por index; nunca URL completa
  coupon?: Record<string, string>  // código promocional por index; não é o exemplo do template
}

// ── Resposta de envio de template ────────────────────────────────────────────
// Erros distintos retornados pelo backend (propagados como err.message):
//   template_not_found           → template inexistente na Graph API
//   template_language_not_found  → idioma inválido para o template
//   template_unsupported         → template não suportado (ex: botões, carousel)
//   template_params_mismatch     → parâmetros enviados não batem com o template
//   provider_unavailable         → timeout/rede com Graph
//   provider_error               → Graph rejeitou com erro
//   send_persistence_failed      → Graph aceitou, falhou ao salvar localmente
//                                  ⚠ NÃO reenviar
// MVP4B — erros de media template:
//   media_header_required        → template IMAGE/VIDEO/DOCUMENT sem asset
//   media_header_unexpected      → template textual com asset
//   media_asset_not_found        → asset inexistente ou outro tenant
//   media_asset_too_large        → tamanho acima do limite Meta
//   media_asset_type_unknown     → MIME real não reconhecido
//   media_asset_type_unsupported → MIME real não suportado pelo Meta
//   media_asset_type_mismatch    → MIME real diverge do header_media_format
//   media_provider_unavailable   → falha de storage (download) ou upload /media

export interface MetaSendTemplateResponse {
  ok:         true
  message_id: string
}

// =============================================================================
// MVP4B.4D.2C — Meta Media Picker unificado (CML + LMU)
// =============================================================================

/** Tipo de media aceito como HEADER de template Meta. */
export type MetaMediaType = 'IMAGE' | 'VIDEO' | 'DOCUMENT'

/** Tabela de origem do asset no picker unificado. */
export type MetaMediaPickerSource = 'company_media_library' | 'lead_media_unified'

/**
 * Item retornado pelo picker unificado (GET /api/whatsapp/meta/media/picker).
 *
 * picker_id opaco: 'cml:<uuid>' (já em company_media_library) ou
 *                  'lmu:<uuid>' (em lead_media_unified — exige import antes do send).
 *
 * NUNCA contém: s3_key, source_ref, bucket, credentials, lead_id.
 */
export interface MetaMediaPickerItem {
  picker_id:   `cml:${string}` | `lmu:${string}`
  source:      MetaMediaPickerSource
  filename:    string
  media_type:  MetaMediaType
  mime_type:   string
  file_size:   number
  preview_url: string | null
}

export interface GetMetaMediaPickerResponse {
  items:     MetaMediaPickerItem[]
  truncated: boolean
}
