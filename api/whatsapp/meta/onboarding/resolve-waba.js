// =============================================================================
// POST /api/whatsapp/meta/onboarding/resolve-waba
//
// Responsabilidade: completar a conexão Meta WhatsApp quando o /complete
// retornou { status: 'selection_required' } com múltiplas WABAs/phones.
//
// O usuário escolhe explicitamente um número via selected_index.
// O backend valida o continuation token AEAD, revalida RBAC + feature flag
// e persiste a instância usando o RPC atômico existente.
//
// Fluxo (ordem obrigatória):
//   A. Method guard (POST only)
//   B. Bearer token extraction
//   C. Supabase admin client
//   D. JWT auth → user autenticado (ANTES de confiar no continuation token)
//   E. Body validation + rejeição de campos proibidos
//   F. decryptSelectionPayload → valida AEAD + schema + expiração
//   G. uid binding: payload.uid === user.id
//   H. RBAC revalidation via validateMetaCaller (membership + role + feature flag)
//   I. Bounds check: selected_index em [0, opts.length)
//   J. Extrair selected = payload.opts[selected_index]
//   K. Persistência via connectOrReuseMetaWhatsAppConnection (token v2 + oid)
//   L. Resposta sanitizada (mesmo shape de /complete)
//
// Segurança:
//   - JWT validado ANTES de decryptSelectionPayload
//   - company_id derivado do token AEAD (payload.cid) — nunca do body
//   - user_id derivado do JWT — nunca do body
//   - waba_id e phone_number_id vêm do token AEAD — nunca do body
//   - access token ciphertext vem do token AEAD — nunca em plaintext
//   - validateMetaCaller revalida membership, role, partner e feature flag
//   - Qualquer token adulterado, expirado ou com schema inválido → 400
//   - 23505 (duplicate) → 409 sem expor owner
//
// Limitação de MVP (stateless):
//   O continuation token não é single-use verdadeiro. Um mesmo token pode ser
//   usado com indexes diferentes dentro do TTL de 10 minutos (replay com index
//   diferente pode criar múltiplas instâncias se phone_number_ids forem distintos).
//   Replay com mesmo index resulta em 409 (unique constraint DB).
//   Esta é uma limitação de produto conhecida e documentada do MVP.
//   Single-use verdadeiro exigiria migration para tabela de nonce server-side.
// =============================================================================

import { getSupabaseAdmin }                         from '../../../lib/automation/supabaseAdmin.js';
import { validateMetaCaller, META_CONNECT_ROLES }   from '../../../lib/meta-whatsapp/validateMetaCaller.js';
import { decryptSelectionPayload }                  from '../../../lib/meta-whatsapp/selectionTokenCrypto.js';
import { decryptMetaToken }                         from '../../../lib/meta-whatsapp/tokenCrypto.js';
import { connectOrReuseMetaWhatsAppConnection }     from '../../../lib/meta-whatsapp/connectOrReuseMetaWhatsAppConnection.js';
import { provisionMetaConnection }                  from '../../../lib/meta-whatsapp/provisionMetaConnection.js';

// UUID v4 básico — mesma regex de complete.js / validateMetaCaller.js.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Campos que NÃO devem estar presentes no body — qualquer um rejeita com 400.
// Previne que o cliente tente controlar tenant, identidade ou credenciais.
const _FORBIDDEN_BODY_FIELDS = new Set([
  'company_id',
  'user_id',
  'waba_id',
  'phone_number_id',
  'access_token',
  'oid',
  'onboarding_id',
  'instance_id',
]);

// =============================================================================
// Helpers privados
// =============================================================================

/**
 * Extrai Bearer token do header Authorization.
 * @private
 */
function extractBearerToken(req) {
  const authHeader = req.headers?.authorization ?? '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7);
  return token.length > 0 ? token : null;
}

/**
 * Extrai a versão numérica de um ciphertext versionado "v<N>:<base64>".
 * Retorna null se o formato for inválido.
 * @private
 * @param {string} enc
 * @returns {number|null}
 */
function parseEncVersion(enc) {
  if (typeof enc !== 'string') return null;
  const colonIdx = enc.indexOf(':');
  if (colonIdx < 2 || enc[0] !== 'v') return null;
  const vStr = enc.slice(1, colonIdx);
  const vNum = Number(vStr);
  if (!Number.isInteger(vNum) || vNum < 1) return null;
  return vNum;
}

/**
 * Traduz o erro do helper ({ http, publicError }) para a resposta HTTP.
 * Não serializa o Error nem expõe SQLSTATE, stack ou mensagem SQL.
 * @private
 */
function mapHelperError(err) {
  if (
    err &&
    typeof err.http === 'number' &&
    typeof err.publicError === 'string'
  ) {
    return { status: err.http, code: err.publicError };
  }
  return { status: 500, code: 'internal_error' };
}

// =============================================================================
// Handler principal
// =============================================================================

export default async function handler(req, res) {
  // ── A. Method guard ────────────────────────────────────────────────────────
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // ── B. Bearer token ────────────────────────────────────────────────────────
  const bearerToken = extractBearerToken(req);
  if (!bearerToken) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  // ── C. Supabase admin client ───────────────────────────────────────────────
  let svc;
  try {
    svc = getSupabaseAdmin();
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }

  // Catch defensivo externo — throws inesperados
  try {

  // ── D. JWT auth — ANTES de confiar em qualquer campo do body/token ─────────
  const { data: { user }, error: authErr } = await svc.auth.getUser(bearerToken);
  if (authErr || !user) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  // ── E. Body validation ─────────────────────────────────────────────────────
  const body = req.body ?? {};

  // Rejeitar campos proibidos — previne submissão de identidade/tenant/token pelo cliente.
  for (const field of _FORBIDDEN_BODY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, field)) {
      return res.status(400).json({ error: 'invalid_request' });
    }
  }

  const { continuation_token, selected_index } = body;

  // continuation_token: string não vazia
  if (typeof continuation_token !== 'string' || continuation_token.trim().length === 0) {
    return res.status(400).json({ error: 'invalid_request' });
  }

  // selected_index: integer >= 0
  // Rejeitar: string, float, negative, NaN, undefined
  if (
    typeof selected_index !== 'number' ||
    !Number.isInteger(selected_index) ||
    selected_index < 0
  ) {
    return res.status(400).json({ error: 'invalid_request' });
  }

  // ── F. Descriptografar + validar continuation token ───────────────────────
  // decryptSelectionPayload lança em qualquer falha — adulteração, expiração,
  // schema inválido, versão inválida, chave ausente.
  // Todos os casos → 400 invalid_continuation sem detalhes internos.
  let payload;
  try {
    payload = decryptSelectionPayload(continuation_token);
  } catch {
    return res.status(400).json({ error: 'invalid_continuation' });
  }

  // Cutover: somente payload v2 com oid autenticado. Sem inventar oid.
  // Tokens v1 (sem oid) e versões inesperadas → 400 invalid_continuation.
  if (payload.v !== 2 || typeof payload.oid !== 'string' || !UUID_RE.test(payload.oid)) {
    return res.status(400).json({ error: 'invalid_continuation' });
  }

  // ── G. uid binding ─────────────────────────────────────────────────────────
  // O token é bound ao usuário que iniciou o /complete.
  // Outro usuário com JWT válido não pode usar o token — previne CSRF cross-user.
  if (payload.uid !== user.id) {
    return res.status(400).json({ error: 'invalid_continuation' });
  }

  // ── H. RBAC revalidation ───────────────────────────────────────────────────
  // Revalida membership, role, partner assignment e feature flag para payload.cid.
  // Garante que role removida ou flag desabilitada entre os dois steps → 403.
  // company_id vem exclusivamente do token AEAD — não do body.
  const auth = await validateMetaCaller(req, svc, payload.cid, { roles: META_CONNECT_ROLES });
  if (!auth.ok) {
    return res.status(auth.status).json({ error: auth.error });
  }

  // ── I. Bounds check ────────────────────────────────────────────────────────
  if (selected_index >= payload.opts.length) {
    return res.status(400).json({ error: 'invalid_selection' });
  }

  // ── J. Opção selecionada ───────────────────────────────────────────────────
  // Todos os campos (w, p, d, n) foram validados por decryptSelectionPayload.
  const selected = payload.opts[selected_index];

  // ── K. Versão de criptografia do access token ──────────────────────────────
  // Derivada do prefixo do ciphertext (ex: "v1:..." → 1).
  // Nunca hardcoded — suporta rotação de chave futura.
  const encVersion = parseEncVersion(payload.enc);
  if (encVersion === null) {
    // enc malformado — não deveria ocorrer se decryptSelectionPayload passou,
    // mas validação defensiva explícita.
    return res.status(400).json({ error: 'invalid_continuation' });
  }
  if (typeof payload.h !== 'string' || !/^[0-9a-f]{64}$/.test(payload.h)) {
    return res.status(422).json({ error: 'meta_identity_unavailable' });
  }
  if (payload.ist !== 'confirmed' && payload.ist !== 'unconfirmed') {
    return res.status(422).json({ error: 'meta_identity_unavailable' });
  }

  // ── L. Persistência via helper (RPC dispatcher) ───────────────────────────
  // company_id = payload.cid (token AEAD). connected_by = JWT. oid = payload.oid.
  // Sem fallback para rpc_create_meta_whatsapp_connection.
  let instance;
  try {
    instance = await connectOrReuseMetaWhatsAppConnection(svc, {
      companyId:          payload.cid,
      connectedBy:        user.id,
      onboardingId:       payload.oid,
      wabaId:             selected.w,
      phoneNumberId:      selected.p,
      phoneNumber:        selected.d ?? null,
      verifiedName:       selected.n ?? null,
      displayName:        null,
      accessTokenEnc:     payload.enc,
      encryptionVersion:  encVersion,
      metaUserHash:       payload.h,
    });
  } catch (err) {
    const mapped = mapHelperError(err);
    return res.status(mapped.status).json({ error: mapped.code });
  }

  // A mesma conclusão do /complete: registro idempotente, inscrição confirmada
  // e catálogo. Sem novo número, sem segunda instância e sem override do webhook.
  let accessToken;
  try {
    accessToken = decryptMetaToken(payload.enc);
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }
  const provision = await provisionMetaConnection(svc, {
    companyId: payload.cid,
    instanceId: instance.instance_id,
    accessToken,
    wabaId: instance.waba_id,
    phoneNumberId: instance.phone_number_id,
    knownPhoneIds: [selected.p],
  });
  if (!provision.ok) {
    return res.status(provision.status ?? 500).json({
      error: provision.error ?? 'internal_error',
    });
  }

  // ── M. Resposta sanitizada ─────────────────────────────────────────────────
  // Shape idêntico ao de /complete — 6 campos públicos.
  // Campos NUNCA retornados: ciphertext, company_id, user_id, enc, waba/phone IDs internos.
  return res.status(200).json({
    identity_status: payload.ist,
    instance: {
      id:              instance.instance_id,
      phone_number_id: instance.phone_number_id,
      waba_id:         instance.waba_id,
      phone_number:    instance.phone_number,
      verified_name:   instance.verified_name ?? null,
      status:          instance.status,
    },
  });

  } catch {
    // Catch defensivo externo — throws inesperados não cobertos pelos catches específicos.
    return res.status(500).json({ error: 'internal_error' });
  }
}
