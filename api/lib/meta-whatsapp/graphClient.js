// =============================================================================
// graphClient.js — Meta WhatsApp Cloud API Graph Client
//
// Responsabilidade: comunicação HTTP com a Graph API da Meta.
// Módulo funcional — sem estado, sem retry, sem persistência, sem crypto.
//
// Funções exportadas:
//   exchangeCodeForToken(code)                                              → { accessToken }
//   listWabaPhoneNumbers(token, wabaId)                                     → [{ id, displayPhoneNumber, verifiedName }]
//   discoverAuthorizedWabas(token)                                           → string[]  — WABA IDs via debug_token
//   listMessageTemplates(token, wabaId, options)                             → { templates, nextCursor }
//   createMessageTemplate(token, wabaId, payload)                            → { id, status, category }
//   sendTemplateMessage(token, phoneNumberId, to, tpl)                       → { messageId }
//   sendAudioMessage(token, phoneNumberId, to, mediaId, options?)            → { messageId }
//   uploadMedia(token, phoneNumberId, bytes, mimeType, filename?)            → { mediaId }  (MVP4B.4A)
//
// SEGURANÇA:
//   - URL de code exchange NUNCA logada (contém client_secret e code na query)
//   - URL de debug_token NUNCA logada (contém App Access Token na query)
//   - accessToken vai SOMENTE no header Authorization: Bearer (phone_numbers)
//   - paging.next NUNCA executado como fetch destination (anti-SSRF)
//   - Próxima página sempre reconstruída internamente usando somente cursors.after
//   - Erros genéricos — nunca refletem secrets, tokens, wabaId ou Graph.message
//   - Cursors opacos — não interpretados, não logados
//
// Dependências:
//   - api/lib/meta-whatsapp/config.js (getMetaServerConfig)
//
// NÃO presente neste módulo:
//   META_SYSTEM_USER_TOKEN | appsecret_proof | persistência | criptografia
// subscribed_apps inscreve o app no webhook já configurado.
// Não envia override_callback_uri.
// =============================================================================

import { getMetaServerConfig } from './config.js';

// =============================================================================
// Constantes
// =============================================================================

const GRAPH_BASE_URL   = 'https://graph.facebook.com';
const GRAPH_TIMEOUT_MS = 10_000; // 10 s — padrão para Graph calls simples (JSON responses)

// Timeout dedicado para upload de mídia.
// Arquivos de template Meta podem ter até 100 MB (DOCUMENT per Meta limits).
// 10 s é insuficiente para VIDEO (16 MB) e DOCUMENT (100 MB) em qualquer conexão real.
// 60 s cobre IMAGE (5 MB) e VIDEO (16 MB) em conexões server-to-server razoáveis.
// Nota de risco (4B.3.1 D-VT): Vercel Hobby limita functions a 10 s — risco externo
// ao código, não resolvido aqui (plano Vercel é decisão operacional, não de código).
const GRAPH_MEDIA_UPLOAD_TIMEOUT_MS = 60_000; // 60 s — upload de bytes de mídia (MVP4B.4A)

// /register e set-pin. O prazo de 10 s estoura no provisionamento.
// 30 s permanece abaixo do maxDuration 60 das rotas que chamam esses métodos.
const GRAPH_PROVISION_TIMEOUT_MS = 30_000;

// Teto conservador por chamada, alinhado ao maxDuration 60s de send-audio.
// Não altera GRAPH_TIMEOUT_MS nem GRAPH_MEDIA_UPLOAD_TIMEOUT_MS.
// Strings numéricas, 0, negativo, decimal, NaN, Infinity e valores > 60s são rejeitados.
const GRAPH_CALL_TIMEOUT_MAX_MS = 60_000;

const PAGE_LIMIT       = 100;    // máximo por request de paginação
const MAX_PAGES        = 10;     // limite defensivo puro — não vinculado ao cap comercial

// Valida Meta IDs (WABA ID, Phone Number ID): numeric strings não vazias.
// Não impõe limite de tamanho — documentação não garante comprimento máximo.
// Rejeita: vazio, letras, espaços, '/', '?', '&', '=', '://', URLs completas.
const META_ID_RE = /^[0-9]+$/;

// Scope que identifica autorização de WhatsApp Business no granular_scopes do debug_token.
const WA_SCOPE = 'whatsapp_business_management';

// Comprimento máximo aceito pela WhatsApp Cloud API para mensagens de texto.
// Referência: https://developers.facebook.com/docs/whatsapp/cloud-api/messages/text-messages
// Enforced fail-closed: texto acima deste limite é rejeitado antes do fetch.
const MAX_TEXT_BODY_LENGTH = 4096;

// Valida o número de destino para envio outbound.
// Regra MVP: somente dígitos, 7–15 chars (cobre formatos internacionais sem '+').
// A Graph API aceita E.164 com ou sem '+'; o caller deve remover '+' antes de passar.
const TO_PHONE_RE = /^[0-9]{7,15}$/;

// Teto defensivo para o body JSON de erro de sendTextMessage (não-2xx).
// Acima disso o código Meta não é extraído: mantém send_failed sem metaErrorCode.
const GRAPH_SEND_ERROR_BODY_MAX_BYTES = 8192;

// =============================================================================
// Helpers internos
// =============================================================================

/**
 * Cria um Error com código estável para uso interno e nos testes.
 * Mensagem é sempre genérica — nunca reflete secrets ou input do caller.
 *
 * @private
 */
function makeError(code, message) {
  const err = new Error(message);
  err.code  = code;
  return err;
}

/**
 * Interrompe o reader sem aguardar cancel() — evita hang se cancel nunca resolver.
 * Rejeições de cancel são engolidas. releaseLock é best-effort.
 *
 * @private
 */
function abortSendErrorReader(reader) {
  try {
    const result = reader.cancel();
    if (result != null && typeof result.then === 'function') {
      result.catch(() => {});
    }
  } catch {
    // ignore
  }
  try {
    if (typeof reader.releaseLock === 'function') {
      reader.releaseLock();
    }
  } catch {
    // lock já liberado ou cancel já liberou
  }
}

/**
 * Converte um chunk do ReadableStream em Uint8Array.
 * Tipos desconhecidos → null (fail-closed, sem concatenar).
 *
 * @private
 */
function sendErrorChunkToBytes(value) {
  if (value == null) return null;
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  return null;
}

/**
 * Lê o body de erro Graph com teto efetivo de bytes DURANTE a leitura.
 * Usa Response.body.getReader() — nunca res.text()/res.json() (ilimitados).
 * Sem stream legível → null. Não lança para o caller.
 * UTF-8 é decodificado somente após leitura completa e dentro do limite.
 *
 * @private
 */
async function readSendErrorBodyLimited(res, maxBytes) {
  try {
    const headers = res?.headers;
    if (headers && typeof headers.get === 'function') {
      const cl = Number(headers.get('content-length'));
      if (Number.isFinite(cl) && cl > maxBytes) {
        return null;
      }
    }

    const stream = res?.body;
    if (stream == null || typeof stream.getReader !== 'function') {
      return null;
    }

    let reader;
    try {
      reader = stream.getReader();
    } catch {
      return null;
    }
    if (reader == null || typeof reader.read !== 'function') {
      return null;
    }

    const chunks = [];
    let total = 0;

    try {
      for (;;) {
        let step;
        try {
          step = await reader.read();
        } catch {
          abortSendErrorReader(reader);
          return null;
        }
        if (step == null || step.done) break;

        const bytes = sendErrorChunkToBytes(step.value);
        if (bytes == null) {
          abortSendErrorReader(reader);
          return null;
        }
        if (bytes.byteLength === 0) continue;

        if (total + bytes.byteLength > maxBytes) {
          abortSendErrorReader(reader);
          return null;
        }

        chunks.push(bytes);
        total += bytes.byteLength;
      }
    } catch {
      abortSendErrorReader(reader);
      return null;
    }

    try {
      if (typeof reader.releaseLock === 'function') {
        reader.releaseLock();
      }
    } catch {
      // ignore
    }

    if (total === 0) return '';

    const all = new Uint8Array(total);
    let offset = 0;
    for (const part of chunks) {
      all.set(part, offset);
      offset += part.byteLength;
    }
    return new TextDecoder('utf-8').decode(all);
  } catch {
    return null;
  }
}

/**
 * Copia somente códigos Meta numéricos para o Error interno.
 * Nunca copia message, type, fbtrace_id ou o payload.
 *
 * @private
 */
function attachSafeSendMetaCodes(errObj, payload) {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    return;
  }
  const code = payload.error?.code;
  const subcode = payload.error?.error_subcode;
  if (typeof code === 'number' && Number.isFinite(code)) {
    errObj.metaErrorCode = code;
  }
  if (typeof subcode === 'number' && Number.isFinite(subcode)) {
    errObj.metaSubcode = subcode;
  }
}

/**
 * Executa fetch com timeout via AbortController + setTimeout.
 * clearTimeout no finally garante que o timer não vaza após a resposta.
 *
 * @param {URL|string} url
 * @param {RequestInit} options
 * @param {number} [timeoutMs=GRAPH_TIMEOUT_MS]  Duração do timeout em ms.
 *   Padrão: GRAPH_TIMEOUT_MS (10 s) — adequado para chamadas JSON simples.
 *   Para upload de mídia usar GRAPH_MEDIA_UPLOAD_TIMEOUT_MS (60 s).
 * @private
 */
async function fetchWithTimeout(url, options, timeoutMs = GRAPH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolve timeout por chamada. Ausente → default da primitiva.
 * Inválido → null (caller rejeita sem fetch; sem fallback silencioso).
 *
 * @param {unknown} timeoutMs
 * @param {number} defaultMs
 * @returns {number|null}
 * @private
 */
function resolveTimeoutMs(timeoutMs, defaultMs) {
  if (timeoutMs === undefined) return defaultMs;
  if (
    typeof timeoutMs !== 'number'
    || !Number.isInteger(timeoutMs)
    || !Number.isFinite(timeoutMs)
    || timeoutMs <= 0
    || timeoutMs > GRAPH_CALL_TIMEOUT_MAX_MS
  ) {
    return null;
  }
  return timeoutMs;
}

/**
 * Constrói a URL do endpoint phone_numbers para uma WABA.
 * Sempre reconstruída internamente — nunca usa paging.next como destino.
 *
 * @private
 */
function buildPhoneNumbersUrl(graphVersion, wabaId, after) {
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${wabaId}/phone_numbers`);
  url.searchParams.set('fields', 'id,display_phone_number,verified_name');
  url.searchParams.set('limit', String(PAGE_LIMIT));
  if (after !== null) {
    url.searchParams.set('after', after);
  }
  return url;
}

/**
 * Constrói a URL do endpoint message_templates para uma WABA.
 * Sempre reconstruída internamente — nunca usa paging.next como destino (anti-SSRF).
 *
 * Fields fixos: id, name, language, status, category, parameter_format, components.
 * Suporta filtros opcionais: status, name, limit, after (cursor).
 *
 * @private
 */
function buildTemplatesUrl(graphVersion, wabaId, options) {
  const {
    status,
    name,
    limit  = PAGE_LIMIT,
    after,
  } = options ?? {};

  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${wabaId}/message_templates`);
  url.searchParams.set(
    'fields',
    'id,name,language,status,category,parameter_format,components,rejected_reason,quality_score',
  );
  url.searchParams.set('limit',  String(limit));

  // status omitido (undefined) → APPROVED (contrato do chat).
  // status === null → sem filtro (listagem administrativa ALL).
  if (status !== null) {
    const statusValue = typeof status === 'string' && status.length > 0 ? status : 'APPROVED';
    url.searchParams.set('status', statusValue);
  }

  // Filtro por nome — somente se fornecido como string não vazia
  if (typeof name === 'string' && name.length > 0) {
    url.searchParams.set('name', name);
  }

  // Cursor de paginação — somente se fornecido como string não vazia
  if (typeof after === 'string' && after.length > 0) {
    url.searchParams.set('after', after);
  }

  return url;
}

/**
 * Valida e normaliza um item de phone number retornado pela Graph API.
 * Falha toda a operação se id ou display_phone_number estiverem ausentes/inválidos.
 * verified_name é opcional: string | null | undefined → normalizado para string | null.
 *
 * @private
 */
function normalizePhone(item) {
  if (typeof item?.id !== 'string' || item.id.length === 0) {
    throw makeError('graph_invalid_response', 'Meta Graph returned invalid phone number data');
  }

  if (typeof item?.display_phone_number !== 'string' || item.display_phone_number.length === 0) {
    throw makeError('graph_invalid_response', 'Meta Graph returned invalid phone number data');
  }

  // verified_name: string → preserva; null/undefined → null; qualquer outro tipo → fail-closed
  const vn = item.verified_name;
  let verifiedName;
  if (typeof vn === 'string') {
    verifiedName = vn;
  } else if (vn === null || vn === undefined) {
    verifiedName = null;
  } else {
    // number, boolean, object, etc. — tipo inesperado → fail-closed
    throw makeError('graph_invalid_response', 'Meta Graph returned invalid phone number data');
  }

  return {
    id:                 item.id,
    displayPhoneNumber: item.display_phone_number,
    verifiedName,
  };
}

// =============================================================================
// exchangeCodeForToken
// =============================================================================

/**
 * Troca o authorization code do Embedded Signup pelo business token do cliente.
 *
 * Endpoint: GET /oauth/access_token
 * Params:   client_id, client_secret, code
 * Omitidos: redirect_uri, grant_type (causam erro 100/subcode 36008)
 *
 * SEGURANÇA: URL final nunca logada — contém client_secret e code na query string.
 *
 * @param {string} code Authorization code do evento JS do Embedded Signup (~30s TTL)
 * @returns {Promise<{ accessToken: string }>}
 * @throws {Error} err.code in:
 *   code_exchange_failed        — HTTP não-2xx ou JSON inválido
 *   code_exchange_no_token      — 2xx mas access_token ausente ou vazio
 *   code_exchange_network_error — timeout ou falha de rede
 */
export async function exchangeCodeForToken(code) {
  if (typeof code !== 'string' || code.length === 0) {
    throw makeError('code_exchange_failed', 'Meta Graph code exchange failed');
  }

  const { appId, appSecret, graphVersion } = getMetaServerConfig();

  // Construção interna — URL final nunca exposta em logs
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/oauth/access_token`);
  url.searchParams.set('client_id',     appId);
  url.searchParams.set('client_secret', appSecret);
  url.searchParams.set('code',          code);
  // Sem redirect_uri — causa erro 100/36008 se incluído
  // Sem grant_type   — não documentado para este fluxo

  let res;
  try {
    res = await fetchWithTimeout(url, { method: 'GET' });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('code_exchange_network_error', 'Meta Graph request timed out');
    }
    throw makeError('code_exchange_network_error', 'Meta Graph network error');
  }

  if (!res.ok) {
    throw makeError('code_exchange_failed', 'Meta Graph code exchange failed');
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('code_exchange_failed', 'Meta Graph code exchange failed');
  }

  if (typeof payload?.access_token !== 'string' || payload.access_token.length === 0) {
    throw makeError('code_exchange_no_token', 'Meta Graph code exchange returned no token');
  }

  return { accessToken: payload.access_token };
}

// =============================================================================
// listWabaPhoneNumbers
// =============================================================================

/**
 * Lista todos os números de telefone de uma WABA, seguindo paginação internamente.
 *
 * Prova simultaneamente:
 *   - Business token válido
 *   - Token tem acesso à WABA informada
 *
 * Paginação anti-SSRF:
 *   - paging.next indica existência de próxima página (sinal booleano)
 *   - paging.next NUNCA é usado como URL de fetch
 *   - Próxima request sempre reconstruída internamente com cursors.after
 *
 * @param {string} accessToken Business token obtido via exchangeCodeForToken
 * @param {string} wabaId      WABA ID (numeric string — validado antes do fetch)
 * @returns {Promise<Array<{ id: string, displayPhoneNumber: string, verifiedName: string|null }>>}
 * @throws {Error} err.code in:
 *   graph_waba_inaccessible — HTTP não-2xx (token sem acesso ou WABA inválida)
 *   graph_timeout           — timeout expirado
 *   graph_network_error     — falha de rede
 *   graph_invalid_response  — JSON inválido, payload malformado, paginação inválida
 */
export async function listWabaPhoneNumbers(accessToken, wabaId) {
  // ── Validação de entrada ─────────────────────────────────────────────────────
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw makeError('graph_invalid_response', 'Meta Graph request failed');
  }

  if (typeof wabaId !== 'string' || !META_ID_RE.test(wabaId)) {
    throw makeError('graph_invalid_response', 'Meta Graph request failed');
  }

  const { graphVersion } = getMetaServerConfig();

  // ── Loop de paginação ────────────────────────────────────────────────────────
  const allNumbers  = [];
  const seenCursors = new Set();
  let pageCount = 0;
  let after     = null; // null → primeira página (sem parâmetro after)

  for (;;) {
    pageCount += 1;
    if (pageCount > MAX_PAGES) {
      throw makeError('graph_invalid_response', 'Meta Graph pagination limit exceeded');
    }

    // URL reconstruída internamente a cada iteração
    const url = buildPhoneNumbersUrl(graphVersion, wabaId, after);

    let res;
    try {
      res = await fetchWithTimeout(url, {
        method:  'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw makeError('graph_timeout', 'Meta Graph request timed out');
      }
      throw makeError('graph_network_error', 'Meta Graph network error');
    }

    if (!res.ok) {
      throw makeError('graph_waba_inaccessible', 'Meta Graph WABA inaccessible');
    }

    let payload;
    try {
      payload = await res.json();
    } catch {
      throw makeError('graph_invalid_response', 'Meta Graph invalid response');
    }

    if (!Array.isArray(payload?.data)) {
      throw makeError('graph_invalid_response', 'Meta Graph invalid response');
    }

    // Validação e normalização de cada item — fail-closed (falha toda a operação)
    for (const item of payload.data) {
      allNumbers.push(normalizePhone(item));
    }

    // ── Decisão de continuidade ──────────────────────────────────────────────
    // Sinal oficial de fim: ausência de paging.next (Graph API paginated results)
    const pagingNext = payload.paging?.next;

    if (pagingNext === undefined) {
      // paging.next ausente — sinal oficial de fim dos dados
      break;
    }

    // Qualquer valor presente que não seja string não vazia é inválido.
    // Inclui: null, '', number, boolean, object — nenhum deles é fim normal.
    if (typeof pagingNext !== 'string' || pagingNext.length === 0) {
      throw makeError('graph_invalid_response', 'Meta Graph invalid pagination response');
    }

    // paging.next sinaliza mais dados → exigir cursors.after para reconstrução interna
    const cursor = payload.paging?.cursors?.after;

    if (typeof cursor !== 'string' || cursor.length === 0) {
      throw makeError('graph_invalid_response', 'Meta Graph pagination cursor missing');
    }

    if (seenCursors.has(cursor)) {
      throw makeError('graph_invalid_response', 'Meta Graph pagination loop detected');
    }
    seenCursors.add(cursor);

    // cursor é usado somente como query param &after=<cursor>
    // paging.next nunca é executado como URL de fetch destination
    after = cursor;
  }

  return allNumbers;
}

// =============================================================================
// discoverAuthorizedWabas
// =============================================================================

/**
 * Descobre os WABA IDs autorizados pelo access token via Meta debug_token +
 * granular_scopes.
 *
 * Autentica com App Access Token (appId|appSecret) construído server-side —
 * nunca exposto ao caller em resultado, log ou mensagem de erro.
 * Retorna somente IDs do scope whatsapp_business_management.
 *
 * POLÍTICA DE TARGET_IDS INVÁLIDOS (fail-closed):
 *   Se qualquer target_id em um entry válido do scope não for string numérica
 *   não vazia, a operação inteira é rejeitada com graph_invalid_response.
 *   Não é feita filtragem silenciosa de IDs inválidos — resposta estruturalmente
 *   inconsistente indica dado não confiável e não deve ser aceita parcialmente.
 *
 * URL de debug_token NUNCA logada — contém App Access Token na query string.
 *
 * @param {string} accessToken Business token obtido via exchangeCodeForToken
 * @returns {Promise<string[]>} WABA IDs numéricos deduplicados (pode ser [])
 * @throws {Error} err.code in:
 *   graph_debug_token_failed — HTTP não-2xx
 *   graph_timeout            — timeout expirado
 *   graph_network_error      — falha de rede
 *   graph_invalid_response   — JSON inválido, payload malformado, target_id inválido
 */
export async function discoverAuthorizedWabas(accessToken) {
  // ── Validação de entrada ─────────────────────────────────────────────────────
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw makeError('graph_invalid_response', 'Meta Graph request failed');
  }

  const { appId, appSecret, graphVersion } = getMetaServerConfig();

  // App Access Token: appId|appSecret — somente em query param, nunca logado,
  // nunca retornado, nunca presente em mensagens de erro.
  const appAccessToken = `${appId}|${appSecret}`;

  // URL contém access_token — nunca logada (mesma política de exchangeCodeForToken)
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/debug_token`);
  url.searchParams.set('input_token',  accessToken);
  url.searchParams.set('access_token', appAccessToken);

  let res;
  try {
    res = await fetchWithTimeout(url, { method: 'GET' });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('graph_timeout', 'Meta Graph request timed out');
    }
    throw makeError('graph_network_error', 'Meta Graph network error');
  }

  if (!res.ok) {
    throw makeError('graph_debug_token_failed', 'Meta Graph debug_token request failed');
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('graph_invalid_response', 'Meta Graph invalid response');
  }

  // data deve ser um objeto não-nulo — estrutura mínima esperada
  if (typeof payload?.data !== 'object' || payload.data === null || Array.isArray(payload.data)) {
    throw makeError('graph_invalid_response', 'Meta Graph invalid response');
  }

  const { granular_scopes } = payload.data;

  // granular_scopes ausente (undefined) → token sem nenhum scope granular → []
  // Válido semanticamente: token pode não ter autorizado nenhum recurso WABA.
  if (granular_scopes === undefined) {
    return [];
  }

  // granular_scopes presente mas não é array → inconsistência estrutural → fail-closed
  if (!Array.isArray(granular_scopes)) {
    throw makeError('graph_invalid_response', 'Meta Graph invalid response');
  }

  // ── Extração de WABA IDs ─────────────────────────────────────────────────────
  // Set garante deduplicação entre múltiplos entries do mesmo scope
  const wabaIds = new Set();

  for (const entry of granular_scopes) {
    // Ignorar silenciosamente entries que não são do scope WhatsApp Business.
    // Qualquer outro scope é irrelevante — sem falha.
    if (typeof entry?.scope !== 'string' || entry.scope !== WA_SCOPE) {
      continue;
    }

    // Entry do scope correto mas target_ids não é array → inconsistência → fail-closed
    if (!Array.isArray(entry.target_ids)) {
      throw makeError('graph_invalid_response', 'Meta Graph invalid response');
    }

    // target_ids vazio → scope presente mas sem WABAs autorizadas → contribui []
    for (const id of entry.target_ids) {
      // POLÍTICA FAIL-CLOSED:
      // Qualquer ID inválido junto com IDs válidos → rejeita operação inteira.
      // Resposta estruturalmente inconsistente não é aceita parcialmente.
      if (typeof id !== 'string' || !META_ID_RE.test(id)) {
        throw makeError('graph_invalid_response', 'Meta Graph invalid response');
      }
      wabaIds.add(id);
    }
  }

  return Array.from(wabaIds);
}

// =============================================================================
// listMessageTemplates
// =============================================================================

/**
 * Lista message templates de uma WABA via Graph API.
 * Busca UMA página por chamada — sem auto-follow de paginação.
 * Paginação cursor-based controlada pelo caller via nextCursor retornado.
 *
 * Endpoint: GET /{WABA_ID}/message_templates
 * Fields:   id, name, language, status, category, parameter_format, components
 *
 * SEGURANÇA:
 *   - paging.next NUNCA usado como URL de fetch (anti-SSRF)
 *   - nextCursor sempre extraído de paging.cursors.after (reconstrução interna)
 *   - accessToken vai SOMENTE no header Authorization: Bearer
 *   - token nunca presente em mensagens de erro ou logs
 *
 * @param {string} token              Business token da instância
 * @param {string} wabaId             WABA ID (numeric string — validado antes do fetch)
 * @param {object} [options={}]
 * @param {string|null} [options.status] Filtro de status (padrão: 'APPROVED'; null = todos)
 * @param {string} [options.name]     Filtro por nome exato do template
 * @param {number} [options.limit]    Itens por página (padrão: 100)
 * @param {string} [options.after]    Cursor para próxima página
 * @returns {Promise<{ templates: Array, nextCursor: string|null }>}
 * @throws {Error} err.code in:
 *   graph_templates_invalid_input — token ou wabaId inválidos (sem fetch)
 *   graph_templates_failed        — HTTP não-2xx do Graph
 *   graph_timeout                 — AbortError / timeout expirado
 *   graph_network_error           — falha de rede não-timeout
 *   graph_invalid_response        — JSON inválido, payload malformado, cursor inconsistente
 */
export async function listMessageTemplates(token, wabaId, options = {}) {
  // ── Validação de entrada (fail-closed antes de qualquer fetch) ────────────
  if (typeof token !== 'string' || token.length === 0) {
    throw makeError('graph_templates_invalid_input', 'Meta Graph templates: invalid input');
  }

  if (typeof wabaId !== 'string' || !META_ID_RE.test(wabaId)) {
    throw makeError('graph_templates_invalid_input', 'Meta Graph templates: invalid input');
  }

  const { graphVersion } = getMetaServerConfig();

  // URL reconstruída internamente — nunca usa valor externo como base de URL
  const url = buildTemplatesUrl(graphVersion, wabaId, options);

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method:  'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('graph_timeout', 'Meta Graph request timed out');
    }
    throw makeError('graph_network_error', 'Meta Graph network error');
  }

  if (!res.ok) {
    throw makeError('graph_templates_failed', 'Meta Graph templates request failed');
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('graph_invalid_response', 'Meta Graph invalid response');
  }

  if (!Array.isArray(payload?.data)) {
    throw makeError('graph_invalid_response', 'Meta Graph invalid response');
  }

  // ── Paginação cursor-based ────────────────────────────────────────────────
  // paging.next sinaliza existência de próxima página (sinal booleano).
  // paging.next NUNCA é usado como URL de fetch — somente como sinal (anti-SSRF).
  // nextCursor é sempre extraído de paging.cursors.after para reconstrução interna.
  let nextCursor = null;
  const pagingNext = payload.paging?.next;

  if (typeof pagingNext === 'string' && pagingNext.length > 0) {
    // paging.next presente e válido → deve haver cursor after para next page
    const cursor = payload.paging?.cursors?.after;
    if (typeof cursor !== 'string' || cursor.length === 0) {
      throw makeError('graph_invalid_response', 'Meta Graph invalid response');
    }
    nextCursor = cursor;
  }
  // Se paging.next ausente, undefined, null, ou não-string → última página → nextCursor = null

  return {
    templates:  payload.data,
    nextCursor,
  };
}

const CREATE_TEMPLATE_STATUSES = new Set([
  'APPROVED',
  'PENDING',
  'REJECTED',
  'PAUSED',
  'DISABLED',
  'IN_APPEAL',
  'PENDING_DELETION',
]);

/**
 * Cria um message template na WABA via Graph API.
 *
 * Endpoint: POST /{graphVersion}/{wabaId}/message_templates
 *
 * O payload já deve ter sido validado por templateCreate.buildGraphCreatePayload.
 * Este cliente reenvia somente campos allowlist — nunca waba_id extra, token
 * ou componentes arbitrários além do array já sanitizado.
 *
 * @param {string} token
 * @param {string} wabaId
 * @param {object} payload
 * @returns {Promise<{ id: string, status: string, category: string }>}
 * @throws {Error} err.code in:
 *   graph_templates_invalid_input
 *   graph_template_create_failed
 *   graph_timeout
 *   graph_network_error
 *   graph_invalid_response
 */
function publicGraphCreateMessage(raw) {
  if (typeof raw !== 'string') return '';
  const text = raw
    .replace(/Bearer\s+\S+/gi, '')
    .replace(/EAA[A-Za-z0-9]+/g, '')
    .replace(/\b\d{8,}\b/g, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 180 ? text.slice(0, 180) : text;
}

export async function createMessageTemplate(token, wabaId, payload) {
  if (typeof token !== 'string' || token.length === 0) {
    throw makeError('graph_templates_invalid_input', 'Meta Graph templates: invalid input');
  }
  if (typeof wabaId !== 'string' || !META_ID_RE.test(wabaId)) {
    throw makeError('graph_templates_invalid_input', 'Meta Graph templates: invalid input');
  }
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw makeError('graph_templates_invalid_input', 'Meta Graph templates: invalid input');
  }
  if (typeof payload.name !== 'string' || payload.name.length === 0) {
    throw makeError('graph_templates_invalid_input', 'Meta Graph templates: invalid input');
  }
  if (typeof payload.language !== 'string' || payload.language.length === 0) {
    throw makeError('graph_templates_invalid_input', 'Meta Graph templates: invalid input');
  }
  if (typeof payload.category !== 'string' || payload.category.length === 0) {
    throw makeError('graph_templates_invalid_input', 'Meta Graph templates: invalid input');
  }
  if (!Array.isArray(payload.components) || payload.components.length === 0) {
    throw makeError('graph_templates_invalid_input', 'Meta Graph templates: invalid input');
  }

  const { graphVersion } = getMetaServerConfig();
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${wabaId}/message_templates`);

  const body = JSON.stringify({
    name: payload.name,
    language: payload.language,
    category: payload.category,
    parameter_format: payload.parameter_format === 'NAMED' ? 'NAMED' : 'POSITIONAL',
    allow_category_change: true,
    components: payload.components,
  });

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      const timeout = makeError('graph_timeout', 'Meta Graph request timed out');
      timeout.networkErrorName = 'AbortError';
      throw timeout;
    }
    const network = makeError('graph_network_error', 'Meta Graph network error');
    if (typeof err?.name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(err.name)) {
      network.networkErrorName = err.name;
    }
    throw network;
  }

  if (!res.ok) {
    let publicMessage = '';
    const error = makeError('graph_template_create_failed', 'Meta Graph template create failed');
    if (typeof res.status === 'number') error.graphStatus = res.status;
    try {
      const parsed = await res.json();
      publicMessage = publicGraphCreateMessage(parsed?.error?.error_user_msg || parsed?.error?.message || '');
      const graphError = parsed?.error;
      if (graphError && typeof graphError === 'object' && !Array.isArray(graphError)) {
        if (Number.isInteger(graphError.code)) error.metaErrorCode = graphError.code;
        if (Number.isInteger(graphError.error_subcode)) error.metaSubcode = graphError.error_subcode;
        if (typeof graphError.type === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(graphError.type)) {
          error.metaErrorType = graphError.type;
        }
        if (typeof graphError.fbtrace_id === 'string' && /^[A-Za-z0-9_-]{4,80}$/.test(graphError.fbtrace_id)) {
          error.fbtraceId = graphError.fbtrace_id;
        }
      }
    } catch {
      publicMessage = '';
      error.responseNotJson = true;
    }
    if (publicMessage) error.publicMessage = publicMessage;
    throw error;
  }

  let graphPayload;
  try {
    graphPayload = await res.json();
  } catch {
    const invalid = makeError('graph_invalid_response', 'Meta Graph invalid response');
    invalid.responseNotJson = true;
    if (typeof res.status === 'number') invalid.graphStatus = res.status;
    throw invalid;
  }

  const rawId = graphPayload?.id;
  const id = typeof rawId === 'string'
    ? rawId
    : (typeof rawId === 'number' && Number.isFinite(rawId) ? String(rawId) : '');
  const status = typeof graphPayload?.status === 'string' ? graphPayload.status.toUpperCase() : '';
  const category = typeof graphPayload?.category === 'string' ? graphPayload.category.toUpperCase() : payload.category;
  if (id.length === 0) {
    throw makeError('graph_invalid_response', 'Meta Graph invalid response');
  }
  if (!CREATE_TEMPLATE_STATUSES.has(status)) {
    throw makeError('graph_invalid_response', 'Meta Graph invalid response');
  }

  return { id, status, category };
}

// =============================================================================
// sendTextMessage
// =============================================================================

/**
 * Envia uma mensagem de texto via WhatsApp Cloud API.
 *
 * Endpoint: POST /{graphVersion}/{phoneNumberId}/messages
 *
 * Payload construído INTERNAMENTE — não aceita payload arbitrário do caller.
 * Estrutura enviada ao Graph:
 *   { messaging_product, recipient_type, to, type, text: { body } }
 *
 * SEGURANÇA:
 *   - accessToken nunca logado, nunca presente em mensagem de erro
 *   - to nunca logado
 *   - text nunca logado
 *   - URL construída internamente — sem SSRF por valor externo
 *   - Payload construído internamente — sem injection de campos arbitrários
 *
 * @param {string} accessToken   Business token da instância (nunca logar)
 * @param {string} phoneNumberId Phone Number ID da instância (numeric string)
 * @param {string} to            Número de destino — somente dígitos, sem '+'
 * @param {string} text          Corpo da mensagem (não vazio após trim, max 4096 chars)
 * @returns {Promise<{ messageId: string }>}
 * @throws {Error} err.code in:
 *   send_invalid_input    — validação falhou antes do fetch (sem rede)
 *   send_failed           — HTTP não-2xx do Graph
 *                          (pode incluir metaErrorCode/metaSubcode numéricos;
 *                           nunca inclui Graph message, type ou fbtrace_id)
 *   send_timeout          — AbortError / timeout expirado
 *   send_network_error    — falha de rede não-timeout
 *   send_invalid_response — HTTP 2xx mas response sem message id válido
 */
export async function sendTextMessage(accessToken, phoneNumberId, to, text, contextMessageId) {
  // ── Validação de entrada (fail-closed antes de qualquer fetch) ────────────
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw makeError('send_invalid_input', 'Meta send: invalid input');
  }

  if (typeof phoneNumberId !== 'string' || !META_ID_RE.test(phoneNumberId)) {
    throw makeError('send_invalid_input', 'Meta send: invalid input');
  }

  if (typeof to !== 'string' || !TO_PHONE_RE.test(to)) {
    throw makeError('send_invalid_input', 'Meta send: invalid input');
  }

  if (typeof text !== 'string' || text.trim().length === 0) {
    throw makeError('send_invalid_input', 'Meta send: invalid input');
  }

  if (text.length > MAX_TEXT_BODY_LENGTH) {
    throw makeError('send_invalid_input', 'Meta send: invalid input');
  }

  if (
    contextMessageId != null
    && (typeof contextMessageId !== 'string'
      || contextMessageId.length === 0
      || contextMessageId.length > 256
      || contextMessageId !== contextMessageId.trim())
  ) {
    throw makeError('send_invalid_input', 'Meta send: invalid input');
  }

  const { graphVersion } = getMetaServerConfig();

  // URL construída internamente — nunca usa valor externo como base de URL
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${phoneNumberId}/messages`);

  // Payload construído internamente — não expõe campos arbitrários ao Graph
  const requestBody = {
    messaging_product: 'whatsapp',
    recipient_type:    'individual',
    to,
    type:              'text',
    text:              { body: text.trim() },
  };
  if (typeof contextMessageId === 'string') {
    requestBody.context = { message_id: contextMessageId };
  }
  const body = JSON.stringify(requestBody);

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method:  'POST',
      headers: {
        Authorization:  `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('send_timeout', 'Meta send request timed out');
    }
    throw makeError('send_network_error', 'Meta send network error');
  }

  if (!res.ok) {
    const errObj = makeError('send_failed', 'Meta send failed');
    errObj.graphStatus = res.status;
    const raw = await readSendErrorBodyLimited(res, GRAPH_SEND_ERROR_BODY_MAX_BYTES);
    if (raw != null) {
      try {
        attachSafeSendMetaCodes(errObj, JSON.parse(raw));
      } catch {
        // JSON inválido — send_failed sem metaErrorCode.
      }
    }
    throw errObj;
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('send_invalid_response', 'Meta send invalid response');
  }

  // Extrair somente o primeiro message id válido da resposta Graph.
  // Resposta esperada: { messages: [{ id: "wamid.xxx" }], ... }
  const messageId = payload?.messages?.[0]?.id;
  if (typeof messageId !== 'string' || messageId.length === 0) {
    throw makeError('send_invalid_response', 'Meta send invalid response');
  }

  return { messageId };
}

/**
 * Reação da empresa numa mensagem recebida.
 * emoji vazio remove. O Graph só confirma sent; delivered e read não vêm.
 */
export async function sendReactionMessage(accessToken, phoneNumberId, to, targetMessageId, emoji) {
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw makeError('send_invalid_input', 'Meta send: invalid input');
  }
  if (typeof phoneNumberId !== 'string' || !META_ID_RE.test(phoneNumberId)) {
    throw makeError('send_invalid_input', 'Meta send: invalid input');
  }
  if (typeof to !== 'string' || !TO_PHONE_RE.test(to)) {
    throw makeError('send_invalid_input', 'Meta send: invalid input');
  }
  if (
    typeof targetMessageId !== 'string'
    || targetMessageId.length === 0
    || targetMessageId.length > 256
    || targetMessageId !== targetMessageId.trim()
  ) {
    throw makeError('send_invalid_input', 'Meta send: invalid input');
  }
  const stored = typeof emoji === 'string' ? emoji.trim() : '';
  if (stored.length > 32) {
    throw makeError('send_invalid_input', 'Meta send: invalid input');
  }

  const { graphVersion } = getMetaServerConfig();
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${phoneNumberId}/messages`);
  const body = JSON.stringify({
    messaging_product: 'whatsapp',
    recipient_type:    'individual',
    to,
    type:              'reaction',
    reaction: {
      message_id: targetMessageId,
      emoji:      stored,
    },
  });

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method:  'POST',
      headers: {
        Authorization:  `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('send_timeout', 'Meta send request timed out');
    }
    throw makeError('send_network_error', 'Meta send network error');
  }

  if (!res.ok) {
    const errObj = makeError('send_failed', 'Meta send failed');
    errObj.graphStatus = res.status;
    const raw = await readSendErrorBodyLimited(res, GRAPH_SEND_ERROR_BODY_MAX_BYTES);
    if (raw != null) {
      try {
        attachSafeSendMetaCodes(errObj, JSON.parse(raw));
      } catch {
        // JSON inválido — send_failed sem metaErrorCode.
      }
    }
    throw errObj;
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('send_invalid_response', 'Meta send invalid response');
  }

  const messageId = payload?.messages?.[0]?.id;
  if (typeof messageId !== 'string' || messageId.length === 0) {
    throw makeError('send_invalid_response', 'Meta send invalid response');
  }
  return { messageId };
}

// =============================================================================
// sendAudioMessage
// =============================================================================

/**
 * Envia uma mensagem de áudio via WhatsApp Cloud API a partir de um media_id
 * já obtido (uploadMedia). Primitiva de transporte — sem auth, tenant, S3,
 * validação de MIME ou janela de 24h.
 *
 * Endpoint: POST /{graphVersion}/{phoneNumberId}/messages
 *
 * Payload construído INTERNAMENTE — não aceita payload arbitrário do caller.
 * Estrutura enviada ao Graph:
 *   { messaging_product, recipient_type, to, type: 'audio', audio: { id [, voice] } }
 *
 * `audio.voice` entra SOMENTE quando options.voice === true (booleano estrito).
 * false, omitido ou options ausente → campo voice omitido (áudio básico).
 * O caller é responsável por garantir OGG Opus antes de passar voice: true.
 *
 * Exatamente UMA tentativa HTTP — sem retry automático.
 * Timeout: GRAPH_TIMEOUT_MS (10 s) por omissão. options.timeoutMs, se presente,
 * substitui somente esta chamada (inteiro 1–60000 ms). Inválido → invalid_input.
 *
 * SEGURANÇA:
 *   - accessToken nunca logado, nunca presente em mensagem de erro
 *   - to e mediaId nunca logados
 *   - URL construída internamente — sem SSRF por valor externo
 *   - Payload construído internamente — sem injection de campos arbitrários
 *
 * @param {string}  accessToken   Business token da instância (nunca logar)
 * @param {string}  phoneNumberId Phone Number ID da instância (numeric string)
 * @param {string}  to            Número de destino — somente dígitos, sem '+'
 * @param {string}  mediaId       ID numérico retornado por uploadMedia
 * @param {{ voice?: boolean, timeoutMs?: number }} [options]
 *   voice: true → inclui audio.voice=true. Qualquer outro valor de voice
 *   que não seja boolean → send_audio_invalid_input (fail-closed).
 *   timeoutMs omitido → GRAPH_TIMEOUT_MS. Inválido → send_audio_invalid_input.
 * @returns {Promise<{ messageId: string }>}
 * @throws {Error} err.code in:
 *   send_audio_invalid_input    — validação falhou antes do fetch (sem rede)
 *   send_audio_failed           — HTTP não-2xx do Graph
 *                                (pode incluir metaErrorCode/metaSubcode numéricos;
 *                                 nunca inclui Graph message, type ou fbtrace_id)
 *   send_audio_timeout          — AbortError / timeout expirado
 *   send_audio_network_error    — falha de rede não-timeout
 *   send_audio_invalid_response — HTTP 2xx mas response sem message id válido
 */
export async function sendAudioMessage(accessToken, phoneNumberId, to, mediaId, options) {
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw makeError('send_audio_invalid_input', 'Meta send audio: invalid input');
  }

  if (typeof phoneNumberId !== 'string' || !META_ID_RE.test(phoneNumberId)) {
    throw makeError('send_audio_invalid_input', 'Meta send audio: invalid input');
  }

  if (typeof to !== 'string' || !TO_PHONE_RE.test(to)) {
    throw makeError('send_audio_invalid_input', 'Meta send audio: invalid input');
  }

  if (typeof mediaId !== 'string' || !META_ID_RE.test(mediaId)) {
    throw makeError('send_audio_invalid_input', 'Meta send audio: invalid input');
  }

  let voiceEnabled = false;
  let timeoutMs = GRAPH_TIMEOUT_MS;
  if (options !== undefined) {
    if (options == null || typeof options !== 'object' || Array.isArray(options)) {
      throw makeError('send_audio_invalid_input', 'Meta send audio: invalid input');
    }
    if (options.voice !== undefined && typeof options.voice !== 'boolean') {
      throw makeError('send_audio_invalid_input', 'Meta send audio: invalid input');
    }
    voiceEnabled = options.voice === true;
    const resolvedTimeout = resolveTimeoutMs(options.timeoutMs, GRAPH_TIMEOUT_MS);
    if (resolvedTimeout == null) {
      throw makeError('send_audio_invalid_input', 'Meta send audio: invalid input');
    }
    timeoutMs = resolvedTimeout;
  }

  const { graphVersion } = getMetaServerConfig();

  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${phoneNumberId}/messages`);

  const audio = { id: mediaId };
  if (voiceEnabled) {
    audio.voice = true;
  }

  const body = JSON.stringify({
    messaging_product: 'whatsapp',
    recipient_type:    'individual',
    to,
    type:              'audio',
    audio,
  });

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method:  'POST',
      headers: {
        Authorization:  `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body,
    }, timeoutMs);
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('send_audio_timeout', 'Meta send audio request timed out');
    }
    throw makeError('send_audio_network_error', 'Meta send audio network error');
  }

  if (!res.ok) {
    const errObj = makeError('send_audio_failed', 'Meta send audio failed');
    errObj.graphStatus = res.status;
    const raw = await readSendErrorBodyLimited(res, GRAPH_SEND_ERROR_BODY_MAX_BYTES);
    if (raw != null) {
      try {
        attachSafeSendMetaCodes(errObj, JSON.parse(raw));
      } catch {
        // JSON inválido — send_audio_failed sem metaErrorCode.
      }
    }
    throw errObj;
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('send_audio_invalid_response', 'Meta send audio invalid response');
  }

  const messageId = payload?.messages?.[0]?.id;
  if (typeof messageId !== 'string' || messageId.length === 0) {
    throw makeError('send_audio_invalid_response', 'Meta send audio invalid response');
  }

  return { messageId };
}

const SESSION_MEDIA_TYPES = new Set(['image', 'video', 'document']);

export async function sendSessionMediaMessage(accessToken, phoneNumberId, to, mediaId, mediaType, options) {
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw makeError('send_media_invalid_input', 'Meta send media: invalid input');
  }
  if (typeof phoneNumberId !== 'string' || !META_ID_RE.test(phoneNumberId)) {
    throw makeError('send_media_invalid_input', 'Meta send media: invalid input');
  }
  if (typeof to !== 'string' || !TO_PHONE_RE.test(to)) {
    throw makeError('send_media_invalid_input', 'Meta send media: invalid input');
  }
  if (typeof mediaId !== 'string' || !META_ID_RE.test(mediaId)) {
    throw makeError('send_media_invalid_input', 'Meta send media: invalid input');
  }
  if (!SESSION_MEDIA_TYPES.has(mediaType)) {
    throw makeError('send_media_invalid_input', 'Meta send media: invalid input');
  }
  const timeoutMs = resolveTimeoutMs(options?.timeoutMs, GRAPH_TIMEOUT_MS);
  if (timeoutMs == null) throw makeError('send_media_invalid_input', 'Meta send media: invalid input');
  const caption = options?.caption;
  if (caption != null && (typeof caption !== 'string' || caption.length > 1024)) {
    throw makeError('send_media_invalid_input', 'Meta send media: invalid input');
  }
  const filename = options?.filename;
  if (filename != null && (typeof filename !== 'string' || filename.length === 0 || filename.length > 200)) {
    throw makeError('send_media_invalid_input', 'Meta send media: invalid input');
  }

  const { graphVersion } = getMetaServerConfig();
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${phoneNumberId}/messages`);
  const media = { id: mediaId };
  if (typeof caption === 'string' && caption.length > 0) media.caption = caption;
  if (mediaType === 'document' && typeof filename === 'string') media.filename = filename;
  const body = JSON.stringify({
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: mediaType,
    [mediaType]: media,
  });

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body,
    }, timeoutMs);
  } catch (err) {
    if (err?.name === 'AbortError') throw makeError('send_media_timeout', 'Meta send media request timed out');
    throw makeError('send_media_network_error', 'Meta send media network error');
  }
  if (!res.ok) throw makeError('send_media_failed', 'Meta send media failed');
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('send_media_invalid_response', 'Meta send media invalid response');
  }
  const messageId = payload?.messages?.[0]?.id;
  if (typeof messageId !== 'string' || messageId.length === 0) {
    throw makeError('send_media_invalid_response', 'Meta send media invalid response');
  }
  return { messageId };
}

// =============================================================================
// registerPhoneNumber
// =============================================================================

/**
 * Registra um phone_number_id na WhatsApp Cloud API.
 *
 * Endpoint: POST /{graphVersion}/{phoneNumberId}/register
 *
 * Payload construído INTERNAMENTE:
 *   { messaging_product: "whatsapp", pin }
 *
 * SEGURANÇA:
 *   - accessToken nunca logado, nunca presente em mensagem de erro
 *   - PIN nunca logado, nunca presente em mensagem de erro
 *   - phoneNumberId nunca logado
 *   - URL construída internamente — sem SSRF por valor externo
 *   - Em non-2xx: preserva SOMENTE graphStatus, metaErrorCode, metaSubcode
 *     (campos numéricos seguros para diagnóstico — sem message, fbtrace, body)
 *
 * @param {string} accessToken   Business token da instância (nunca logar)
 * @param {string} phoneNumberId Phone Number ID da instância (numeric string)
 * @param {string} pin           PIN de 6 dígitos exatos (nunca logar)
 * @returns {Promise<{ ok: true }>}
 * @throws {Error} err.code in:
 *   register_invalid_input    — validação falhou antes do fetch (sem rede)
 *   register_failed           — HTTP não-2xx do Graph
 *   register_timeout          — AbortError / timeout expirado
 *   register_network_error    — falha de rede não-timeout
 *   register_invalid_response — HTTP 2xx mas response semanticamente inválida
 */
export async function registerPhoneNumber(accessToken, phoneNumberId, pin) {
  // ── Validação de entrada (fail-closed antes de qualquer fetch) ────────────
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw makeError('register_invalid_input', 'Meta register: invalid input');
  }

  if (typeof phoneNumberId !== 'string' || !META_ID_RE.test(phoneNumberId)) {
    throw makeError('register_invalid_input', 'Meta register: invalid input');
  }

  // PIN: exatamente 6 dígitos — mesma regex de pinCrypto.js
  if (typeof pin !== 'string' || !/^[0-9]{6}$/.test(pin)) {
    throw makeError('register_invalid_input', 'Meta register: invalid input');
  }

  const { graphVersion } = getMetaServerConfig();

  // URL construída internamente — nunca usa valor externo como base de URL
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${phoneNumberId}/register`);

  // Payload construído internamente
  const body = JSON.stringify({
    messaging_product: 'whatsapp',
    pin,
  });

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method:  'POST',
      headers: {
        Authorization:  `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body,
    }, GRAPH_PROVISION_TIMEOUT_MS);
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('register_timeout', 'Meta register request timed out');
    }
    throw makeError('register_network_error', 'Meta register network error');
  }

  if (!res.ok) {
    // Preservar SOMENTE campos seguros para diagnóstico — sem message, fbtrace, body raw.
    // Leitura do body tentada em best-effort: falha silenciosa (body pode não ser JSON).
    const errObj = makeError('register_failed', 'Meta register failed');
    errObj.graphStatus = res.status;
    try {
      const errPayload = await res.json();
      const code    = errPayload?.error?.code;
      const subcode = errPayload?.error?.error_subcode;
      if (typeof code    === 'number') errObj.metaErrorCode = code;
      if (typeof subcode === 'number') errObj.metaSubcode   = subcode;
    } catch {
      // Body não é JSON válido — sem dados adicionais. Não falhar por isso.
    }
    throw errObj;
  }

  // ── Validação da resposta 2xx ──────────────────────────────────────────────
  // A Graph API retorna { success: true } para registration bem-sucedido.
  // Aceitar também resposta sem body (201 sem conteúdo) como sucesso válido.
  let payload;
  try {
    payload = await res.json();
  } catch {
    // Corpo ausente ou não-JSON em 2xx — aceitar como sucesso (alguns 201 são empty)
    return { ok: true };
  }

  // Se há body JSON, verificar que não indica falha explícita (success: false).
  if (payload !== null && typeof payload === 'object' && payload.success === false) {
    throw makeError('register_invalid_response', 'Meta register invalid response');
  }

  return { ok: true };
}

// =============================================================================
// setTwoStepVerificationPin
// =============================================================================

/**
 * Define ou altera o PIN de two-step verification de um phone_number_id
 * já registrado na WhatsApp Cloud API.
 *
 * Endpoint: POST /{graphVersion}/{phoneNumberId}
 *
 * Payload construído INTERNAMENTE:
 *   { pin }
 *
 * DIFERENÇA CRÍTICA vs registerPhoneNumber:
 *   - NÃO inclui messaging_product no body
 *   - NÃO exige conhecer o PIN anterior
 *   - Funciona em números com status Connected
 *   - Sucesso EXIGE payload { success: true } — não aceita body vazio
 *
 * SEGURANÇA:
 *   - accessToken nunca logado, nunca presente em mensagem de erro
 *   - PIN nunca logado, nunca presente em mensagem de erro
 *   - phoneNumberId nunca logado
 *   - URL construída internamente — sem SSRF por valor externo
 *   - Em non-2xx: preserva SOMENTE graphStatus, metaErrorCode, metaSubcode
 *
 * @param {string} accessToken   Business token da instância (nunca logar)
 * @param {string} phoneNumberId Phone Number ID da instância (numeric string)
 * @param {string} pin           PIN de 6 dígitos exatos (nunca logar)
 * @returns {Promise<{ ok: true }>}
 * @throws {Error} err.code in:
 *   set_pin_invalid_input    — validação falhou antes do fetch (sem rede)
 *   set_pin_failed           — HTTP não-2xx do Graph
 *   set_pin_timeout          — AbortError / timeout expirado
 *   set_pin_network_error    — falha de rede não-timeout
 *   set_pin_invalid_response — HTTP 2xx mas payload ≠ { success: true }
 */
export async function setTwoStepVerificationPin(accessToken, phoneNumberId, pin) {
  // ── Validação de entrada (fail-closed antes de qualquer fetch) ────────────
  if (typeof accessToken !== 'string' || accessToken.trim().length === 0) {
    throw makeError('set_pin_invalid_input', 'Meta set_pin: invalid input');
  }

  if (typeof phoneNumberId !== 'string' || !META_ID_RE.test(phoneNumberId)) {
    throw makeError('set_pin_invalid_input', 'Meta set_pin: invalid input');
  }

  // PIN: exatamente 6 dígitos — mesma regex de pinCrypto.js
  if (typeof pin !== 'string' || !/^[0-9]{6}$/.test(pin)) {
    throw makeError('set_pin_invalid_input', 'Meta set_pin: invalid input');
  }

  const { graphVersion } = getMetaServerConfig();

  // URL construída internamente — endpoint é o phoneNumberId SEM sufixo /register
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${phoneNumberId}`);

  // Payload contém SOMENTE { pin } — NÃO inclui messaging_product (diferença do /register)
  const body = JSON.stringify({ pin });

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method:  'POST',
      headers: {
        Authorization:  `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body,
    }, GRAPH_PROVISION_TIMEOUT_MS);
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('set_pin_timeout', 'Meta set_pin request timed out');
    }
    throw makeError('set_pin_network_error', 'Meta set_pin network error');
  }

  if (!res.ok) {
    // Preservar SOMENTE campos seguros para diagnóstico — sem message, fbtrace, body raw.
    const errObj = makeError('set_pin_failed', 'Meta set_pin failed');
    errObj.graphStatus = res.status;
    try {
      const errPayload = await res.json();
      const code    = errPayload?.error?.code;
      const subcode = errPayload?.error?.error_subcode;
      if (typeof code    === 'number') errObj.metaErrorCode = code;
      if (typeof subcode === 'number') errObj.metaSubcode   = subcode;
    } catch {
      // Body não é JSON válido — sem dados adicionais.
    }
    throw errObj;
  }

  // ── Validação da resposta 2xx ──────────────────────────────────────────────
  // O endpoint POST /{phoneNumberId} SEMPRE retorna { "success": true } em sucesso.
  // Diferente de registerPhoneNumber, NÃO aceitamos body vazio como sucesso válido.
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('set_pin_invalid_response', 'Meta set_pin invalid response');
  }

  // Sucesso somente se payload é objeto não-array com success === true
  if (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    payload.success !== true
  ) {
    throw makeError('set_pin_invalid_response', 'Meta set_pin invalid response');
  }

  return { ok: true };
}

// =============================================================================
// sendTemplateMessage
// =============================================================================

/**
 * Envia uma mensagem de template aprovado via WhatsApp Cloud API.
 *
 * Endpoint: POST /{graphVersion}/{phoneNumberId}/messages
 *
 * Payload construído INTERNAMENTE a partir dos argumentos — não aceita payload
 * Graph arbitrário do caller. A responsabilidade de validar se o template está
 * APPROVED e se os components são semanticamente corretos é do endpoint
 * send-template.js (camada de negócio), não desta primitive.
 *
 * Estrutura enviada ao Graph:
 *   {
 *     messaging_product: "whatsapp",
 *     recipient_type: "individual",
 *     to,
 *     type: "template",
 *     template: { name, language: { code }, components? }
 *   }
 *
 * SEGURANÇA:
 *   - accessToken nunca logado, nunca presente em mensagem de erro
 *   - to nunca logado
 *   - URL construída internamente — sem SSRF por valor externo
 *   - Payload construído internamente — sem injection de campos arbitrários
 *   - components passados diretamente do caller (já validados/construídos server-side)
 *
 * @param {string} token          Business token da instância (nunca logar)
 * @param {string} phoneNumberId  Phone Number ID da instância (numeric string)
 * @param {string} to             Número de destino — somente dígitos, sem '+'
 * @param {object} template       Objeto de template
 * @param {string} template.name           Nome do template aprovado
 * @param {object} template.language
 * @param {string} template.language.code  Código de idioma (ex: 'pt_BR')
 * @param {Array}  [template.components]   Components de substituição (opcional)
 * @returns {Promise<{ messageId: string }>}
 * @throws {Error} err.code in:
 *   send_template_invalid_input    — validação falhou antes do fetch (sem rede)
 *   send_template_failed           — HTTP não-2xx do Graph
 *   send_template_timeout          — AbortError / timeout expirado
 *   send_template_network_error    — falha de rede não-timeout
 *   send_template_invalid_response — HTTP 2xx mas response sem message id válido
 */
export async function sendTemplateMessage(token, phoneNumberId, to, template) {
  // ── Validação de entrada (fail-closed antes de qualquer fetch) ────────────
  if (typeof token !== 'string' || token.length === 0) {
    throw makeError('send_template_invalid_input', 'Meta send template: invalid input');
  }

  if (typeof phoneNumberId !== 'string' || !META_ID_RE.test(phoneNumberId)) {
    throw makeError('send_template_invalid_input', 'Meta send template: invalid input');
  }

  if (typeof to !== 'string' || !TO_PHONE_RE.test(to)) {
    throw makeError('send_template_invalid_input', 'Meta send template: invalid input');
  }

  // template.name: string não-vazia após trim
  if (typeof template?.name !== 'string' || template.name.trim().length === 0) {
    throw makeError('send_template_invalid_input', 'Meta send template: invalid input');
  }

  // template.language.code: string não-vazia após trim
  if (typeof template?.language?.code !== 'string' || template.language.code.trim().length === 0) {
    throw makeError('send_template_invalid_input', 'Meta send template: invalid input');
  }

  // template.components: se presente, deve ser array
  if (template.components !== undefined && !Array.isArray(template.components)) {
    throw makeError('send_template_invalid_input', 'Meta send template: invalid input');
  }

  const { graphVersion } = getMetaServerConfig();

  // URL construída internamente — nunca usa valor externo como base de URL
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${phoneNumberId}/messages`);

  // Payload construído internamente.
  // components incluído somente quando presente (undefined → campo omitido).
  const templatePayload = {
    name:     template.name,
    language: { code: template.language.code },
  };
  if (Array.isArray(template.components)) {
    templatePayload.components = template.components;
  }

  const body = JSON.stringify({
    messaging_product: 'whatsapp',
    recipient_type:    'individual',
    to,
    type:              'template',
    template:          templatePayload,
  });

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method:  'POST',
      headers: {
        Authorization:  `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('send_template_timeout', 'Meta send template request timed out');
    }
    throw makeError('send_template_network_error', 'Meta send template network error');
  }

  if (!res.ok) {
    const errObj = makeError('send_template_failed', 'Meta send template failed');
    errObj.graphStatus = res.status;
    const raw = await readSendErrorBodyLimited(res, GRAPH_SEND_ERROR_BODY_MAX_BYTES);
    if (raw != null) {
      try {
        attachSafeSendMetaCodes(errObj, JSON.parse(raw));
      } catch {
        // JSON inválido — send_template_failed sem metaErrorCode.
      }
    }
    throw errObj;
  }

  let responseData;
  try {
    responseData = await res.json();
  } catch {
    throw makeError('send_template_invalid_response', 'Meta send template invalid response');
  }

  // Extrair somente o primeiro message id válido da resposta Graph.
  // Resposta esperada: { messages: [{ id: "wamid.xxx" }], ... }
  const messageId = responseData?.messages?.[0]?.id;
  if (typeof messageId !== 'string' || messageId.length === 0) {
    throw makeError('send_template_invalid_response', 'Meta send template invalid response');
  }

  return { messageId };
}

// =============================================================================
// uploadMedia  (MVP4B.4A)
// =============================================================================

/**
 * Faz upload de bytes de mídia para o endpoint /media da Meta Cloud API.
 *
 * Endpoint: POST /{graphVersion}/{phoneNumberId}/media
 *
 * Responsabilidade única: transporte de bytes → mediaId.
 * NÃO valida tipo de mídia (IMAGE/VIDEO/DOCUMENT), tamanho de negócio
 * nem MIME whitelist — essas validações pertencem às camadas superiores.
 *
 * Multipart construído com FormData nativa do runtime + Blob.
 * O Content-Type multipart com boundary é gerado automaticamente pelo fetch/FormData.
 * NUNCA definir Content-Type manualmente (boundary incorreto causaria erro 400 no Graph).
 *
 * Exatamente UMA tentativa HTTP por chamada — sem retry automático.
 * Timeout: GRAPH_MEDIA_UPLOAD_TIMEOUT_MS (60 s) por omissão. timeoutMs, se
 * presente, substitui somente esta chamada (inteiro 1–60000 ms). Inválido
 * → upload_media_invalid_input, sem fetch. O default global permanece 60 s.
 *
 * SEGURANÇA:
 *   - token nunca logado, nunca presente em mensagem de erro
 *   - bytes nunca logados, nunca presentes em mensagem de erro
 *   - filename usado somente como hint multipart — não determina MIME, não constrói path
 *   - URL construída internamente — sem SSRF por valor externo
 *
 * @param {string}                              token         Business token da instância (nunca logar)
 * @param {string}                              phoneNumberId Phone Number ID da instância (numeric string)
 * @param {Buffer|Uint8Array|ArrayBuffer|Blob}  bytes         Conteúdo binário do arquivo
 * @param {string}                              mimeType      MIME type detectado server-side (ex: 'image/jpeg')
 * @param {string}                              [filename]    Hint de nome de arquivo para multipart (opcional)
 * @param {number}                              [timeoutMs]   Timeout desta chamada em ms. Omitido → 60 s.
 * @returns {Promise<{ mediaId: string }>}
 * @throws {Error} err.code in:
 *   upload_media_invalid_input    — validação falhou antes do fetch (sem rede)
 *   upload_media_failed           — HTTP não-2xx do Graph
 *   upload_media_timeout          — AbortError / timeout de 60 s expirado
 *   upload_media_network_error    — falha de rede não-timeout
 *   upload_media_invalid_response — HTTP 2xx mas id ausente, vazio ou não-string
 */
export async function uploadMedia(token, phoneNumberId, bytes, mimeType, filename, timeoutMs) {
  // ── Validação de entrada (fail-closed antes de qualquer fetch) ────────────

  if (typeof token !== 'string' || token.length === 0) {
    throw makeError('upload_media_invalid_input', 'Meta upload media: invalid input');
  }

  if (typeof phoneNumberId !== 'string' || !META_ID_RE.test(phoneNumberId)) {
    throw makeError('upload_media_invalid_input', 'Meta upload media: invalid input');
  }

  // bytes: qualquer tipo compatível com Blob constructor (Buffer, Uint8Array,
  // ArrayBuffer, Blob) — rejeitar somente null/undefined antes de tentar construir.
  if (bytes == null) {
    throw makeError('upload_media_invalid_input', 'Meta upload media: invalid input');
  }

  if (typeof mimeType !== 'string' || mimeType.trim().length === 0) {
    throw makeError('upload_media_invalid_input', 'Meta upload media: invalid input');
  }

  const resolvedTimeout = resolveTimeoutMs(timeoutMs, GRAPH_MEDIA_UPLOAD_TIMEOUT_MS);
  if (resolvedTimeout == null) {
    throw makeError('upload_media_invalid_input', 'Meta upload media: invalid input');
  }

  // Envolver bytes em Blob com mimeType — aceita Buffer, ArrayBuffer, Uint8Array, Blob.
  // Blob vazio → bytes inválidos (arquivo vazio não é enviável ao Graph).
  const fileBlob = new Blob([bytes], { type: mimeType });
  if (fileBlob.size === 0) {
    throw makeError('upload_media_invalid_input', 'Meta upload media: invalid input');
  }

  const { graphVersion } = getMetaServerConfig();

  // URL construída internamente — nunca usa valor externo como base de URL
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${phoneNumberId}/media`);

  // Multipart via FormData nativa.
  // NUNCA definir Content-Type no headers — o fetch gera o boundary automaticamente.
  // Content-Type definido manualmente quebraria o boundary e causaria erro 400 no Graph.
  const form = new FormData();
  form.set('messaging_product', 'whatsapp');
  form.set('type', mimeType);                           // MIME explícito como campo separado
  form.append('file', fileBlob, filename ?? 'upload');  // binary com mimeType como Content-Type da part

  let res;
  try {
    res = await fetchWithTimeout(
      url,
      {
        method:  'POST',
        headers: { Authorization: `Bearer ${token}` }, // sem Content-Type manual
        body:    form,
      },
      resolvedTimeout,
    );
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('upload_media_timeout', 'Meta upload media request timed out');
    }
    throw makeError('upload_media_network_error', 'Meta upload media network error');
  }

  if (!res.ok) {
    throw makeError('upload_media_failed', 'Meta upload media failed');
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('upload_media_invalid_response', 'Meta upload media invalid response');
  }

  // Normalizar: somente mediaId.
  // Nunca retornar payload bruto — exporia dados desnecessários ao caller.
  const mediaId = payload?.id;
  if (typeof mediaId !== 'string' || mediaId.length === 0) {
    throw makeError('upload_media_invalid_response', 'Meta upload media invalid response');
  }

  return { mediaId };
}

// =============================================================================
// Media download — INBOUND-MEDIA-A
//
// Primitivas para download de mídia inbound da Meta Cloud API.
// Reutilizável por IMAGE / VIDEO / DOCUMENT — sem hardcode de tipo.
//
// Funções exportadas:
//   downloadMediaMetadata(token, mediaId)
//     → GET /{graphVersion}/{mediaId} — retorna URL temporária + metadata auxiliar
//
//   downloadMediaBytes(token, url, { maxBytes })
//     → GET <url> com redirect manual, contagem de bytes em stream, anti-SSRF
//
// SEGURANÇA:
//   - URL temporária retornada por downloadMediaMetadata NUNCA deve ser logada
//   - token nunca logado em nenhuma das funções
//   - Anti-SSRF: URL de CDN validada antes de qualquer fetch (+ após redirect)
//   - Redirect manual com contador explícito — sem seguir redirect automaticamente
//   - Bearer token enviado somente para hosts validados
//   - Content-Length é hint — bytes reais contados no stream (autoridade)
// =============================================================================

// Máximo de redirects seguidos manualmente por operação de download.
const MAX_MEDIA_REDIRECTS = 3;

// Teto defensivo para o parâmetro maxBytes de downloadMediaBytes.
// Deve ser >= maior valor em MEDIA_SIZE_LIMITS (DOCUMENT = 30 MB).
// Impede que o caller passe um limite arbitrariamente grande.
const MAX_MEDIA_BYTES_CEILING = 30 * 1024 * 1024; // 30 MB

// Provisional Meta CDN allowed hostname suffixes.
//
// DEBT DOMAIN-ALLOWLIST-C: confirmar contra URL real retornada por GET /{mediaId}
// durante INBOUND-DOC-C (inspeção de payload real do Graph antes da implementação
// do webhook DOCUMENT). Atualizar esta lista com evidência concreta.
//
// Regra de boundary check obrigatória (nunca apenas endsWith(suffix)):
//   hostname === s  OR  hostname.endsWith('.' + s)
// Previne bypass via 'evilfbcdn.net' — que terminaria com 'fbcdn.net'
// mas não seria um subdomínio legítimo.
//
// Domínios incluídos com base em infraestrutura Meta pública amplamente documentada:
//   fbcdn.net  — CDN primário Facebook/Meta
//   fbsbx.com  — CDN Meta business/sandbox
// Outros (cdninstagram.com, scontent-*) são excluídos até confirmação.
const MEDIA_DOWNLOAD_ALLOWED_SUFFIXES = Object.freeze(['fbcdn.net', 'fbsbx.com']);

// Detecta IPv4 literal (ex: 127.0.0.1, 10.0.0.1).
// Impede uso de IPs diretos como destino de fetch, que bypassariam validação
// de hostname. IPv6 literals ([::1]) são detectados por startsWith('[').
const IPV4_LITERAL_RE = /^(\d{1,3}\.){3}\d{1,3}$/;

// =============================================================================
// validateMediaDownloadUrl  (privado)
// =============================================================================

/**
 * Valida se uma URL é destino seguro para download de mídia Meta.
 *
 * Regras (fail-closed — qualquer violação → throw):
 *   1. Protocolo exatamente 'https:'
 *   2. Sem username ou password embutidos na URL
 *   3. Hostname não é 'localhost'
 *   4. Hostname não é IPv6 literal (ex: [::1])
 *   5. Hostname não é IPv4 literal (ex: 127.0.0.1)
 *   6. Hostname pertence a MEDIA_DOWNLOAD_ALLOWED_SUFFIXES com boundary check
 *
 * Nunca loga a URL — pode conter dados sensíveis.
 * Aplicada antes de CADA fetch (URL inicial + após cada redirect).
 *
 * @param {string} rawUrl
 * @throws {Error} code='media_download_url_invalid' — nunca inclui rawUrl na mensagem
 */
function validateMediaDownloadUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw makeError('media_download_url_invalid', 'Media download URL invalid');
  }

  if (parsed.protocol !== 'https:') {
    throw makeError('media_download_url_invalid', 'Media download URL invalid');
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw makeError('media_download_url_invalid', 'Media download URL invalid');
  }

  const hostname = parsed.hostname.toLowerCase();

  if (hostname === 'localhost') {
    throw makeError('media_download_url_invalid', 'Media download URL invalid');
  }

  if (hostname.startsWith('[')) { // IPv6 literal
    throw makeError('media_download_url_invalid', 'Media download URL invalid');
  }

  if (IPV4_LITERAL_RE.test(hostname)) {
    throw makeError('media_download_url_invalid', 'Media download URL invalid');
  }

  const allowed = MEDIA_DOWNLOAD_ALLOWED_SUFFIXES.some(
    s => hostname === s || hostname.endsWith('.' + s),
  );
  if (!allowed) {
    throw makeError('media_download_url_invalid', 'Media download URL invalid');
  }
}

// =============================================================================
// downloadMediaMetadata  (INBOUND-MEDIA-A)
// =============================================================================

/**
 * Obtém metadados de uma mídia inbound da Graph API.
 *
 * Endpoint: GET /{graphVersion}/{mediaId}
 * Timeout:  GRAPH_TIMEOUT_MS (10 s) — resposta JSON simples.
 *
 * Retorna URL temporária de download e campos auxiliares.
 * URL ausente ou inválida no payload → fail-closed.
 *
 * SEGURANÇA:
 *   - token nunca logado, nunca presente em mensagem de erro
 *   - URL retornada NUNCA deve ser logada pelo caller (pode conter dados sensíveis)
 *   - mediaId validado como numeric string (padrão META_ID_RE do módulo)
 *   - Campos extras do payload ignorados — shape mínimo e explícito
 *   - URL construída internamente a partir de graphVersion + mediaId
 *
 * @param {string} token   Business token da instância (nunca logar)
 * @param {string} mediaId Media ID recebido no webhook inbound (numeric string)
 * @returns {Promise<{
 *   url:       string,
 *   mime_type: string|null,
 *   sha256:    string|null,
 *   file_size: number|null,
 * }>}
 * @throws {Error} err.code in:
 *   media_metadata_invalid — input inválido, JSON inválido, url ausente/inválida
 *   media_metadata_failed  — HTTP não-2xx do Graph
 *   media_metadata_timeout — AbortError / timeout (10 s)
 *   media_metadata_network — falha de rede não-timeout
 */
export async function downloadMediaMetadata(token, mediaId) {
  if (typeof token !== 'string' || token.length === 0) {
    throw makeError('media_metadata_invalid', 'Meta media metadata: invalid input');
  }
  if (typeof mediaId !== 'string' || !META_ID_RE.test(mediaId)) {
    throw makeError('media_metadata_invalid', 'Meta media metadata: invalid mediaId');
  }

  const { graphVersion } = getMetaServerConfig();
  // URL construída internamente — nunca usa valor externo como base de URL
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${mediaId}`);

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method:  'GET',
      headers: { Authorization: `Bearer ${token}` },
    }); // timeout padrão: GRAPH_TIMEOUT_MS (10 s)
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('media_metadata_timeout', 'Meta media metadata request timed out');
    }
    throw makeError('media_metadata_network', 'Meta media metadata network error');
  }

  if (!res.ok) {
    throw makeError('media_metadata_failed', 'Meta media metadata request failed');
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('media_metadata_invalid', 'Meta media metadata: invalid response');
  }

  // url é campo obrigatório — ausente ou não-string → fail-closed
  const downloadUrl = payload?.url;
  if (typeof downloadUrl !== 'string' || downloadUrl.length === 0) {
    throw makeError('media_metadata_invalid', 'Meta media metadata: url missing or invalid');
  }

  return {
    url:       downloadUrl,
    mime_type: typeof payload?.mime_type === 'string' ? payload.mime_type  : null,
    sha256:    typeof payload?.sha256    === 'string' ? payload.sha256     : null,
    // file_size: somente números finitos válidos; qualquer outro tipo → null
    file_size: (typeof payload?.file_size === 'number' && Number.isFinite(payload.file_size))
                 ? payload.file_size : null,
  };
}

// =============================================================================
// downloadMediaBytes  (INBOUND-MEDIA-A)
// =============================================================================

/**
 * Baixa os bytes de mídia de uma URL temporária Meta.
 *
 * Estratégias de segurança:
 *   - Anti-SSRF: validateMediaDownloadUrl aplicada ANTES de cada fetch
 *     (URL inicial + após cada redirect) — nunca segue redirect cegamente
 *   - Redirect manual com contador explícito (MAX_MEDIA_REDIRECTS = 3)
 *   - Bearer token enviado somente para hosts validados
 *   - Content-Length header é hint (não autoridade) — abort rápido se > maxBytes
 *   - Bytes reais contados em stream — abort imediato se ultrapassar maxBytes
 *   - maxBytes limitado por MAX_MEDIA_BYTES_CEILING (30 MB) — teto defensivo
 *
 * NOTA: O timeout (GRAPH_MEDIA_UPLOAD_TIMEOUT_MS = 60 s) cobre a fase de
 * conexão + headers do fetch. A leitura do stream body não possui timeout
 * adicional — comportamento aceitável para MVP, revisável se necessário.
 *
 * @param {string} token             Business token da instância (nunca logar)
 * @param {string} url               URL temporária retornada por downloadMediaMetadata
 *                                   NUNCA logar este parâmetro
 * @param {object} options
 * @param {number} options.maxBytes  Limite de bytes aceitos — inteiro positivo,
 *                                   máximo MAX_MEDIA_BYTES_CEILING (30 MB)
 * @returns {Promise<Blob>}          Blob compatível com fileTypeFromBlob
 * @throws {Error} err.code in:
 *   media_download_url_invalid  — URL inválida ou host não autorizado (anti-SSRF)
 *   media_download_failed       — input inválido, HTTP não-2xx, redirect inválido
 *   media_download_too_large    — Content-Length ou stream excede maxBytes
 *   media_download_timeout      — AbortError / timeout (60 s)
 */
export async function downloadMediaBytes(token, url, { maxBytes }) {
  // ── Validação de inputs ──────────────────────────────────────────────────
  if (typeof token !== 'string' || token.length === 0) {
    throw makeError('media_download_failed', 'Meta media download: invalid token');
  }
  if (
    typeof maxBytes !== 'number'      ||
    !Number.isInteger(maxBytes)       ||
    maxBytes <= 0                     ||
    maxBytes > MAX_MEDIA_BYTES_CEILING
  ) {
    throw makeError('media_download_failed', 'Meta media download: invalid maxBytes');
  }

  let currentUrl  = String(url); // Defensive: garantir string mesmo se URL object
  let redirectsFollowed = 0;

  // ── Loop de redirect manual ──────────────────────────────────────────────
  for (;;) {
    // Validar URL ANTES de qualquer fetch — cobre URL inicial + após redirects
    validateMediaDownloadUrl(currentUrl);

    let res;
    try {
      res = await fetchWithTimeout(
        currentUrl,
        {
          method:   'GET',
          headers:  { Authorization: `Bearer ${token}` },
          redirect: 'manual', // Nunca seguir redirect automaticamente
        },
        GRAPH_MEDIA_UPLOAD_TIMEOUT_MS, // 60 s — adequado para payloads de até 30 MB
      );
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw makeError('media_download_timeout', 'Meta media download request timed out');
      }
      throw makeError('media_download_failed', 'Meta media download network error');
    }

    // ── Redirect manual (3xx) ──────────────────────────────────────────────
    if (res.status >= 300 && res.status < 400) {
      if (redirectsFollowed >= MAX_MEDIA_REDIRECTS) {
        throw makeError('media_download_failed', 'Meta media download: too many redirects');
      }
      const location = res.headers.get('location');
      if (typeof location !== 'string' || location.length === 0) {
        throw makeError('media_download_failed', 'Meta media download: redirect without Location');
      }
      let nextUrl;
      try {
        // Resolver URL relativa (Meta sempre retorna absoluta, mas por segurança)
        nextUrl = new URL(location, currentUrl).href;
      } catch {
        throw makeError('media_download_failed', 'Meta media download: invalid redirect Location');
      }
      // nextUrl será validado pelo validateMediaDownloadUrl no início do próximo ciclo
      currentUrl = nextUrl;
      redirectsFollowed++;
      continue;
    }

    // ── Falha HTTP (não-2xx, não-3xx) ──────────────────────────────────────
    if (!res.ok) {
      throw makeError('media_download_failed', 'Meta media download failed');
    }

    // ── Pre-check Content-Length (hint — não autoridade) ───────────────────
    // Abort rápido se header indica arquivo maior que o limite.
    // Mesmo que passe este check, os bytes reais serão contados abaixo.
    const clHeader = res.headers.get('content-length');
    if (clHeader !== null) {
      const cl = parseInt(clHeader, 10);
      if (Number.isInteger(cl) && cl > 0 && cl > maxBytes) {
        throw makeError('media_download_too_large', 'Media file too large');
      }
    }

    // ── Leitura de stream com contagem de bytes (autoridade) ───────────────
    // Content-Length não é fonte de verdade — contamos os bytes reais.
    // Abort imediato ao ultrapassar maxBytes, sem baixar o arquivo inteiro.
    if (!res.body) {
      throw makeError('media_download_failed', 'Meta media download: response has no body');
    }

    const chunks        = [];
    let   bytesReceived = 0;
    const reader        = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytesReceived += value.byteLength;
        if (bytesReceived > maxBytes) {
          reader.cancel().catch(() => { /* ignore cleanup error */ });
          throw makeError('media_download_too_large', 'Media file too large (stream)');
        }
        chunks.push(value);
      }
    } catch (err) {
      try { reader.cancel(); } catch { /* ignore cleanup error */ }
      throw err;
    }

    return new Blob(chunks);
  }
}

// =============================================================================
// readPhoneNumberStatus
// =============================================================================

/**
 * Lê somente o status do número. Não registra, não altera PIN e não envia mensagem.
 *
 * @param {string} accessToken
 * @param {string} phoneNumberId
 * @returns {Promise<{ status: string }>}
 */
export async function readPhoneNumberStatus(accessToken, phoneNumberId) {
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw makeError('phone_status_invalid_input', 'Meta phone status: invalid input');
  }
  if (typeof phoneNumberId !== 'string' || !META_ID_RE.test(phoneNumberId)) {
    throw makeError('phone_status_invalid_input', 'Meta phone status: invalid input');
  }

  const { graphVersion } = getMetaServerConfig();
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${phoneNumberId}`);
  url.searchParams.set('fields', 'status');

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('phone_status_timeout', 'Meta phone status timed out');
    }
    throw makeError('phone_status_network_error', 'Meta phone status network error');
  }

  if (!res.ok) {
    const errObj = makeError('phone_status_failed', 'Meta phone status failed');
    errObj.graphStatus = res.status;
    try {
      const errPayload = await res.json();
      const code = errPayload?.error?.code;
      const subcode = errPayload?.error?.error_subcode;
      if (typeof code === 'number') errObj.metaErrorCode = code;
      if (typeof subcode === 'number') errObj.metaSubcode = subcode;
    } catch {
      // sem body JSON
    }
    throw errObj;
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('phone_status_invalid_response', 'Meta phone status invalid response');
  }

  const status = payload?.status;
  if (typeof status !== 'string' || status.length === 0 || status.length > 32) {
    throw makeError('phone_status_invalid_response', 'Meta phone status invalid response');
  }
  return { status };
}

// =============================================================================
// subscribeWabaApp
// =============================================================================

/**
 * Inscreve o app na WABA. A Meta trata a chamada repetida como sucesso.
 * Não envia override_callback_uri: o webhook continua o do app.
 *
 * @param {string} accessToken
 * @param {string} wabaId
 * @returns {Promise<{ ok: true }>}
 */
export async function subscribeWabaApp(accessToken, wabaId) {
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw makeError('subscribe_invalid_input', 'Meta subscribe: invalid input');
  }
  if (typeof wabaId !== 'string' || !META_ID_RE.test(wabaId)) {
    throw makeError('subscribe_invalid_input', 'Meta subscribe: invalid input');
  }

  const { graphVersion } = getMetaServerConfig();
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${wabaId}/subscribed_apps`);

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('subscribe_timeout', 'Meta subscribe timed out');
    }
    throw makeError('subscribe_network_error', 'Meta subscribe network error');
  }

  if (!res.ok) {
    const errObj = makeError('subscribe_failed', 'Meta subscribe failed');
    errObj.graphStatus = res.status;
    try {
      const errPayload = await res.json();
      const code = errPayload?.error?.code;
      const subcode = errPayload?.error?.error_subcode;
      if (typeof code === 'number') errObj.metaErrorCode = code;
      if (typeof subcode === 'number') errObj.metaSubcode = subcode;
    } catch {
      // sem body JSON
    }
    throw errObj;
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('subscribe_invalid_response', 'Meta subscribe invalid response');
  }
  if (payload?.success !== true) {
    throw makeError('subscribe_invalid_response', 'Meta subscribe invalid response');
  }
  return { ok: true };
}

/**
 * Lista os apps inscritos na WABA. Não altera webhook nem envia override.
 * @param {string} accessToken
 * @param {string} wabaId
 * @returns {Promise<string[]>}
 */
export async function listWabaSubscribedAppIds(accessToken, wabaId) {
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw makeError('subscribe_invalid_input', 'Meta subscribe: invalid input');
  }
  if (typeof wabaId !== 'string' || !META_ID_RE.test(wabaId)) {
    throw makeError('subscribe_invalid_input', 'Meta subscribe: invalid input');
  }

  const { graphVersion } = getMetaServerConfig();
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${wabaId}/subscribed_apps`);

  let res;
  try {
    res = await fetchWithTimeout(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw makeError('subscribe_timeout', 'Meta subscribe timed out');
    }
    throw makeError('subscribe_network_error', 'Meta subscribe network error');
  }

  if (!res.ok) {
    const errObj = makeError('subscribe_failed', 'Meta subscribe failed');
    errObj.graphStatus = res.status;
    throw errObj;
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw makeError('subscribe_invalid_response', 'Meta subscribe invalid response');
  }

  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const ids = [];
  for (const row of rows) {
    const nested = row?.whatsapp_business_api_data?.id;
    const direct = row?.id;
    const value = nested ?? direct;
    if (typeof value === 'string' || typeof value === 'number') ids.push(String(value));
  }
  return ids;
}
