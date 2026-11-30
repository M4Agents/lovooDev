// =============================================================================
// GET /api/whatsapp/meta/conversations
//
// Lista conversas Meta WhatsApp de uma empresa com filtros opcionais.
//
// Query params:
//   company_id   (string, obrigatório)
//   id           (UUID, opcional) — uma conversa, sem paginação
//   instance_id  (UUID, opcional) — filtrar por instância específica
//   filter       (string, opcional) — all | unread (padrão: all)
//   limit        (integer, opcional) — padrão 50, máximo 100; ignorado quando id está presente
//
// Fluxo de segurança (ordem obrigatória — não alterar):
//   1. Method guard (GET only)
//   2. Validar presença de company_id — sem DB
//   3. Validar formato de instance_id, se fornecido — sem DB
//   4. Validar filter/limit — sem DB
//   5. getSupabaseAdmin()
//   6. validateMetaCaller() — auth + RBAC + feature flag
//   7. resolveMetaConversationVisibility() — flag da empresa autorizada
//   8. [somente após auth.ok] Validar instância dentro do tenant
//   9. Query com company_id, instância e assigned_to antes de paginação
//
// Segurança:
//   - company_id da query identifica o tenant — nunca autoriza acesso
//   - Toda query usa auth.companyId (validado pelo guard) — nunca req.query.*
//   - instance_id validado contra auth.companyId + deleted_at IS NULL
//     antes de ser usado em filtro — impede cross-tenant por UUID
//   - Resposta nunca contém company_id
//   - Nenhum dado de credencial ou secret consultado
//   - Erros internos nunca refletem detalhes de infra ao caller
//   - Zero logging de Authorization, token ou stack
//
// RBAC:
//   - META_VIEW_ROLES (super_admin, system_admin, partner, admin, manager, seller)
//   - Partner: exige assignment ativo (validado pelo guard)
//   - Parent → child: somente super_admin/system_admin do parent correto
//
// Lista vazia é estado válido:
//   Empresa ativa sem conversas ainda → 200 { conversations: [] }
//   id inacessível, inexistente ou de outro escopo → 404 idêntico
// =============================================================================

import { getSupabaseAdmin }                   from '../../../lib/automation/supabaseAdmin.js';
import { validateMetaCaller, META_VIEW_ROLES } from '../../../lib/meta-whatsapp/validateMetaCaller.js';
import {
  applyMetaConversationFilters,
  resolveMetaConversationVisibility,
} from '../../../lib/meta-whatsapp/metaConversationAccess.js';

// UUID v4 básico — rejeita inputs obviamente inválidos antes de qualquer query.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Filtros suportados nesta fase.
const ALLOWED_FILTERS = new Set(['all', 'unread', 'assigned', 'unassigned']);

// Limite máximo de conversas por request.
const LIMIT_MAX     = 100;
const LIMIT_DEFAULT = 50;

// Campos públicos retornados ao frontend.
// Nunca incluir: company_id, deleted_at.
// lead_id: FK nullable para leads.id — sem JOIN; null = sem vínculo.
const PUBLIC_FIELDS = [
  'id',
  'instance_id',
  'wa_id',
  'contact_name',
  'status',
  'unread_count',
  'last_message_at',
  'last_message_preview',
  'created_at',
  'updated_at',
  'lead_id',
  'assigned_to',
].join(', ');

export default async function handler(req, res) {
  // ── 1. Method guard ────────────────────────────────────────────────────────
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // ── 2. Validar presença de company_id (sem DB) ─────────────────────────────
  const companyId      = req.query?.company_id;
  const conversationId = req.query?.id;
  const instanceId     = req.query?.instance_id;
  const filterParam    = req.query?.filter;
  const limitParam     = req.query?.limit;
  const offsetParam    = req.query?.offset;
  const searchParam    = req.query?.q;

  if (!companyId) {
    return res.status(400).json({ error: 'company_id é obrigatório' });
  }

  // ── 3. Validar formato de instance_id (sem DB) ─────────────────────────────
  if (instanceId !== undefined && !UUID_RE.test(instanceId)) {
    return res.status(400).json({ error: 'instance_id inválido' });
  }

  if (conversationId !== undefined && !UUID_RE.test(conversationId)) {
    return res.status(400).json({ error: 'id inválido' });
  }

  // ── 4. Validar filter e limit (sem DB) ────────────────────────────────────
  const filterType = filterParam === undefined ? 'all' : filterParam;
    if (!ALLOWED_FILTERS.has(filterType)) {
    return res.status(400).json({ error: 'filter inválido — valores aceitos: all, unread, assigned, unassigned' });
  }

  // limit: se fornecido deve ser inteiro >= 1; clamp no máximo.
  let safeLimit = LIMIT_DEFAULT;
  if (limitParam !== undefined) {
    const parsed = parseInt(limitParam, 10);
    if (!Number.isInteger(parsed) || parsed < 1 || String(parsed) !== limitParam) {
      return res.status(400).json({ error: 'limit inválido — deve ser inteiro positivo' });
    }
    safeLimit = Math.min(parsed, LIMIT_MAX);
  }

  let safeOffset = 0;
  if (offsetParam !== undefined) {
    const parsed = parseInt(offsetParam, 10);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10000 || String(parsed) !== offsetParam) {
      return res.status(400).json({ error: 'offset inválido' });
    }
    safeOffset = parsed;
  }

  let search = '';
  if (!conversationId && searchParam !== undefined) {
    if (typeof searchParam !== 'string' || searchParam.trim().length < 2 || searchParam.length > 80) {
      return res.status(400).json({ error: 'q inválido' });
    }
    search = searchParam.trim().replace(/[%_,.()]/g, '');
    if (search.length < 2) {
      return res.status(400).json({ error: 'q inválido' });
    }
  }

  // ── 5. Supabase admin client ───────────────────────────────────────────────
  let svc;
  try {
    svc = getSupabaseAdmin();
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }

  // Proteção defensiva externa — captura throws inesperados.
  // Nunca logar: Authorization, token, stack.
  try {

  // ── 6. Auth + RBAC + feature flag ─────────────────────────────────────────
  // validateMetaCaller valida (nesta ordem):
  //   Bearer → JWT → UUID format → membership → role → partner → parent → flag
  const auth = await validateMetaCaller(req, svc, companyId, { roles: META_VIEW_ROLES });
  if (!auth.ok) {
    return res.status(auth.status).json({ error: auth.error });
  }

  // Escopo lido no banco para auth.companyId. Flag ausente ou erro não vira visão ampla.
  // Parâmetros do cliente não substituem company_id nem assigned_to.
  const scope = await resolveMetaConversationVisibility(svc, auth);
  if (!scope.ok) {
    const status = scope.status === 503 ? 503 : scope.status;
    return res.status(status).json({
      error: status === 503 ? 'internal_error' : scope.error,
    });
  }

  // ── 7. Validar instance_id dentro do tenant autorizado ───────────────────
  // Executado somente após auth.ok — usa auth.companyId (nunca req.query).
  // Resposta 404 idêntica para: inexistente, de outro tenant, ou soft-deleted.
  // Isso evita exposição de que o UUID pertence a outra empresa.
  if (instanceId) {
    const { data: inst, error: instErr } = await svc
      .from('meta_whatsapp_instances')
      .select('id')
      .eq('id', instanceId)
      .eq('company_id', auth.companyId)
      .is('deleted_at', null)
      .maybeSingle();

    if (instErr) {
      return res.status(500).json({ error: 'internal_error' });
    }

    if (!inst) {
      return res.status(404).json({ error: 'Instância não encontrada' });
    }
  }

  // ── 8. Query meta_conversations ───────────────────────────────────────────
  // auth.companyId garantido pelo guard — nunca usar req.query.company_id.
  // SELECT explícito: nunca SELECT *.
  // Filtros obrigatórios: company_id + status=active.
  // limit() aplicado por último — filtros condicionais são adicionados antes
  // para garantir que o chain Supabase receba todos os filtros antes de resolver.
  let conversations;
  let queryErr;

  if (conversationId) {
    // Empresa, conversa, instância e assigned_to entram antes de status e unread.
    // Inexistência, outro tenant, outra instância e atribuição fora do seller
    // restrito respondem o mesmo 404.
    const filtered = applyMetaConversationFilters(
      svc.from('meta_conversations').select(PUBLIC_FIELDS),
      scope,
      { conversationId, instanceId: instanceId ?? null },
    );
    if (!filtered.ok) {
      return res.status(403).json({ error: 'Acesso negado' });
    }

    let byId = filtered.query.eq('status', 'active');
    if (filterType === 'unread') {
      byId = byId.gt('unread_count', 0);
    }

    const byIdResult = await byId.maybeSingle();
    queryErr = byIdResult.error;
    if (!queryErr && !byIdResult.data) {
      return res.status(404).json({ error: 'Conversa não encontrada' });
    }
    conversations = byIdResult.data ? [byIdResult.data] : [];
  } else {
    const filtered = applyMetaConversationFilters(
      svc.from('meta_conversations').select(PUBLIC_FIELDS),
      scope,
      { instanceId: instanceId ?? null },
    );
    if (!filtered.ok) {
      return res.status(403).json({ error: 'Acesso negado' });
    }

    let query = filtered.query
      .eq('status', 'active')
      .order('last_message_at', { ascending: false, nullsLast: true })
      .order('id', { ascending: false });

    if (filterType === 'unread') {
      query = query.gt('unread_count', 0);
    } else if (filterType === 'assigned') {
      query = query.eq('assigned_to', auth.userId);
    } else if (filterType === 'unassigned') {
      query = query.is('assigned_to', null);
    }
    if (search) {
      query = query.or(`contact_name.ilike.%${search}%,wa_id.ilike.%${search}%`);
    }

    const listResult = safeOffset > 0
      ? await query.range(safeOffset, safeOffset + safeLimit - 1)
      : await query.limit(safeLimit);
    queryErr = listResult.error;
    conversations = listResult.data;
  }

  if (queryErr) {
    return res.status(500).json({ error: 'internal_error' });
  }

  // ── 9. Enriquecer com foto do contato (best-effort) ───────────────────────
  // Fonte: chat_contacts.profile_picture_url (mesma company_id, match por telefone).
  // Estratégia V1: match direto por dígitos puros — wa_id e phone_number ambos em
  //   formato E.164 sem '+' no ambiente atual.
  // Graceful degradation: erro na query retorna profile_picture_url: null para todas
  //   as conversations — não cancela a resposta.
  // Segurança: company_id vem exclusivamente de auth.companyId. Nunca lookup global.
  // Zero N+1: uma única query batch via .in().
  let enriched = conversations ?? [];

  if (enriched.length > 0) {
    // Deduplica wa_ids antes do .in() — evita parâmetros redundantes.
    const waIds = [...new Set(enriched.map(c => c.wa_id))];

    const { data: contacts, error: contactsErr } = await svc
      .from('chat_contacts')
      .select('phone_number, profile_picture_url')
      .eq('company_id', auth.companyId)
      .in('phone_number', waIds);

    if (contactsErr) {
      // Log sanitizado — sem PII (telefone, URL).
      console.error('[meta/conversations] contacts_photo_lookup_failed');
      // Continua: conversations retornam sem foto (profile_picture_url: null).
    }

    // Mapeia phone_number → URL estável. Ignora entradas sem URL.
    const photoMap = new Map(
      (contacts ?? [])
        .filter(c => c.profile_picture_url)
        .map(c => [c.phone_number, c.profile_picture_url])
    );

    enriched = enriched.map(c => ({
      ...c,
      profile_picture_url: photoMap.get(c.wa_id) ?? null,
    }));
  }

  // Lista vazia é estado válido — empresa ativa sem conversas ainda.
  return res.status(200).json({ conversations: enriched });

  } catch {
    // Catch defensivo externo — throws inesperados não cobertos acima.
    // Nunca retornar err.message, err.code, stack ou detalhes de infra.
    return res.status(500).json({ error: 'internal_error' });
  }
}
