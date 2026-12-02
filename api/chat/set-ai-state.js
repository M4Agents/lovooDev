// =============================================================================
// POST /api/chat/set-ai-state
//
// Altera o estado da IA (ai_state) em uma conversa.
// Requer: caller autenticado, membro ativo da empresa, conversa pertence à empresa.
//
// TRANSIÇÕES PERMITIDAS:
//   ai_inactive → ai_active
//   ai_active   → ai_paused
//   ai_paused   → ai_active
//
// HANDOFF:
//   Após cada transição, INSERT imutável em agent_handoff_events.
//   Handoff_type derivado da transição:
//     ai_active   → ai_paused   => 'ai_to_human'
//     ai_paused   → ai_active   => 'human_to_ai'
//     ai_inactive → ai_active   => 'human_to_ai'
//
// MULTI-TENANT: company_id validado em todas as queries. Nunca confia no frontend.
// =============================================================================

import { createClient } from '../lib/supabaseClient.js';

const SUPABASE_URL     = 'https://etzdsywunlpbgxkphuil.supabase.co';
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false }
});

// Matriz de transições permitidas
const ALLOWED_TRANSITIONS = {
  ai_inactive: ['ai_active'],
  ai_active:   ['ai_paused', 'ai_inactive'],
  ai_paused:   ['ai_active', 'ai_inactive']
};

const VALID_STATES = ['ai_inactive', 'ai_active', 'ai_paused'];

// Handoff type por transição
const HANDOFF_TYPE_MAP = {
  'ai_active:ai_paused':    'ai_to_human',
  'ai_active:ai_inactive':  'ai_to_human',
  'ai_paused:ai_active':    'human_to_ai',
  'ai_paused:ai_inactive':  'ai_to_human',
  'ai_inactive:ai_active':  'human_to_ai'
};

// ── Validação de caller (JWT + membership) ────────────────────────────────────

async function validateCaller(req, companyId) {
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
  const authHeader = req.headers?.authorization;

  if (!authHeader || !String(authHeader).startsWith('Bearer ') || !anonKey) {
    return { ok: false, status: 401, error: 'Autenticação necessária' };
  }

  const callerClient = createClient(SUPABASE_URL, anonKey, {
    global: { headers: { Authorization: String(authHeader) } },
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const { data: { user }, error: authErr } = await callerClient.auth.getUser();
  if (authErr || !user) {
    return { ok: false, status: 401, error: 'Sessão inválida ou expirada' };
  }

  // Verificar membership ativa na empresa
  const { data: membership } = await callerClient
    .from('company_users')
    .select('role')
    .eq('user_id', user.id)
    .eq('company_id', companyId)
    .eq('is_active', true)
    .maybeSingle();

  if (!membership) {
    return { ok: false, status: 403, error: 'Acesso negado à empresa' };
  }

  return { ok: true, callerId: user.id };
}

// ── Handler principal ─────────────────────────────────────────────────────────

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Método não permitido. Use POST.' });
  }

  if (!SERVICE_ROLE_KEY) {
    return res.status(500).json({ success: false, error: 'Configuração interna inválida.' });
  }

  const { conversation_id, company_id, new_state } = req.body ?? {};

  // ── Validação de entrada ───────────────────────────────────────────────────

  if (!conversation_id || !company_id || !new_state) {
    return res.status(400).json({
      success: false,
      error: 'conversation_id, company_id e new_state são obrigatórios.'
    });
  }

  if (!VALID_STATES.includes(new_state)) {
    return res.status(400).json({
      success: false,
      error: `Estado inválido: ${new_state}. Permitidos: ${VALID_STATES.join(', ')}.`
    });
  }

  // ── Validação de autenticação e membership ────────────────────────────────

  const auth = await validateCaller(req, company_id);
  if (!auth.ok) {
    return res.status(auth.status).json({ success: false, error: auth.error });
  }

  // ── Buscar conversa atual (multi-tenant) ───────────────────────────────────

  const { data: conversation, error: convErr } = await supabaseAdmin
    .from('chat_conversations')
    .select('id, ai_state, ai_assignment_id, company_id')
    .eq('id', conversation_id)
    .eq('company_id', company_id)
    .maybeSingle();

  if (convErr || !conversation) {
    return res.status(404).json({
      success: false,
      error: 'Conversa não encontrada ou não pertence a esta empresa.'
    });
  }

  const currentState = conversation.ai_state ?? 'ai_inactive';

  // ── Validar transição de estado ────────────────────────────────────────────

  const allowedNext = ALLOWED_TRANSITIONS[currentState] ?? [];

  if (!allowedNext.includes(new_state)) {
    return res.status(400).json({
      success: false,
      error: `Transição inválida: ${currentState} → ${new_state}. Permitido a partir de "${currentState}": ${allowedNext.join(', ') || 'nenhuma'}.`
    });
  }

  // ── Aplicar UPDATE ─────────────────────────────────────────────────────────

  const updatePayload = { ai_state: new_state, updated_at: new Date().toISOString() };
  if (new_state === 'ai_inactive') updatePayload.ai_assignment_id = null;

  // #region agent log
  fetch('http://127.0.0.1:7824/ingest/c7c9ded9-54a3-4071-a103-7e7846ef9215',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'b94851'},body:JSON.stringify({sessionId:'b94851',location:'set-ai-state.js:update',message:'transição aceita',data:{from:currentState,to:new_state,conversation_id,ai_assignment_id_cleared:new_state==='ai_inactive'},timestamp:Date.now()})}).catch(()=>{});
  // #endregion

  const { error: updateErr } = await supabaseAdmin
    .from('chat_conversations')
    .update(updatePayload)
    .eq('id', conversation_id)
    .eq('company_id', company_id);

  if (updateErr) {
    console.error('[set-ai-state] Erro ao atualizar ai_state:', updateErr.message);
    return res.status(500).json({ success: false, error: 'Erro ao salvar alteração.' });
  }

  console.log('[set-ai-state] ai_state atualizado:', {
    conversation_id,
    company_id,
    from: currentState,
    to:   new_state,
    by:   auth.callerId
  });

  // ── Registrar handoff em agent_handoff_events ──────────────────────────────

  const handoffType = HANDOFF_TYPE_MAP[`${currentState}:${new_state}`];

  if (handoffType) {
    // Buscar sessão mais recente da conversa (nullable — sem erro se não existir)
    const { data: latestSession } = await supabaseAdmin
      .from('agent_conversation_sessions')
      .select('id')
      .eq('conversation_id', conversation_id)
      .eq('company_id', company_id)
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const { error: handoffErr } = await supabaseAdmin
      .from('agent_handoff_events')
      .insert({
        company_id,
        conversation_id,
        assignment_id:        conversation.ai_assignment_id ?? null,
        session_id:           latestSession?.id ?? null,
        handoff_type:         handoffType,
        triggered_by_user_id: auth.callerId
      });

    if (handoffErr) {
      // Não bloqueia a resposta — handoff é auditoria, não bloqueia fluxo
      console.error('[set-ai-state] Erro ao registrar handoff (não crítico):', handoffErr.message);
    } else {
      console.log('[set-ai-state] Handoff registrado:', {
        handoff_type:    handoffType,
        assignment_id:   conversation.ai_assignment_id ?? null,
        session_id:      latestSession?.id ?? null,
        triggered_by:    auth.callerId,
        conversation_id
      });
    }

    // Fechar sessão quando humano assume: status = 'paused', end_reason = 'human_handoff'
    if (handoffType === 'ai_to_human' && latestSession?.id) {
      const { error: sessionCloseErr } = await supabaseAdmin
        .from('agent_conversation_sessions')
        .update({
          status:     'paused',
          ended_at:   new Date().toISOString(),
          end_reason: 'human_handoff',
        })
        .eq('id', latestSession.id)
        .eq('company_id', company_id)
        .eq('status', 'active');

      if (sessionCloseErr) {
        console.error('[set-ai-state] ⚠️  Falha ao fechar sessão após handoff manual (não crítico):', sessionCloseErr.message);
      } else {
        console.log('[set-ai-state] 📋 Sessão fechada (paused/human_handoff — manual):', {
          session_id: latestSession.id,
          conversation_id,
        });
      }
    }
  }

  return res.status(200).json({
    success:  true,
    ai_state: new_state,
    previous: currentState
  });
}
