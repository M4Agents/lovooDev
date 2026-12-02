// =============================================================================
// POST /api/whatsapp/meta/instances/register
//
// Registra um phone_number_id existente na Meta WhatsApp Cloud API.
// Uso principal: recuperar instâncias já persistidas com status "Pendente"
// no WhatsApp Manager sem refazer o Embedded Signup.
//
// Fluxo (ordem obrigatória — não alterar):
//   1.  Method guard (POST only)
//   2.  Extração de campos do body
//   3.  getSupabaseAdmin()
//   4.  validateMetaCaller() — auth + RBAC + feature flag (META_CONNECT_ROLES)
//   5.  Validação de instance_id (somente após auth)
//   6.  registerStoredMetaPhone() — lookup, guard, Graph e PIN
//       (implementação única, compartilhada com onboarding/complete)
//   7.  Resposta sanitizada { ok: true } ou o erro retornado pela função
//       already_registered permanece 409 neste endpoint
//
// Segurança:
//   - company_id do body identifica o tenant — não autoriza acesso.
//     Autorização via validateMetaCaller; lookups usam auth.companyId.
//   - phone_number_id vem EXCLUSIVAMENTE do banco (instance.phone_number_id).
//   - access_token NÃO aceito no body — sempre do banco + decrypt.
//   - pin NÃO aceito no body — gerado internamente via CSPRNG.
//   - PIN nunca retornado, nunca logado.
//   - registration_pin_enc não é sobrescrito se já preenchido (409).
//   - UPDATE condicionado a IS NULL: resistência a corrida concorrente.
//   - Partial failure (Graph ok + DB fail) retorna error distinto, sem retry.
//   - Nenhum campo sensível em resposta ou logs.
//
// Limitação de concorrência:
//   O guard (passo 8) e o UPDATE condicionado (passo 13) reduzem o risco de
//   corrida, mas não eliminam completamente a janela entre a leitura do
//   registration_pin_enc e o UPDATE. Em produção, o risco é mínimo porque
//   o endpoint é administrativo (admin+) e de uso esporádico. Para garantia
//   absoluta seria necessário lock via RPC/transaction, planejável em fase futura.
// =============================================================================

import { getSupabaseAdmin }                     from '../../../lib/automation/supabaseAdmin.js';
import { validateMetaCaller, META_CONNECT_ROLES } from '../../../lib/meta-whatsapp/validateMetaCaller.js';
import { registerStoredMetaPhone }              from '../../../lib/meta-whatsapp/registerStoredMetaPhone.js';

// UUID v4 básico — mesmo padrão dos outros endpoints Meta.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  // ── 1. Method guard ────────────────────────────────────────────────────────
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // ── 2. Extrair campos do body ──────────────────────────────────────────────
  // Somente company_id e instance_id são aceitos.
  // Campos proibidos (pin, phone_number_id, access_token, waba_id,
  // registration_pin_enc) são ignorados mesmo se presentes — nunca usados.
  const {
    company_id:  companyId,
    instance_id: instanceId,
  } = req.body ?? {};

  // ── 3. Supabase admin client ───────────────────────────────────────────────
  let svc;
  try {
    svc = getSupabaseAdmin();
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }

  // Proteção defensiva externa — captura throws inesperados.
  // Nunca logar: Authorization, token, PIN, stack.
  try {

  // ── 4. Auth + RBAC + feature flag ─────────────────────────────────────────
  // META_CONNECT_ROLES: super_admin, system_admin, partner, admin.
  // Partner exige assignment ativo (validado internamente pelo guard).
  // Feature flag companies.meta_whatsapp_enabled obrigatória.
  const auth = await validateMetaCaller(req, svc, companyId, { roles: META_CONNECT_ROLES });
  if (!auth.ok) {
    return res.status(auth.status).json({ error: auth.error });
  }

  // ── 5. Validação de instance_id (somente após auth) ────────────────────────
  if (!instanceId || !UUID_RE.test(instanceId)) {
    return res.status(400).json({ error: 'invalid_request' });
  }

  // ── 6. Registro (função compartilhada) ─────────────────────────────────────
  // companyId autorizado — nunca o do body como fonte de acesso.
  // Este endpoint mantém 409 quando o PIN já está persistido.
  const registration = await registerStoredMetaPhone(svc, {
    companyId: auth.companyId,
    instanceId,
  });
  if (!registration.ok) {
    return res.status(registration.status).json({ error: registration.error });
  }

  // ── 7. Resposta sanitizada ─────────────────────────────────────────────────
  return res.status(200).json({ ok: true });

  } catch {
    // Catch defensivo externo — throws inesperados não cobertos pelos catches específicos.
    // Nunca retornar err.message, err.code, stack ou qualquer detalhe de infra.
    return res.status(500).json({ error: 'internal_error' });
  }
}
