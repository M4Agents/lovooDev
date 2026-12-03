// =====================================================
// TRIGGER EVALUATOR (JavaScript)
// Lógica pura de avaliação de condições de trigger.
// Sem Supabase, sem estado, sem efeitos colaterais.
// =====================================================

// Valor canônico do campo entryPointConversionSource da Uazapi para mensagens
// geradas via link click-to-chat. Centralizado aqui para evitar hardcode repetido.
const CLICK_TO_CHAT_LINK_SOURCE = 'click_to_chat_link'

function matchesTriggerConditions(flow, event) {
  const startNode = (flow.nodes || []).find(node => node.type === 'start')
  if (!startNode) return false

  const triggers = startNode.data?.triggers || []
  if (triggers.length === 0) return false

  const operator = startNode.data?.triggerOperator || flow.trigger_operator || 'OR'
  const relevantTriggers = triggers.filter(t => t.enabled && t.type === event.type)
  if (relevantTriggers.length === 0) return false

  const results = relevantTriggers.map(trigger => {
    switch (event.type) {
      case 'lead.created':              return matchesLeadCreated(trigger, event.data)
      case 'opportunity.stage_changed': return matchesOpportunityStageChanged(trigger, event.data)
      case 'opportunity.created':       return matchesOpportunityCreated(trigger, event.data)
      case 'opportunity.won':           return matchesOpportunityWon(trigger, event.data)
      case 'opportunity.lost':          return matchesOpportunityLost(trigger, event.data)
      case 'opportunity.owner_assigned':
      case 'opportunity.owner_removed': return matchesOpportunityOwner(trigger, event.data)
      case 'tag.added':
      case 'tag.removed':               return matchesTag(trigger, event.data)
      case 'message.received':          return matchesMessageReceived(trigger, event.data)
      // Nuvemshop — cases explícitos para auditabilidade e filtros futuros
      case 'nuvemshop.popup_signup':       return matchesNuvemshopPopupSignup(trigger, event.data)
      case 'nuvemshop.checkout_abandoned': return matchesNuvemshopCheckoutAbandoned(trigger, event.data)
      case 'nuvemshop.order_created':
      case 'nuvemshop.order_paid':
      case 'nuvemshop.order_cancelled':
      case 'nuvemshop.order_fulfilled':
      case 'nuvemshop.order_packed':
      case 'nuvemshop.order_delivered':   return true // sem filtros na v1
      // Calendário — Fase 2 (event-based, endpoint-driven)
      // matchesCalendarActivity é reutilizável para todos os calendar.*
      case 'calendar.activity_created':    return matchesCalendarActivity(trigger, event.data)
      // Calendário — Fase 3 (state-transition events)
      case 'calendar.activity_completed':
      case 'calendar.activity_cancelled':
      case 'calendar.activity_rescheduled':
      case 'calendar.activity_assigned':   return matchesCalendarActivity(trigger, event.data)
      // Calendário — Fase 4 (temporal/cron — due_soon e overdue)
      // Para eventos originados pelo cron, a elegibilidade temporal já foi verificada
      // antes de chegar aqui. matchesCalendarActivity aplica apenas os filtros
      // de activity_type e priority configurados no trigger.
      case 'calendar.activity_due_soon':
      case 'calendar.activity_overdue':    return matchesCalendarActivity(trigger, event.data)
      default: return true
    }
  })

  if (operator === 'AND') return results.every(r => r === true)
  return results.some(r => r === true)
}

// lead.created — filtro opcional por origem (source)
function matchesLeadCreated(trigger, eventData) {
  const config = trigger.config || {}
  if (config.source && config.source !== 'any') {
    return eventData?.source === config.source
  }
  return true
}

function matchesOpportunityStageChanged(trigger, eventData) {
  const config = trigger.config || {}
  if (config.funnelId    && config.funnelId    !== eventData?.opportunity?.funnel_id) return false
  if (config.toStageId   && config.toStageId   !== eventData?.new_stage)              return false
  if (config.fromStageId && config.fromStageId !== eventData?.old_stage)              return false
  if (config.minValue    && eventData?.opportunity?.value < config.minValue)          return false
  if (config.maxValue    && eventData?.opportunity?.value > config.maxValue)          return false
  return true
}

function matchesOpportunityCreated(trigger, eventData) {
  const config = trigger.config || {}
  if (config.funnelId       && config.funnelId       !== eventData.opportunity?.funnel_id) return false
  if (config.initialStageId && config.initialStageId !== eventData.opportunity?.stage_id)  return false
  if (config.minValue && eventData.opportunity?.value < config.minValue) return false
  if (config.maxValue && eventData.opportunity?.value > config.maxValue) return false
  return true
}

function matchesOpportunityWon(trigger, eventData) {
  const config = trigger.config || {}
  if (config.funnelId && config.funnelId !== eventData.opportunity?.funnel_id) return false
  if (config.minValue && eventData.opportunity?.value < config.minValue)       return false
  if (config.maxValue && eventData.opportunity?.value > config.maxValue)       return false
  return true
}

function matchesOpportunityLost(trigger, eventData) {
  const config = trigger.config || {}
  if (config.funnelId  && config.funnelId  !== eventData.opportunity?.funnel_id) return false
  if (config.lostReason && config.lostReason !== eventData.lost_reason)          return false
  if (config.minValue  && eventData.opportunity?.value < config.minValue)        return false
  if (config.maxValue  && eventData.opportunity?.value > config.maxValue)        return false
  return true
}

function matchesOpportunityOwner(trigger, eventData) {
  const config = trigger.config || {}
  if (config.funnelId && config.funnelId !== eventData.opportunity?.funnel_id) return false
  if (config.ownerId  && config.ownerId  !== eventData.owner_id)               return false
  return true
}

function matchesTag(trigger, eventData) {
  const config = trigger.config || {}
  if (config.tagId && config.tagId !== eventData.tag_id) return false
  return true
}

// Normaliza texto: lowercase + remove acentos
function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}

// Extrai flags PCRE inline do início do padrão para uso em RegExp do JavaScript.
// Suporta apenas flags válidas no JS: i, m, s.
// Ex: "(?i)padrão"  → { cleanPattern: "padrão", flags: "i" }
// Ex: "(?im)padrão" → { cleanPattern: "padrão", flags: "im" }
// Ex: "padrão"      → { cleanPattern: "padrão", flags: "" }
function extractInlineFlags(pattern) {
  const match = pattern.match(/^\(\?([ims]+)\)([\s\S]*)$/)
  if (!match) return { cleanPattern: pattern, flags: '' }
  const rawFlags = match[1]
  const cleanPattern = match[2]
  const flags = [...new Set(rawFlags.split('').filter(f => 'ims'.includes(f)))].join('')
  return { cleanPattern, flags }
}

function matchesMessageReceived(trigger, eventData) {
  const config = trigger.config || {}

  // Proteção contra loop: ignorar mensagens que não são do lead (outbound, agente, sistema)
  // Tolerante à ausência dos campos — só rejeita quando há indicativo explícito
  if (eventData.direction === 'outbound')        return false
  if (eventData.from_agent === true)             return false
  if (eventData.sender_type === 'agent')         return false
  if (eventData.sender_type === 'system')        return false
  if (eventData.origin === 'system')             return false
  if (eventData.is_from_me === true)             return false

  // ── Filtro de canal ─────────────────────────────────────────────────────
  // config.channel ausente → retrocompatibilidade → 'whatsapp' (nunca 'any')
  // 'instagram' deve ser configurado EXPLICITAMENTE.
  // 'any' só vale quando definido de forma explícita no config.
  const configuredChannel = config.channel ?? 'whatsapp'

  if (
    configuredChannel !== 'any' &&
    eventData.channel !== configuredChannel
  ) {
    return false
  }

  // ── Filtro por instância / conexão ──────────────────────────────────────
  // WhatsApp: validar instance_id configurado
  if (configuredChannel === 'whatsapp' || configuredChannel === 'any') {
    if (config.instanceId && config.instanceId !== eventData.instance_id) return false
  }

  // API Oficial: conexão obrigatória. Sem instanceId não casa nenhuma mensagem,
  // para um fluxo Meta não capturar todas as conexões da empresa.
  if (configuredChannel === 'meta') {
    if (!config.instanceId || config.instanceId !== eventData.instance_id) return false
  }

  // Instagram: validar connection_id configurado
  // Impede que um flow da conta A processe mensagens da conta B da mesma empresa.
  if (configuredChannel === 'instagram' || configuredChannel === 'any') {
    if (
      config.connectionId &&
      config.connectionId !== (eventData.connection_id ?? eventData.instance_id)
    ) {
      return false
    }
  }
  // ────────────────────────────────────────────────────────────────────────

  // Filtro por tipo de sessão: só dispara em novas conversas
  // Somente bloqueia se o dispatcher explicitamente marcou is_new_conversation = false
  if (config.sessionControl === 'new_conversation' && eventData.is_new_conversation === false) return false

  const comparisonType = config.comparisonType || config.keywordMatch || 'contains'

  // Filtro especial: mensagem gerada por link click-to-chat.
  // Não usa keywords — dispara apenas quando entry_point_source === CLICK_TO_CHAT_LINK_SOURCE.
  // null é tratado como "não veio de link" (versões antigas da Uazapi ou integrações sem metadata).
  if (comparisonType === 'link_origin') {
    if (eventData.entry_point_source !== CLICK_TO_CHAT_LINK_SOURCE) return false
    return true
  }

  // Filtro por palavras-chave / expressão regular
  // Fallback hardened: Array.isArray evita aceitar objeto ou string corrompida do JSONB
  const keywords = Array.isArray(config.keywords)
    ? config.keywords
    : config.keyword
      ? [config.keyword]
      : []

  if (keywords.length > 0) {
    const rawText = String(eventData.text || eventData.message_text || '')

    if (comparisonType === 'regex') {
      // Regex: testar contra texto bruto (não normalizado) para respeitar acentos da expressão.
      // keywords[0] é o único padrão — múltiplos padrões regex não são suportados.
      const pattern = keywords[0] || ''
      if (!pattern) return true
      if (pattern.length > 500) return false
      try {
        const { cleanPattern, flags } = extractInlineFlags(pattern)
        const re = new RegExp(cleanPattern, flags)
        if (!re.test(rawText)) return false
      } catch (_e) {
        // Regex inválida: não disparar (fail-safe)
        return false
      }
    } else {
      // Para contains / equals / all: normalizar texto e keywords (lowercase + sem acentos)
      const text = normalizeText(rawText)
      const normalizedKeywords = keywords.map(normalizeText)

      if (comparisonType === 'equals') {
        if (!normalizedKeywords.some(kw => text === kw)) return false
      } else if (comparisonType === 'all') {
        if (!normalizedKeywords.every(kw => text.includes(kw))) return false
      } else {
        // 'contains' e qualquer outro valor: mensagem deve conter ao menos uma keyword
        if (!normalizedKeywords.some(kw => text.includes(kw))) return false
      }
    }
  }

  return true
}

// ---------------------------------------------------------------------------
// calendar.activity_* — filtros por activity_type, priority e assigned_to
//
// Reutilizável para todos os triggers calendar.* (Fases 2–4+).
// Regra: campo não configurado → não restringe.
//        campo configurado     → atividade precisa corresponder.
//
// Aceita valor único (string) ou array de valores permitidos.
// ---------------------------------------------------------------------------
function matchesCalendarActivity(trigger, eventData) {
  const config   = trigger.config || {}
  const activity = eventData?.activity || {}

  // ── Filtro por activity_type ─────────────────────────────────────────────
  if (config.activity_type !== undefined && config.activity_type !== null && config.activity_type !== '') {
    const allowedTypes = Array.isArray(config.activity_type)
      ? config.activity_type
      : [config.activity_type]
    if (allowedTypes.length > 0 && !allowedTypes.includes(activity.activity_type)) return false
  }

  // ── Filtro por priority ──────────────────────────────────────────────────
  if (config.priority !== undefined && config.priority !== null && config.priority !== '') {
    const allowedPriorities = Array.isArray(config.priority)
      ? config.priority
      : [config.priority]
    if (allowedPriorities.length > 0 && !allowedPriorities.includes(activity.priority)) return false
  }

  // ── Filtro por assigned_to (UUID exato) ──────────────────────────────────
  if (config.assigned_to !== undefined && config.assigned_to !== null && config.assigned_to !== '') {
    if (config.assigned_to !== activity.assigned_to) return false
  }

  return true
}

// nuvemshop.checkout_abandoned — filtro opcional por valor mínimo do carrinho
function matchesNuvemshopPopupSignup(trigger, eventData) {
  const config = trigger.config || {}
  if (config.storeId && String(config.storeId) !== String(eventData?.store_id ?? '')) return false
  if (config.campaignId && String(config.campaignId) !== String(eventData?.campaign_id ?? '')) return false
  return true
}

function matchesNuvemshopCheckoutAbandoned(trigger, eventData) {
  const config = trigger.config || {}
  if (config.minCartTotal && Number(eventData?.cart_total) < Number(config.minCartTotal)) return false
  return true
}

export {
  CLICK_TO_CHAT_LINK_SOURCE,
  matchesTriggerConditions,
  matchesLeadCreated,
  matchesOpportunityStageChanged,
  matchesOpportunityCreated,
  matchesOpportunityWon,
  matchesOpportunityLost,
  matchesOpportunityOwner,
  matchesTag,
  matchesMessageReceived,
  matchesNuvemshopPopupSignup,
  matchesNuvemshopCheckoutAbandoned,
  matchesCalendarActivity,
  normalizeText,
  extractInlineFlags,
}
