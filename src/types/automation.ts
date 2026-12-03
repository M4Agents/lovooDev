// =====================================================
// TYPES: SISTEMA DE AUTOMAÇÃO (FLOW BUILDER)
// Data: 13/03/2026
// Objetivo: Types TypeScript para o sistema de automação
// =====================================================

// =====================================================
// INTERFACES PRINCIPAIS
// =====================================================

export interface TriggerConfig {
  id: string
  type: string
  label: string
  description?: string
  icon?: string
  config?: Record<string, any>
  enabled: boolean
}

export interface AutomationFlow {
  id: string
  company_id: string
  name: string
  description?: string
  category?: string
  
  // Definição do Fluxo
  nodes: FlowNode[]
  edges: FlowEdge[]
  variables?: Record<string, any>
  
  // Configuração de Gatilhos (Múltiplos)
  triggers: TriggerConfig[]
  trigger_operator: 'OR' | 'AND'  // Operador lógico entre gatilhos
  
  // Campos legados (manter compatibilidade)
  trigger_type?: string
  trigger_config?: Record<string, any>
  
  // Controle
  is_active: boolean
  
  // Limites
  max_executions_per_day?: number
  max_executions_per_lead?: number
  
  // Horário de Funcionamento
  business_hours_only: boolean
  allowed_days_of_week?: number[]
  start_time?: string
  end_time?: string
  
  // Estatísticas
  execution_count: number
  success_count: number
  error_count: number
  last_executed_at?: string
  
  /** TRUE quando o fluxo excede o limite max_automation_flows do plano (contagem de flows ativos). */
  is_over_plan?: boolean

  // Auditoria
  created_by?: string
  created_at: string
  updated_at: string
}

// Tipagem dedicada ao nó keyword_router
export interface KeywordRouterRule {
  id: string
  handle: string       // sempre "route-{id}" — estável durante toda a vida da regra
  label: string
  keywords: string[]
}

export interface KeywordRouterConfig {
  comparisonType: 'contains' | 'equals'
  caseSensitive: boolean
  rules: KeywordRouterRule[]
}

export interface FlowNode {
  id: string
  type: 'trigger' | 'action' | 'condition' | 'message' | 'delay' | 'end' | 'distribution' | 'keyword_router'
  position: { x: number; y: number }
  data: {
    label: string
    config: Record<string, any>
    icon?: string
    color?: string
  }
}

export interface FlowEdge {
  id: string
  source: string
  target: string
  sourceHandle?: string
  targetHandle?: string
  label?: string
  animated?: boolean
  style?: React.CSSProperties
}

export interface AutomationExecution {
  id: string
  flow_id: string
  company_id: string
  
  // Contexto
  trigger_data: Record<string, any>
  lead_id?: number
  opportunity_id?: string
  
  // Estado
  status: 'running' | 'completed' | 'failed' | 'paused'
  current_node_id?: string
  
  // Dados
  variables?: Record<string, any>
  executed_nodes?: Array<{
    node_id: string
    executed_at: string
    status: string
    output?: any
  }>
  
  // Resultado
  error_message?: string
  error_node_id?: string
  
  // Timing
  started_at: string
  completed_at?: string
  paused_at?: string
  resume_at?: string
  duration_ms?: number
}

export interface AutomationLog {
  id: string
  execution_id: string
  flow_id: string
  company_id: string
  
  // Detalhes
  node_id: string
  node_type: string
  action: string
  
  // Resultado
  status: 'success' | 'error' | 'skipped'
  input_data?: Record<string, any>
  output_data?: Record<string, any>
  error_message?: string
  
  // Timing
  executed_at: string
  duration_ms?: number
}

export interface AutomationSchedule {
  id: string
  // Nullable após migration 20260801170000: schedules de delay continuam
  // preenchendo flow_id; schedules de evento externo (instagram_dm_received)
  // têm flow_id = null até o cron resolver o flow no processamento.
  flow_id: string | null
  // Nullable: preenchido apenas quando o schedule está vinculado a uma
  // execution existente (ex.: delay). null para novos eventos externos.
  execution_id: string | null
  company_id: string
  
  // Agendamento
  scheduled_for: string
  trigger_data: Record<string, any>
  
  // Status — alinhado com CHECK constraint do banco:
  // automation_schedules_status_check: pending|processing|processed|failed
  status: 'pending' | 'processing' | 'processed' | 'failed'
  executed_at?: string
  
  // Referência polimórfica por entity_type:
  //   delay_resume / delay_response_timeout → entity_id = node.id
  //   instagram_dm_received                → entity_id = ig_message_id
  entity_type?: string
  entity_id?: string
  
  created_at: string
}

export interface AutomationTemplate {
  id: string
  company_id?: string
  
  // Identificação
  name: string
  description?: string
  category?: string
  
  // Template
  nodes: FlowNode[]
  edges: FlowEdge[]
  trigger_type: string
  trigger_config?: Record<string, any>
  
  // Controle
  is_public: boolean
  is_system: boolean
  
  // Estatísticas
  usage_count: number
  rating?: number
  
  // Metadados
  tags?: string[]
  preview_image_url?: string
  
  created_at: string
  updated_at: string
}

// =====================================================
// TYPES PARA FORMULÁRIOS
// =====================================================

export interface CreateFlowForm {
  name: string
  description?: string
  category?: string
  triggers?: TriggerConfig[]
  // Campos legados
  trigger_type?: string
  trigger_config?: Record<string, any>
}

export interface UpdateFlowForm {
  name?: string
  description?: string
  category?: string
  is_active?: boolean
  max_executions_per_day?: number
  max_executions_per_lead?: number
  business_hours_only?: boolean
  allowed_days_of_week?: number[]
  start_time?: string
  end_time?: string
}

export interface SaveFlowForm {
  nodes: FlowNode[]
  edges: FlowEdge[]
  variables?: Record<string, any>
}

// =====================================================
// TYPES PARA API RESPONSES
// =====================================================

export interface AutomationApiResponse<T = any> {
  success: boolean
  data?: T
  error?: string
  message?: string
}

export interface FlowsResponse extends AutomationApiResponse {
  data?: AutomationFlow[]
}

export interface FlowResponse extends AutomationApiResponse {
  data?: AutomationFlow
}

export interface ExecutionsResponse extends AutomationApiResponse {
  data?: AutomationExecution[]
}

export interface ExecutionResponse extends AutomationApiResponse {
  data?: AutomationExecution
}

export interface LogsResponse extends AutomationApiResponse {
  data?: AutomationLog[]
}

export interface TemplatesResponse extends AutomationApiResponse {
  data?: AutomationTemplate[]
}

export interface TemplateResponse extends AutomationApiResponse {
  data?: AutomationTemplate
}

// =====================================================
// TYPES PARA CONFIGURAÇÃO DE BLOCOS
// =====================================================

// =====================================================
// TYPES PARA TRIGGERS CONFIGURÁVEIS (FASE 7.5+)
// =====================================================

export type TriggerType = 
  | 'message.received'
  | 'message.sent'
  | 'lead.created'
  | 'tag.added'
  | 'tag.removed'
  | 'opportunity.created'
  | 'opportunity.stage_changed'
  | 'opportunity.won'
  | 'opportunity.lost'
  | 'opportunity.owner_assigned'
  | 'opportunity.owner_removed'
  | 'opportunity.restored'
  | 'manual.execution'
  | 'schedule.time'
  // Nuvemshop — visíveis apenas para empresas com integração (active ou disconnected)
  | 'nuvemshop.popup_signup'
  | 'nuvemshop.checkout_abandoned'
  | 'nuvemshop.order_created'
  | 'nuvemshop.order_paid'
  | 'nuvemshop.order_cancelled'
  | 'nuvemshop.order_fulfilled'
  | 'nuvemshop.order_packed'
  | 'nuvemshop.order_delivered'
  // Calendário — Fase 2 (event-based, criação)
  | 'calendar.activity_created'
  // Calendário — Fase 3 (state-transition events)
  | 'calendar.activity_completed'
  | 'calendar.activity_cancelled'
  | 'calendar.activity_rescheduled'
  | 'calendar.activity_assigned'
  // Calendário — Fase 4 (temporal/cron)
  | 'calendar.activity_due_soon'
  | 'calendar.activity_overdue'

export type ComparisonType = 
  | 'contains'
  | 'equals'
  | 'starts_with'
  | 'ends_with'
  | 'regex'
  | 'not_contains'
  | 'not_equals'
  | 'link_origin'

export type SessionControl = 
  | 'always'
  | 'if_not_active'
  | 'new_conversation'

export type LostReason = 
  | 'price'
  | 'timing'
  | 'competitor'
  | 'no_interest'
  | 'other'

export interface MessageReceivedTriggerConfig {
  triggerType: 'message.received'
  instanceId?: string
  instanceName?: string
  /**
   * Tipo de comparação da mensagem.
   * - 'contains' / 'equals' / 'regex' / 'all' → filtra por texto (keywords obrigatórias)
   * - 'link_origin' → dispara apenas quando a mensagem veio de link click-to-chat;
   *   keywords são ignoradas neste modo
   */
  comparisonType: ComparisonType
  keywords: string[]
  sessionControl: SessionControl
  listenGroups: boolean
  receiveMetadata: boolean
}

/**
 * Formato padrão de eventData para o trigger message.received.
 *
 * Todos os dispatchers (WhatsApp Uazapi, Cloud API, webchat, etc.) DEVEM
 * produzir este objeto ao disparar o evento. O triggerEvaluator.js usa os
 * campos de origem (direction, from_agent, sender_type, origin, is_from_me)
 * para evitar que automações disparem em mensagens outbound ou geradas
 * internamente pelo sistema (proteção anti-loop).
 *
 * Campos opcionais devem ser passados como null quando não disponíveis —
 * nunca omitidos — para que os guards do evaluator funcionem corretamente.
 *
 * @see api/lib/automation/dispatchMessageReceivedTrigger.js — contrato completo
 * @see api/lib/automation/triggerEvaluator.js — uso dos campos de origem
 */
export interface MessageReceivedEventData {
  /** ID do lead relacionado à mensagem */
  lead_id: string | null

  /** UUID da conversa no banco */
  conversation_id: string | null

  /** ID da instância de canal (ex: UUID do número WhatsApp) */
  instance_id?: string | null

  /** ID único da mensagem salva no banco */
  message_id?: string | null

  /** Conteúdo textual da mensagem */
  text?: string | null

  /** Canal de origem (ex: 'whatsapp', 'webchat') */
  channel?: string | null

  // ── Campos de origem (obrigatórios para proteção anti-loop) ──

  /**
   * Direção da mensagem.
   * - 'inbound'  → veio do lead
   * - 'outbound' → enviada pela plataforma ou agente
   */
  direction?: 'inbound' | 'outbound' | null

  /**
   * true se a mensagem foi gerada pelo agente de IA.
   * Combinado com direction para detectar loops.
   */
  from_agent?: boolean | null

  /**
   * Tipo do remetente.
   * - 'lead'   → contato externo
   * - 'agent'  → agente de IA
   * - 'system' → gerado internamente pelo sistema
   */
  sender_type?: 'lead' | 'agent' | 'system' | null

  /**
   * Canal/origem da mensagem.
   * Exemplos: 'whatsapp', 'webchat', 'api', 'system'
   */
  origin?: string | null

  /**
   * true se a mensagem foi enviada pela própria plataforma (outbound).
   * false se recebida externamente (inbound).
   */
  is_from_me?: boolean | null

  /**
   * Fonte de origem da mensagem vinda do payload da Uazapi.
   * - 'click_to_chat_link' → mensagem iniciada via link click-to-chat
   * - null                 → mensagem normal OU versão da Uazapi sem suporte ao campo
   * Avaliado pelo triggerEvaluator quando config.linkOriginFilter está definido.
   */
  entry_point_source?: string | null
}

// Gatilho: Oportunidade Criada
export interface OpportunityCreatedTriggerConfig {
  triggerType: 'opportunity.created'
  funnelId?: string
  funnelName?: string
  initialStageId?: string
  initialStageName?: string
  minValue?: number
  maxValue?: number
  source?: string
}

// Gatilho: Oportunidade Movida de Etapa
export interface OpportunityStageChangedTriggerConfig {
  triggerType: 'opportunity.stage_changed'
  funnelId: string
  funnelName: string
  fromStageId?: string
  fromStageName?: string
  toStageId: string
  toStageName: string
  minValue?: number
  maxValue?: number
}

// Gatilho: Oportunidade Ganha
export interface OpportunityWonTriggerConfig {
  triggerType: 'opportunity.won'
  funnelId?: string
  funnelName?: string
  minValue?: number
  maxValue?: number
}

// Gatilho: Oportunidade Perdida
export interface OpportunityLostTriggerConfig {
  triggerType: 'opportunity.lost'
  funnelId?: string
  funnelName?: string
  lostReason?: LostReason
  stageId?: string
  stageName?: string
  minValue?: number
  maxValue?: number
}

// Gatilho: Vendedor Atribuído
export interface OpportunityOwnerAssignedTriggerConfig {
  triggerType: 'opportunity.owner_assigned'
  funnelId?: string
  funnelName?: string
  ownerId?: string
  ownerName?: string
}

// Gatilho: Vendedor Removido
export interface OpportunityOwnerRemovedTriggerConfig {
  triggerType: 'opportunity.owner_removed'
  funnelId?: string
  funnelName?: string
}

// Gatilho: Oportunidade Restaurada
export interface OpportunityRestoredTriggerConfig {
  triggerType: 'opportunity.restored'
  previousStatus: 'won' | 'lost'
  funnelId?: string
  funnelName?: string
}

export interface TagTriggerConfig {
  triggerType: 'tag.added' | 'tag.removed'
  tagId?: string
  tagName?: string
}

export interface ScheduleTriggerConfig {
  triggerType: 'schedule.time'
  schedule: string
  timezone?: string
}

export type TriggerConfigUnion = 
  | MessageReceivedTriggerConfig
  | OpportunityCreatedTriggerConfig
  | OpportunityStageChangedTriggerConfig
  | OpportunityWonTriggerConfig
  | OpportunityLostTriggerConfig
  | OpportunityOwnerAssignedTriggerConfig
  | OpportunityOwnerRemovedTriggerConfig
  | OpportunityRestoredTriggerConfig
  | TagTriggerConfig
  | ScheduleTriggerConfig

export interface MessageConfig {
  message: string
  media_type?: 'image' | 'video' | 'audio' | 'document'
  media_url?: string
  caption?: string
  buttons?: Array<{
    id: string
    text: string
    action: 'reply' | 'url' | 'call'
    value: string
  }>
  variables?: boolean
  save_to_history?: boolean
}

export interface ActionConfig {
  action_type: 'create_opportunity' | 'move_opportunity' | 'change_opportunity_funnel' | 'create_activity' | 'update_lead' | 'add_tag' | 'remove_tag' | 'assign_owner' | 'update_opportunity'
  params: Record<string, any>
}

/** Tipo de desconto aceito em itens de oportunidade */
export type OpportunityDiscountType = 'fixed' | 'percent'

/** Item configurado em uma ação update_opportunity */
export interface UpdateOpportunityItem {
  productId?: string
  serviceId?: string
  quantity: number
  unitPrice?: number | null
  discountType: OpportunityDiscountType
  discountValue: number
}

/** Configuração completa da ação update_opportunity */
export interface UpdateOpportunityActionConfig {
  actionType: 'update_opportunity'
  fields?: {
    title?: string
    description?: string | null
    probability?: number
  }
  manageItems?: boolean
  itemsMode?: 'add' | 'replace'
  items?: UpdateOpportunityItem[]
}

export type ConditionType =
  | 'lead_field' | 'lead_tags' | 'lead_source' | 'lead_created_date'
  | 'last_interaction' | 'meta_window' | 'custom_field' | 'lead_count' | 'lead_score'
  | 'opportunity_stage' | 'opportunity_value' | 'opportunity_stage_duration'
  | 'opportunity_owner' | 'opportunity_close_date' | 'opportunity_probability'
  | 'pending_activities' | 'last_activity' | 'next_activity' | 'activity_completion_rate'
  | 'day_of_week' | 'time_of_day' | 'day_of_month' | 'period_of_year' | 'special_date'
  | 'message_engagement' | 'purchase_history' | 'website_behavior' | 'contact_attempts'
  | 'composite' | 'group' | 'not'

export interface SingleCondition {
  id: string
  type: ConditionType
  operator: string
  value?: any
  field?: string
  field_id?: string
  unit?: 'hours' | 'days' | 'weeks' | 'months'
  filters?: Record<string, any>
  tags?: string[]
  channel?: string
  instanceId?: string
  activity_type?: string
  entity?: string
}

export interface ConditionGroup {
  operator: 'AND' | 'OR'
  conditions: SingleCondition[]
}

export interface ConditionConfig {
  id?: string
  type?: ConditionType
  operator?: string
  value?: any
  field?: string
  field_id?: string
  unit?: 'hours' | 'days' | 'weeks' | 'months'
  filters?: Record<string, any>
  channel?: 'whatsapp' | 'meta'
  instanceId?: string
  logic?: 'AND' | 'OR'
  conditions?: SingleCondition[]
  groups?: ConditionGroup[]
  condition?: ConditionConfig
}

export interface DelayConfig {
  duration: number
  /** `seconds` é suportado no backend (delayHandler.js) e no formulário. */
  unit: 'seconds' | 'minutes' | 'hours' | 'days'
  business_hours_only?: boolean
  /**
   * Modo de espera do nó Delay.
   *
   * - Ausente ou `'time'` → comportamento legado: aguarda apenas o tempo configurado.
   *   Handles de saída: `next` (ou qualquer edge sem handle).
   * - `'time_or_response'` → novo modo: aguarda até o lead responder OU o tempo expirar.
   *   Handles de saída obrigatórios: `responded` (lead respondeu) e `timeout` (sem resposta).
   *
   * Flows antigos sem este campo devem ser tratados como `'time'` pelo executor e
   * pela validação — nunca forçar migration automática.
   */
  wait_mode?: 'time' | 'time_or_response'
  /**
   * Nome da variável onde a resposta do lead será salva (apenas no modo `time_or_response`).
   *
   * Opcional em todas as situações:
   * - `undefined` / `null` / `''` → resposta não é salva em variável.
   * - Qualquer string não-vazia → nome da variável de destino na execução.
   *
   * Não bloqueia publicação quando ausente ou vazio.
   */
  response_variable?: string | null
}

export interface DistributionConfig {
  method: 'round_robin' | 'availability' | 'workload' | 'region'
  users?: string[]
  skip_unavailable?: boolean
  max_leads_per_user?: number
  check_online_status?: boolean
  region_mappings?: Array<{
    region: string
    user_id: string
  }>
  default_user_id?: string
}

// =====================================================
// TYPES PARA HOOKS
// =====================================================

export interface UseAutomationFlowsReturn {
  flows: AutomationFlow[]
  loading: boolean
  error?: string
  selectedFlow?: AutomationFlow
  setSelectedFlow: (flowId: string) => void
  createFlow: (data: CreateFlowForm) => Promise<AutomationFlow>
  updateFlow: (id: string, data: UpdateFlowForm) => Promise<AutomationFlow>
  deleteFlow: (id: string) => Promise<void>
  saveFlowCanvas: (id: string, data: SaveFlowForm) => Promise<AutomationFlow>
  toggleFlowActive: (id: string, isActive: boolean) => Promise<void>
  refreshFlows: () => Promise<void>
}

export interface UseExecutionHistoryReturn {
  executions: AutomationExecution[]
  loading: boolean
  error?: string
  filters: {
    flow_id?: string
    status?: string
    lead_id?: number
    from_date?: string
    to_date?: string
  }
  setFilters: (filters: any) => void
  refreshExecutions: () => Promise<void>
}

export interface UseAutomationLogsReturn {
  logs: AutomationLog[]
  loading: boolean
  error?: string
  refreshLogs: () => Promise<void>
}

// =====================================================
// CONSTANTES
// =====================================================

export const AUTOMATION_CONSTANTS = {
  TRIGGER_TYPES: {
    LEAD_CREATED: 'lead.created',
    MESSAGE_RECEIVED: 'message.received',
    OPPORTUNITY_CREATED: 'opportunity.created',
    OPPORTUNITY_STAGE_CHANGED: 'opportunity.stage_changed',
    TAG_ADDED: 'tag.added',
    SCHEDULE_TIME: 'schedule.time'
  } as const,
  
  NODE_TYPES: {
    TRIGGER: 'trigger',
    ACTION: 'action',
    CONDITION: 'condition',
    MESSAGE: 'message',
    DELAY: 'delay',
    END: 'end',
    DISTRIBUTION: 'distribution',
    KEYWORD_ROUTER: 'keyword_router',
  } as const,
  
  EXECUTION_STATUS: {
    RUNNING: 'running',
    COMPLETED: 'completed',
    FAILED: 'failed',
    PAUSED: 'paused'
  } as const,
  
  LOG_STATUS: {
    SUCCESS: 'success',
    ERROR: 'error',
    SKIPPED: 'skipped'
  } as const,
  
  NODE_COLORS: {
    trigger: '#10B981',       // Verde
    action: '#3B82F6',        // Azul
    condition: '#F59E0B',     // Amarelo
    message: '#8B5CF6',       // Roxo
    delay: '#F97316',         // Laranja
    end: '#EF4444',           // Vermelho
    distribution: '#06B6D4',  // Ciano
    keyword_router: '#7C3AED' // Violeta
  } as const
} as const

// =====================================================
// HELPERS
// =====================================================

export const getNodeColor = (type: FlowNode['type']): string => {
  return AUTOMATION_CONSTANTS.NODE_COLORS[type] || '#6B7280'
}

export const getNodeIcon = (type: FlowNode['type']): string => {
  const icons: Record<FlowNode['type'], string> = {
    trigger: '⚡',
    action: '🎯',
    condition: '❓',
    message: '💬',
    delay: '⏱️',
    end: '🏁',
    distribution: '🔄',
    keyword_router: '🔀'
  }
  return icons[type] || '📦'
}

export const formatDuration = (ms: number): string => {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  if (ms < 3600000) return `${(ms / 60000).toFixed(1)}min`
  return `${(ms / 3600000).toFixed(1)}h`
}

export const validateFlowName = (name: string): { valid: boolean; error?: string } => {
  if (!name || name.trim().length === 0) {
    return { valid: false, error: 'Nome do fluxo é obrigatório' }
  }
  if (name.length > 255) {
    return { valid: false, error: 'Nome do fluxo deve ter no máximo 255 caracteres' }
  }
  return { valid: true }
}

export interface CompanyStats {
  totalFlows: number
  activeFlows: number
  totalExecutions: number
  successRate: number
}

export interface FlowStats {
  executionCount: number
  successCount: number
  errorCount: number
  successRate: number
  lastExecutedAt?: string
}

// Helper para validar fluxo
export const validateFlow = (flow: AutomationFlow): { valid: boolean; errors: string[] } => {
  const errors: string[] = []

  if (!flow.name || flow.name.trim() === '') {
    errors.push('Nome do fluxo é obrigatório')
  }

  if (!flow.trigger_type) {
    errors.push('Tipo de gatilho é obrigatório')
  }

  if (!flow.nodes || flow.nodes.length === 0) {
    errors.push('Fluxo deve ter pelo menos um bloco')
  }

  return {
    valid: errors.length === 0,
    errors
  }
}
