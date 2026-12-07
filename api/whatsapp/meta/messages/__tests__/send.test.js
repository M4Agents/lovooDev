// =============================================================================
// send.test.js
//
// Testes unitários para api/whatsapp/meta/messages/send.js
// Todos os testes usam mocks — sem banco, rede, Graph, decrypt ou token real.
//
// MVP3D — contrato atualizado: `to` removido; `conversation_id` obrigatório.
// Destinatário derivado server-side de meta_conversations.wa_id.
// Dois INSERTs no sucesso: meta_whatsapp_messages (tracking) + meta_messages (chat).
//
// COBERTURA:
//   HTTP-01  não-POST → 405 + Allow: POST
//
//   AUTH-01  sem Authorization → 401
//   AUTH-02  JWT inválido → 401
//
//   RBAC-01  role não autorizada → 403
//
//   FEAT-01  feature flag off → 403
//
//   BODY-01  body ausente → guard falha (company_id undefined → 400 ou 401)
//   BODY-02  company_id UUID inválido → 400 (guard)
//   BODY-03  instance_id inválido/ausente → 400
//   BODY-04  message.type != "text" → 400
//   BODY-05  message.text.body vazio → 400
//   BODY-06  conversation_id inválido/ausente → 400  [MVP3D: substitui `to`]
//
//   TENANT-01  instance inexistente → 404 instance_not_found
//   TENANT-02  instance de outra company → 404 instance_not_found
//   TENANT-03  instance deleted → 404 instance_not_found
//
//   INST-01  status disconnected → 409 instance_not_connected
//   INST-02  status error → 409 instance_not_connected
//   INST-03  status token_revoked → 409 instance_not_connected
//
//   CONV-01  conversation inexistente → 404 conversation_not_found
//   CONV-02  conversation de outro tenant → 404 conversation_not_found
//   CONV-03  conversation de outra instance → 404 conversation_not_found
//   CONV-04  conversation lookup usa auth.companyId (não body)
//   CONV-05  conversation lookup usa instance.id do banco
//   CONV-06  to derivado de conversation.wa_id do banco (não do body)
//   CONV-07  to do body não substitui wa_id da conversa
//
//   CRED-01  credential ausente → 500 credential_unavailable
//   CRED-02  decrypt falha → 500 credential_unavailable
//
//   SEND-01  sendTextMessage recebe token decriptado (não ciphertext)
//   SEND-02  sendTextMessage recebe phone_number_id do BANCO
//   SEND-03  phone_number_id do body não substitui o do banco
//   SEND-04  sucesso → 200 { ok: true, message_id }
//
//   GRAPH-01  send_invalid_input → 400 invalid_message
//   GRAPH-02  send_timeout → 503 provider_unavailable
//   GRAPH-03  send_network_error → 503 provider_unavailable
//   GRAPH-04  send_failed → 502 provider_error
//   GRAPH-05  send_invalid_response → 502 provider_error
//   GRAPH-06  código inesperado → 500 internal_error
//
//   SEC-01  token nunca aparece na resposta
//   SEC-02  Graph raw error nunca aparece
//   SEC-03  message body nunca aparece em erro
//   SEC-04  to (wa_id) nunca aparece em erro
//   SEC-05  credential lookup NÃO ocorre antes de instance válida
//   SEC-06  decrypt NÃO ocorre antes de credential válida
//   SEC-07  send NÃO ocorre antes de todas as validações
//   SEC-08  sem lookup global fallback de instance
//
//   PERSIST-01  Graph success + ambos INSERTs success → 200
//   PERSIST-02  Graph success + meta_whatsapp_messages falha → 500
//   PERSIST-03  Graph success + meta_whatsapp_messages unique violation → 500
//   PERSIST-04  Graph falha → nenhum INSERT
//   PERSIST-05  Auth failure → nenhum Graph, nenhum INSERT
//   PERSIST-06  Instance inexistente/cross-tenant → nenhum Graph, nenhum INSERT
//   PERSIST-07  Instance disconnected → nenhum Graph, nenhum INSERT
//   PERSIST-08  Credential/decrypt failure → nenhum INSERT
//   PERSIST-09  Conversation inexistente → nenhum Graph, nenhum INSERT
//   PERSIST-10  Graph success + meta_messages falha → 500 send_persistence_failed
//   PERSIST-11  meta_messages INSERT contém campos corretos
//   PERSIST-12  meta_messages não é criado quando Graph falha
//   PERSIST-13  meta_messages não é criado quando meta_whatsapp_messages falha
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as customerServiceWindow from '../../../../lib/meta-whatsapp/customerServiceWindow.js';

// =============================================================================
// Mocks (antes dos imports do handler)
// =============================================================================

const visibilityProbe = {
  flag: false,
  flagError: null,
  conversationPasses: 0,
  lastConversationChain: null,
  flagChains: [],
  revalidateChain: null,
};

function makeVisibilityFlagChain() {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({
      data: visibilityProbe.flagError
        ? null
        : { chat_visibility_by_assigned_to: visibilityProbe.flag },
      error: visibilityProbe.flagError,
    }),
  };
}

let innerFrom = vi.fn();

function hideTrackedCall() {
  trackedFrom.mock.calls.pop();
  trackedFrom.mock.results.pop();
  trackedFrom.mock.invocationCallOrder.pop();
}

const trackedFrom = vi.fn((table) => {
  if (typeof innerFrom !== 'function') return undefined;
  if (table === 'meta_whatsapp_instances') {
    visibilityProbe.conversationPasses = 0;
    visibilityProbe.lastConversationChain = null;
  }
  if (table === 'companies') {
    const chain = makeVisibilityFlagChain();
    visibilityProbe.flagChains.push(chain);
    hideTrackedCall();
    return chain;
  }
  if (table === 'meta_conversations') {
    visibilityProbe.conversationPasses += 1;
    if (visibilityProbe.conversationPasses > 1) {
      hideTrackedCall();
      return visibilityProbe.revalidateChain || visibilityProbe.lastConversationChain;
    }
    const chain = innerFrom(table);
    visibilityProbe.lastConversationChain = chain;
    return chain;
  }
  return innerFrom(table);
});
trackedFrom.mockReturnValueOnce = (value) => {
  innerFrom.mockReturnValueOnce(value);
  return trackedFrom;
};
trackedFrom.mockReturnValue = (value) => {
  innerFrom.mockReturnValue(value);
  return trackedFrom;
};

const mockSvc = { rpc: vi.fn() };
Object.defineProperty(mockSvc, 'from', {
  configurable: true,
  enumerable: true,
  get() { return typeof innerFrom === 'function' ? trackedFrom : innerFrom; },
  set(fn) { innerFrom = fn; },
});

vi.mock('../../../../lib/automation/supabaseAdmin.js', () => ({
  getSupabaseAdmin: vi.fn(() => mockSvc),
}));

const mockValidateMetaCaller = vi.fn();
vi.mock('../../../../lib/meta-whatsapp/validateMetaCaller.js', () => ({
  META_SEND_ROLES:    ['super_admin', 'system_admin', 'partner', 'admin', 'manager', 'seller'],
  META_VIEW_ROLES:    ['super_admin', 'system_admin', 'partner', 'admin', 'manager', 'seller'],
  META_CONNECT_ROLES: ['super_admin', 'system_admin', 'partner', 'admin'],
  validateMetaCaller: (...args) => mockValidateMetaCaller(...args),
}));

const mockDecryptMetaToken = vi.fn();
vi.mock('../../../../lib/meta-whatsapp/tokenCrypto.js', () => ({
  decryptMetaToken: (...args) => mockDecryptMetaToken(...args),
}));

const mockSendTextMessage = vi.fn();
vi.mock('../../../../lib/meta-whatsapp/graphClient.js', () => ({
  sendTextMessage: (...args) => mockSendTextMessage(...args),
}));

const mockUpdateConversationPreview = vi.fn();
vi.mock('../../../../lib/meta-whatsapp/updateConversationPreview.js', () => ({
  updateConversationPreview: (...args) => mockUpdateConversationPreview(...args),
}));

import handler from '../send.js';
import * as outboundStatusTracking from '../../../../lib/meta-whatsapp/outboundStatusTracking.js';

// =============================================================================
// Fixtures — todos fictícios, nunca reais
// =============================================================================

const FAKE_COMPANY_ID       = 'aaaa0000-0000-0000-0000-000000000001';
const FAKE_USER_ID          = 'bbbb0000-0000-0000-0000-000000000002';
const FAKE_INSTANCE_ID      = 'cccc0000-0000-0000-0000-000000000003';
const FAKE_CONVERSATION_ID  = 'dddd0000-0000-0000-0000-000000000004';
const FAKE_PHONE_NUM_ID     = '106540352242922';   // phone_number_id NO BANCO (fictício)
const FAKE_WA_ID            = '5511987654321';      // wa_id da conversa (no banco) — dígitos
const FAKE_TEXT             = 'Olá, MVP3D Meta test';
const FAKE_ENC_TOKEN        = 'v1:FAKE_ENCRYPTED_NOT_REAL_CIPHERTEXT_FOR_TESTS';
const FAKE_PLAIN_TOKEN      = 'EAAAN_fake_plain_token_not_real_for_tests_only';
const FAKE_WAMID            = 'wamid.HBgLNTU1MTk4NzY1NDMyMQIVAgARGBI4NzY1NDMyMQ==';

// Instância conectada (dados do banco — nunca do body)
const FAKE_INSTANCE = {
  id:              FAKE_INSTANCE_ID,
  company_id:      FAKE_COMPANY_ID,
  phone_number_id: FAKE_PHONE_NUM_ID,
  status:          'connected',
};

// Conversa ativa (dados do banco — wa_id nunca vem do body em MVP3D)
const FAKE_CONVERSATION = {
  id:          FAKE_CONVERSATION_ID,
  wa_id:       FAKE_WA_ID,
  company_id:  FAKE_COMPANY_ID,
  instance_id: FAKE_INSTANCE_ID,
};

// Credencial (acesso exclusivo service_role, pós-auth)
const FAKE_CRED = { access_token_enc: FAKE_ENC_TOKEN };

// Body HTTP padrão (happy path — MVP3D: conversation_id substitui `to`)
const HAPPY_BODY = {
  company_id:      FAKE_COMPANY_ID,
  instance_id:     FAKE_INSTANCE_ID,
  conversation_id: FAKE_CONVERSATION_ID,
  message:         { type: 'text', text: { body: FAKE_TEXT } },
};

// =============================================================================
// Factories
// =============================================================================

/** Chain para meta_whatsapp_instances: select().eq().eq().is().maybeSingle() */
function makeInstChain(data, error = null) {
  return {
    select:      vi.fn().mockReturnThis(),
    eq:          vi.fn().mockReturnThis(),
    is:          vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }),
  };
}

/** Chain para meta_conversations: select().eq().eq().eq().maybeSingle() */
function makeConvChain(data, error = null) {
  return {
    select:      vi.fn().mockReturnThis(),
    eq:          vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }),
  };
}

/** Chain para meta_whatsapp_credentials: select().eq().maybeSingle() */
function makeCredChain(data, error = null) {
  return {
    select:      vi.fn().mockReturnThis(),
    eq:          vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }),
  };
}

const OPEN_INBOUND_ISO = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const EFFECTIVE_WINDOW_MS =
  customerServiceWindow.CUSTOMER_SERVICE_WINDOW_MS
  - customerServiceWindow.CUSTOMER_SERVICE_WINDOW_SAFETY_MS;

/**
 * Chain para o SELECT do último inbound (motor B2.1 real):
 * select().eq().eq().eq().eq().not().order().limit().maybeSingle()
 */
function makeWindowChain({ data = { provider_timestamp: OPEN_INBOUND_ISO }, error = null, rejectWith = null } = {}) {
  const chain = {
    select: vi.fn().mockReturnThis(),
    eq:     vi.fn().mockReturnThis(),
    not:    vi.fn().mockReturnThis(),
    order:  vi.fn().mockReturnThis(),
    limit:  vi.fn().mockReturnThis(),
  };
  chain.maybeSingle = rejectWith
    ? vi.fn().mockRejectedValue(rejectWith)
    : vi.fn().mockResolvedValue({ data, error });
  return chain;
}

function openWindowChain() {
  return makeWindowChain();
}

/** Chain para meta_whatsapp_messages ou meta_messages: insert() */
function makeInsertChain(error = null) {
  return {
    insert: vi.fn().mockResolvedValue({ data: null, error }),
  };
}

/** Request POST mínimo */
function makeReq({ body = HAPPY_BODY, method = 'POST', headers = {} } = {}) {
  return {
    method,
    headers: { authorization: 'Bearer fake-jwt-fixture', ...headers },
    body,
  };
}

/** Response mock com rastreamento de setHeader */
function makeRes() {
  return {
    _status:  null,
    _body:    null,
    _headers: {},
    status(code) { this._status = code; return this; },
    json(body)   { this._body   = body; return this; },
    setHeader(k, v) { this._headers[k] = v; return this; },
  };
}

// =============================================================================
// Helpers de setup
// =============================================================================

function setupGuardOk(companyId = FAKE_COMPANY_ID, role = 'admin') {
  mockValidateMetaCaller.mockResolvedValue({
    ok: true, userId: FAKE_USER_ID, companyId, role, accessPath: 'direct',
  });
}

function setupGuardFail(status, error) {
  mockValidateMetaCaller.mockResolvedValue({ ok: false, status, error });
}

/**
 * Configura happy path completo (MVP3D + B2.2):
 * guard + instance + conversation + inbound window + credential + decrypt + send + insert×2
 *
 * Ordem de svc.from:
 *   1. meta_whatsapp_instances  (step 6)
 *   2. meta_conversations       (step 8)
 *   3. meta_messages SELECT     (step 8.5 — último inbound)
 *   4. meta_whatsapp_credentials (step 9)
 *   5. meta_whatsapp_messages INSERT (step 12)
 *   6. meta_messages INSERT     (step 13)
 */
function setupHappyPath() {
  setupGuardOk();
  mockSvc.from = vi.fn()
    .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))    // meta_whatsapp_instances
    .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION)) // meta_conversations
    .mockReturnValueOnce(openWindowChain())               // meta_messages inbound
    .mockReturnValueOnce(makeCredChain(FAKE_CRED))        // meta_whatsapp_credentials
    .mockReturnValueOnce(makeInsertChain())               // meta_whatsapp_messages INSERT
    .mockReturnValueOnce(makeInsertChain());              // meta_messages INSERT
  mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
  mockSendTextMessage.mockResolvedValue({ messageId: FAKE_WAMID });
}

// =============================================================================
// Setup
// =============================================================================

beforeEach(() => {
  vi.clearAllMocks();
  visibilityProbe.flag = false;
  visibilityProbe.flagError = null;
  visibilityProbe.conversationPasses = 0;
  visibilityProbe.lastConversationChain = null;
  visibilityProbe.flagChains = [];
  visibilityProbe.revalidateChain = null;
  mockSvc.rpc = vi.fn(); // rpc nunca deve ser chamado
  mockUpdateConversationPreview.mockResolvedValue({ outcome: 'applied' });
});

// =============================================================================
// Testes
// =============================================================================

describe('POST /api/whatsapp/meta/messages/send', () => {

  // ──────────────────────────────────────────────────────────────────────────
  // HTTP-01: método inválido
  // ──────────────────────────────────────────────────────────────────────────
  describe('HTTP-01: não-POST → 405', () => {
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      it(`${method} → 405`, async () => {
        const res = makeRes();
        await handler(makeReq({ method }), res);
        expect(res._status).toBe(405);
      });
    }

    it('GET → header Allow: POST', async () => {
      const res = makeRes();
      await handler(makeReq({ method: 'GET' }), res);
      expect(res._headers['Allow']).toBe('POST');
    });

    it('método inválido não chama guard', async () => {
      const res = makeRes();
      await handler(makeReq({ method: 'DELETE' }), res);
      expect(mockValidateMetaCaller).not.toHaveBeenCalled();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // AUTH: 401
  // ──────────────────────────────────────────────────────────────────────────
  describe('AUTH-01: sem Authorization → 401', () => {
    it('retorna 401 propagado pelo guard', async () => {
      setupGuardFail(401, 'Autenticação necessária');
      const res = makeRes();
      await handler(makeReq({ headers: { authorization: '' } }), res);
      expect(res._status).toBe(401);
    });
  });

  describe('AUTH-02: JWT inválido → 401', () => {
    it('retorna 401 propagado pelo guard', async () => {
      setupGuardFail(401, 'Sessão inválida ou expirada');
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(401);
    });

    it('lookup de instance não ocorre após 401', async () => {
      setupGuardFail(401, 'Sessão inválida ou expirada');
      mockSvc.from = vi.fn();
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSvc.from).not.toHaveBeenCalled();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // RBAC-01: role não autorizada → 403
  // ──────────────────────────────────────────────────────────────────────────
  describe('RBAC-01: role não autorizada → 403', () => {
    it('retorna 403 propagado pelo guard', async () => {
      setupGuardFail(403, 'Permissão insuficiente para esta operação');
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(403);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // FEAT-01: feature flag off → 403
  // ──────────────────────────────────────────────────────────────────────────
  describe('FEAT-01: feature flag off → 403', () => {
    it('retorna 403 propagado pelo guard', async () => {
      setupGuardFail(403, 'Meta WhatsApp não habilitado para esta empresa');
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(403);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // BODY: validação de contrato
  // ──────────────────────────────────────────────────────────────────────────
  describe('BODY-01: body ausente → guard trata company_id undefined', () => {
    it('guard retorna 400 (UUID inválido) ou 401 (sem auth) conforme cenário', async () => {
      // Sem body: company_id = undefined → UUID format falha → 400
      setupGuardFail(400, 'company_id inválido');
      const res = makeRes();
      await handler(makeReq({ body: undefined }), res);
      expect(res._status).toBe(400);
    });

    it('lookup de instance não ocorre quando body ausente', async () => {
      setupGuardFail(400, 'company_id inválido');
      mockSvc.from = vi.fn();
      const res = makeRes();
      await handler(makeReq({ body: undefined }), res);
      expect(mockSvc.from).not.toHaveBeenCalled();
    });
  });

  describe('BODY-02: company_id UUID inválido → guard retorna 400', () => {
    it('retorna 400 propagado pelo guard', async () => {
      setupGuardFail(400, 'company_id inválido');
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, company_id: 'not-a-uuid' } }), res);
      expect(res._status).toBe(400);
    });
  });

  describe('BODY-03: instance_id inválido/ausente → 400', () => {
    it('instance_id ausente → 400', async () => {
      setupGuardOk();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, instance_id: undefined } }), res);
      expect(res._status).toBe(400);
    });

    it('instance_id string não-UUID → 400', async () => {
      setupGuardOk();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, instance_id: 'not-a-uuid' } }), res);
      expect(res._status).toBe(400);
    });

    it('instance_id inválido não realiza lookup de instance', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, instance_id: 'bad' } }), res);
      expect(mockSvc.from).not.toHaveBeenCalled();
    });
  });

  describe('BODY-04: message.type != "text" → 400', () => {
    it('type ausente → 400', async () => {
      setupGuardOk();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, message: { text: { body: FAKE_TEXT } } } }), res);
      expect(res._status).toBe(400);
    });

    it('type "image" → 400', async () => {
      setupGuardOk();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, message: { type: 'image', text: { body: FAKE_TEXT } } } }), res);
      expect(res._status).toBe(400);
    });
  });

  describe('BODY-05: message.text.body vazio/ausente → 400', () => {
    it('body vazio string → 400', async () => {
      setupGuardOk();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, message: { type: 'text', text: { body: '' } } } }), res);
      expect(res._status).toBe(400);
    });

    it('body somente espaços → 400', async () => {
      setupGuardOk();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, message: { type: 'text', text: { body: '   ' } } } }), res);
      expect(res._status).toBe(400);
    });

    it('message.text ausente → 400', async () => {
      setupGuardOk();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, message: { type: 'text' } } }), res);
      expect(res._status).toBe(400);
    });
  });

  describe('BODY-06: conversation_id inválido/ausente → 400 [MVP3D]', () => {
    it('conversation_id ausente → 400', async () => {
      setupGuardOk();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, conversation_id: undefined } }), res);
      expect(res._status).toBe(400);
    });

    it('conversation_id string não-UUID → 400', async () => {
      setupGuardOk();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, conversation_id: 'not-a-uuid' } }), res);
      expect(res._status).toBe(400);
    });

    it('conversation_id vazio → 400', async () => {
      setupGuardOk();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, conversation_id: '' } }), res);
      expect(res._status).toBe(400);
    });

    it('conversation_id inválido não realiza lookup de instance', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, conversation_id: 'bad-id' } }), res);
      expect(mockSvc.from).not.toHaveBeenCalled();
    });

    it('to no body é ignorado — não causa 400 (não faz parte do contrato MVP3D)', async () => {
      // `to` no body não é validado e não deve causar erro; conversation_id é o que importa
      setupHappyPath();
      const res = makeRes();
      // Enviar `to` com letras — deve ser ignorado silenciosamente
      await handler(makeReq({ body: { ...HAPPY_BODY, to: 'letra-invalida' } }), res);
      expect(res._status).toBe(200);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // TENANT: instance não encontrada
  // ──────────────────────────────────────────────────────────────────────────
  describe('TENANT-01: instance inexistente → 404', () => {
    it('retorna 404 instance_not_found', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn().mockReturnValue(makeInstChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(404);
      expect(res._body).toEqual({ error: 'instance_not_found' });
    });
  });

  describe('TENANT-02: instance de outra company → 404 genérico', () => {
    it('retorna 404 instance_not_found (indistinguível de não existir)', async () => {
      // Guard autoriza company A; query inclui company_id=A → não encontra instância da company B
      setupGuardOk();
      mockSvc.from = vi.fn().mockReturnValue(makeInstChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(404);
      expect(res._body).toEqual({ error: 'instance_not_found' });
    });

    it('SEC-08: query sempre inclui auth.companyId — sem fallback global', async () => {
      setupGuardOk(FAKE_COMPANY_ID);
      const instChain = makeInstChain(null);
      mockSvc.from = vi.fn().mockReturnValue(instChain);
      const res = makeRes();
      await handler(makeReq(), res);
      // Verificar que eq foi chamado com FAKE_COMPANY_ID (auth.companyId)
      const eqCalls = instChain.eq.mock.calls;
      const companyEqCall = eqCalls.find(([col, val]) => col === 'company_id' && val === FAKE_COMPANY_ID);
      expect(companyEqCall).toBeDefined();
    });
  });

  describe('TENANT-03: instance deleted → 404', () => {
    it('retorna 404 instance_not_found (deleted_at filtrado pelo banco)', async () => {
      setupGuardOk();
      // O banco retorna null porque deleted_at IS NULL filtrou a linha
      mockSvc.from = vi.fn().mockReturnValue(makeInstChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(404);
      expect(res._body).toEqual({ error: 'instance_not_found' });
    });

    it('query inclui filtro deleted_at IS NULL', async () => {
      setupGuardOk();
      const instChain = makeInstChain(null);
      mockSvc.from = vi.fn().mockReturnValue(instChain);
      const res = makeRes();
      await handler(makeReq(), res);
      // .is() deve ter sido chamado com ('deleted_at', null)
      expect(instChain.is).toHaveBeenCalledWith('deleted_at', null);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // INST: status não-connected
  // ──────────────────────────────────────────────────────────────────────────
  describe('INST-01: status disconnected → 409', () => {
    it('retorna 409 instance_not_connected', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn().mockReturnValue(makeInstChain({ ...FAKE_INSTANCE, status: 'disconnected' }));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(409);
      expect(res._body).toEqual({ error: 'instance_not_connected' });
    });
  });

  describe('INST-02: status error → 409', () => {
    it('retorna 409 instance_not_connected', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn().mockReturnValue(makeInstChain({ ...FAKE_INSTANCE, status: 'error' }));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(409);
      expect(res._body).toEqual({ error: 'instance_not_connected' });
    });
  });

  describe('INST-03: status token_revoked → 409', () => {
    it('retorna 409 instance_not_connected', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn().mockReturnValue(makeInstChain({ ...FAKE_INSTANCE, status: 'token_revoked' }));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(409);
      expect(res._body).toEqual({ error: 'instance_not_connected', reconnect: 'embedded_signup' });
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // CONV: conversation lookup (MVP3D)
  // ──────────────────────────────────────────────────────────────────────────
  describe('CONV-01: conversation inexistente → 404 conversation_not_found', () => {
    it('retorna 404 conversation_not_found', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(404);
      expect(res._body).toEqual({ error: 'conversation_not_found' });
    });
  });

  describe('CONV-02: conversation de outro tenant → 404 genérico', () => {
    it('retorna 404 conversation_not_found (indistinguível de não existir)', async () => {
      setupGuardOk();
      // Guard autoriza company A; query inclui company_id=A → não encontra conversa de company B
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(404);
      expect(res._body).toEqual({ error: 'conversation_not_found' });
    });
  });

  describe('CONV-03: conversation de outra instance → 404 genérico', () => {
    it('retorna 404 conversation_not_found (cross-instance bloqueado)', async () => {
      setupGuardOk();
      // instance.id = FAKE_INSTANCE_ID; conversa de outra instance → não encontrada
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(null));  // cross-instance filtrado
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(404);
      expect(res._body).toEqual({ error: 'conversation_not_found' });
    });
  });

  describe('CONV-04: conversation lookup usa auth.companyId (não body)', () => {
    it('query de conversa inclui company_id=auth.companyId', async () => {
      setupGuardOk(FAKE_COMPANY_ID);
      const convChain = makeConvChain(null);
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(convChain);
      const res = makeRes();
      await handler(makeReq(), res);
      const eqCalls = convChain.eq.mock.calls;
      const companyEqCall = eqCalls.find(([col, val]) => col === 'company_id' && val === FAKE_COMPANY_ID);
      expect(companyEqCall).toBeDefined();
    });
  });

  describe('CONV-05: conversation lookup usa instance.id do banco', () => {
    it('query de conversa inclui instance_id=instance.id (do banco, não do body)', async () => {
      setupGuardOk();
      const convChain = makeConvChain(null);
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(convChain);
      const res = makeRes();
      await handler(makeReq(), res);
      const eqCalls = convChain.eq.mock.calls;
      const instanceEqCall = eqCalls.find(([col, val]) => col === 'instance_id' && val === FAKE_INSTANCE_ID);
      expect(instanceEqCall).toBeDefined();
    });
  });

  describe('CONV-06: to derivado de conversation.wa_id do banco (não do body)', () => {
    it('sendTextMessage recebe wa_id da conversa como terceiro argumento', async () => {
      setupHappyPath();
      const res = makeRes();
      await handler(makeReq(), res);
      // Terceiro argumento do sendTextMessage deve ser o wa_id da conversa
      const [,, thirdArg] = mockSendTextMessage.mock.calls[0];
      expect(thirdArg).toBe(FAKE_WA_ID);
    });

    it('wa_id com "+" inicial é normalizado (strip) antes do sendTextMessage', async () => {
      setupGuardOk();
      const convWithPlus = { ...FAKE_CONVERSATION, wa_id: '+5511987654321' };
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(convWithPlus))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED))
        .mockReturnValueOnce(makeInsertChain())
        .mockReturnValueOnce(makeInsertChain());
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      mockSendTextMessage.mockResolvedValue({ messageId: FAKE_WAMID });
      const res = makeRes();
      await handler(makeReq(), res);
      const [,, thirdArg] = mockSendTextMessage.mock.calls[0];
      expect(thirdArg).toBe('5511987654321');  // sem '+'
    });
  });

  describe('CONV-07: to do body não substitui wa_id da conversa', () => {
    it('body com `to` invasor — sendTextMessage usa wa_id do banco', async () => {
      setupHappyPath();
      const res = makeRes();
      // Enviar `to` no body com número diferente
      await handler(makeReq({ body: { ...HAPPY_BODY, to: '9999999999999' } }), res);
      const [,, thirdArg] = mockSendTextMessage.mock.calls[0];
      expect(thirdArg).toBe(FAKE_WA_ID);       // do banco
      expect(thirdArg).not.toBe('9999999999999'); // NÃO do body
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // CRED: credential ausente ou decrypt falha
  // ──────────────────────────────────────────────────────────────────────────
  describe('CRED-01: credential ausente → 500 credential_unavailable', () => {
    it('retorna 500 credential_unavailable quando credential é null', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(500);
      expect(res._body).toEqual({ error: 'credential_unavailable' });
    });

    it('retorna 500 credential_unavailable quando access_token_enc ausente', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain({ access_token_enc: null }));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(500);
      expect(res._body).toEqual({ error: 'credential_unavailable' });
    });

    it('retorna 500 credential_unavailable quando query de credential falha', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(null, new Error('db error')));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(500);
      expect(res._body).toEqual({ error: 'credential_unavailable' });
    });
  });

  describe('CRED-02: decrypt falha → 500 credential_unavailable', () => {
    it('retorna 500 credential_unavailable quando decryptMetaToken lança', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED));
      mockDecryptMetaToken.mockImplementation(() => { throw new Error('decrypt failed'); });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(500);
      expect(res._body).toEqual({ error: 'credential_unavailable' });
    });

    it('sendTextMessage não é chamado quando decrypt falha', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED));
      mockDecryptMetaToken.mockImplementation(() => { throw new Error('decrypt failed'); });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSendTextMessage).not.toHaveBeenCalled();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // SEND: primitive recebe args corretos
  // ──────────────────────────────────────────────────────────────────────────
  describe('SEND-01: sendTextMessage recebe token decriptado', () => {
    it('primeiro arg de sendTextMessage é o plainToken (não o ciphertext)', async () => {
      setupHappyPath();
      const res = makeRes();
      await handler(makeReq(), res);
      const [firstArg] = mockSendTextMessage.mock.calls[0];
      expect(firstArg).toBe(FAKE_PLAIN_TOKEN);
      expect(firstArg).not.toBe(FAKE_ENC_TOKEN);
    });
  });

  describe('SEND-02: sendTextMessage recebe phone_number_id do BANCO', () => {
    it('segundo arg de sendTextMessage é instance.phone_number_id (do banco)', async () => {
      setupHappyPath();
      const res = makeRes();
      await handler(makeReq(), res);
      const [, secondArg] = mockSendTextMessage.mock.calls[0];
      expect(secondArg).toBe(FAKE_PHONE_NUM_ID);
    });
  });

  describe('SEND-03: phone_number_id do body NÃO substitui o do banco', () => {
    it('body com phone_number_id: "999999" — sendTextMessage usa o do banco', async () => {
      setupHappyPath();
      const res = makeRes();
      // Enviar phone_number_id invasor no body
      await handler(makeReq({ body: { ...HAPPY_BODY, phone_number_id: '999999' } }), res);
      const [, secondArg] = mockSendTextMessage.mock.calls[0];
      expect(secondArg).toBe(FAKE_PHONE_NUM_ID);    // do banco
      expect(secondArg).not.toBe('999999');          // NÃO do body
    });
  });

  describe('SEND-04: sucesso → 200 { ok: true, message_id }', () => {
    it('retorna 200 com message_id correto', async () => {
      setupHappyPath();
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(200);
      expect(res._body).toEqual({ ok: true, message_id: FAKE_WAMID });
    });

    it('resposta contém somente ok e message_id', async () => {
      setupHappyPath();
      const res = makeRes();
      await handler(makeReq(), res);
      expect(Object.keys(res._body).sort()).toEqual(['message_id', 'ok'].sort());
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // GRAPH: mapeamento de erros do primitive
  // ──────────────────────────────────────────────────────────────────────────
  function makeGraphError(code, extra = {}) {
    const err = new Error('graph error');
    err.code = code;
    Object.assign(err, extra);
    return err;
  }

  /** Helper: configura instance + conversation + inbound window + credential + decrypt para testes de Graph */
  function setupPreGraph(graphMock) {
    setupGuardOk();
    mockSvc.from = vi.fn()
      .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
      .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
      .mockReturnValueOnce(openWindowChain())
      .mockReturnValueOnce(makeCredChain(FAKE_CRED));
    mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
    graphMock();
  }

  describe('GRAPH-01: send_invalid_input → 400 invalid_message', () => {
    it('retorna 400 invalid_message', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(makeGraphError('send_invalid_input')));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(400);
      expect(res._body).toEqual({ error: 'invalid_message' });
    });
  });

  describe('GRAPH-02: send_timeout → 503 provider_unavailable', () => {
    it('retorna 503 provider_unavailable', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(makeGraphError('send_timeout')));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(503);
      expect(res._body).toEqual({ error: 'provider_unavailable' });
    });
  });

  describe('GRAPH-03: send_network_error → 503 provider_unavailable', () => {
    it('retorna 503 provider_unavailable', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(makeGraphError('send_network_error')));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(503);
      expect(res._body).toEqual({ error: 'provider_unavailable' });
    });
  });

  describe('GRAPH-04: send_failed → 502 provider_error', () => {
    it('retorna 502 provider_error', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(makeGraphError('send_failed')));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(502);
      expect(res._body).toEqual({ error: 'provider_error' });
    });
  });

  describe('GRAPH-05: send_invalid_response → 502 provider_error', () => {
    it('retorna 502 provider_error', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(makeGraphError('send_invalid_response')));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(502);
      expect(res._body).toEqual({ error: 'provider_error' });
    });
  });

  describe('GRAPH-06: código inesperado → 500 internal_error', () => {
    it('retorna 500 internal_error para erro sem código conhecido', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(new Error('unexpected error without known code')));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(500);
      expect(res._body).toEqual({ error: 'internal_error' });
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // B2.3: Meta 131047 após gate B2.2 aberto
  // ──────────────────────────────────────────────────────────────────────────
  function expectNoPersistOrPreview() {
    expect(mockUpdateConversationPreview).not.toHaveBeenCalled();
    const tables = mockSvc.from.mock.calls.map(([t]) => t);
    expect(tables).not.toContain('meta_whatsapp_messages');
    expect(tables.filter((t) => t === 'meta_messages')).toEqual(['meta_messages']);
  }

  describe('B2.3: Graph 131047 após gate aberto', () => {
    it('B2.3-01: gate aberto + Graph 131047 → 409 closed, Graph 1x, sem persistência/preview/retry', async () => {
      const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        setupPreGraph(() => mockSendTextMessage.mockRejectedValue(
          makeGraphError('send_failed', { metaErrorCode: 131047 }),
        ));
        const res = makeRes();
        await handler(makeReq(), res);
        expect(res._status).toBe(409);
        expect(res._body).toEqual({ error: 'customer_service_window_closed' });
        expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
        expectNoPersistOrPreview();
      } finally {
        logSpy.mockRestore();
      }
    });

    it('B2.3-02: gate aberto + Graph 190 → 409 e revoga só o ciphertext usado', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(
        makeGraphError('send_failed', { metaErrorCode: 190 }),
      ));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(409);
      expect(res._body).toEqual({ error: 'credential_reauth_required', reconnect: 'embedded_signup' });
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
      expect(mockSvc.rpc).toHaveBeenCalledWith('rpc_revoke_meta_credential_if_current', expect.objectContaining({
        p_access_token_enc: FAKE_ENC_TOKEN,
      }));
      expectNoPersistOrPreview();
    });

    it('B2.3-03: gate aberto + Graph 131026 → 502 provider_error', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(
        makeGraphError('send_failed', { metaErrorCode: 131026 }),
      ));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(502);
      expect(res._body).toEqual({ error: 'provider_error' });
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    });

    it('B2.3-04: gate aberto + send_failed sem metaErrorCode → 502 provider_error', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(makeGraphError('send_failed')));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(502);
      expect(res._body).toEqual({ error: 'provider_error' });
    });

    it('B2.3-04b: send_failed + metaErrorCode string "131047" → 502 provider_error', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(
        makeGraphError('send_failed', { metaErrorCode: '131047' }),
      ));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(502);
      expect(res._body).toEqual({ error: 'provider_error' });
    });

    it('B2.3-05: gate aberto + send_invalid_response → 502 provider_error', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(
        makeGraphError('send_invalid_response'),
      ));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(502);
      expect(res._body).toEqual({ error: 'provider_error' });
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    });

    it('B2.3-05b: metaErrorCode 131047 sem send_failed → não mapeia para 409', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(
        makeGraphError('send_invalid_response', { metaErrorCode: 131047 }),
      ));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(502);
      expect(res._body).toEqual({ error: 'provider_error' });
    });

    it('B2.3-06: gate fechado → 409 closed, Graph não chamado', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(makeWindowChain({
          data: { provider_timestamp: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() },
        }));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(409);
      expect(res._body).toEqual({ error: 'customer_service_window_closed' });
      expect(mockSendTextMessage).not.toHaveBeenCalled();
      expect(mockUpdateConversationPreview).not.toHaveBeenCalled();
    });

    it('B2.3-07: gate desconhecido → 409 unproven, Graph não chamado', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(makeWindowChain({ data: null }));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(409);
      expect(res._body).toEqual({ error: 'customer_service_window_unproven' });
      expect(mockSendTextMessage).not.toHaveBeenCalled();
      expect(mockUpdateConversationPreview).not.toHaveBeenCalled();
    });

    it('B2.3-08: timeout → 503 provider_unavailable', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(makeGraphError('send_timeout')));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(503);
      expect(res._body).toEqual({ error: 'provider_unavailable' });
    });

    it('B2.3-08b: falha de rede → 503 provider_unavailable', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(makeGraphError('send_network_error')));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(503);
      expect(res._body).toEqual({ error: 'provider_unavailable' });
    });

    it('B2.3-09: resposta e logs sem token, telefone, payload ou mensagem bruta da Meta', async () => {
      const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const graphErr = makeGraphError('send_failed', { metaErrorCode: 131047 });
        graphErr.message = 'META_RAW_MESSAGE_SENTINEL';
        graphErr.fbtrace_id = 'FAKE_FBTRACE_NOT_REAL';
        setupPreGraph(() => mockSendTextMessage.mockRejectedValue(graphErr));
        const res = makeRes();
        await handler(makeReq(), res);
        expect(res._status).toBe(409);
        const bodyStr = JSON.stringify(res._body);
        expect(bodyStr).toBe(JSON.stringify({ error: 'customer_service_window_closed' }));
        expect(bodyStr).not.toContain(FAKE_PLAIN_TOKEN);
        expect(bodyStr).not.toContain(FAKE_ENC_TOKEN);
        expect(bodyStr).not.toContain(FAKE_WA_ID);
        expect(bodyStr).not.toContain(FAKE_PHONE_NUM_ID);
        expect(bodyStr).not.toContain(FAKE_TEXT);
        expect(bodyStr).not.toContain('META_RAW_MESSAGE_SENTINEL');
        expect(bodyStr).not.toContain('FAKE_FBTRACE_NOT_REAL');
        const logged = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(logged).toContain('meta_code=131047');
        expect(logged).not.toContain(FAKE_PLAIN_TOKEN);
        expect(logged).not.toContain(FAKE_ENC_TOKEN);
        expect(logged).not.toContain(FAKE_WA_ID);
        expect(logged).not.toContain(FAKE_PHONE_NUM_ID);
        expect(logged).not.toContain(FAKE_TEXT);
        expect(logged).not.toContain('META_RAW_MESSAGE_SENTINEL');
        expect(logged).not.toContain('FAKE_FBTRACE_NOT_REAL');
      } finally {
        logSpy.mockRestore();
      }
    });

    it('B2.3-10: envio de texto bem-sucedido continua 200', async () => {
      setupHappyPath();
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(200);
      expect(res._body).toEqual({ ok: true, message_id: FAKE_WAMID });
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    });

    it('B2.3-10b: send.js não aciona fluxo de templates', () => {
      const sendSrc = readFileSync(
        resolve(dirname(fileURLToPath(import.meta.url)), '../send.js'),
        'utf8',
      );
      expect(sendSrc).not.toContain('sendTemplateMessage');
      expect(sendSrc).not.toContain('send-template');
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // SEC: assertions de segurança
  // ──────────────────────────────────────────────────────────────────────────
  describe('SEC-01: token nunca aparece na resposta', () => {
    it('plainToken não está em nenhuma resposta de sucesso', async () => {
      setupHappyPath();
      const res = makeRes();
      await handler(makeReq(), res);
      const bodyStr = JSON.stringify(res._body);
      expect(bodyStr).not.toContain(FAKE_PLAIN_TOKEN);
      expect(bodyStr).not.toContain(FAKE_ENC_TOKEN);
    });

    it('plainToken não aparece em resposta de erro', async () => {
      setupPreGraph(() => {
        mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
        mockSendTextMessage.mockRejectedValue(makeGraphError('send_failed'));
      });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(JSON.stringify(res._body)).not.toContain(FAKE_PLAIN_TOKEN);
    });
  });

  describe('SEC-02: Graph raw error nunca aparece na resposta', () => {
    it('mensagem de erro do primitive não exposta', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED));
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      const rawErr = makeGraphError('send_failed');
      rawErr.message = 'INTERNAL_GRAPH_RAW_ERROR_SENTINEL';
      mockSendTextMessage.mockRejectedValue(rawErr);
      const res = makeRes();
      await handler(makeReq(), res);
      expect(JSON.stringify(res._body)).not.toContain('INTERNAL_GRAPH_RAW_ERROR_SENTINEL');
    });
  });

  describe('SEC-03: message body nunca aparece em erro', () => {
    it('conteúdo da mensagem não exposto na resposta de erro', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(makeGraphError('send_failed')));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(JSON.stringify(res._body)).not.toContain(FAKE_TEXT);
    });
  });

  describe('SEC-04: wa_id (to) nunca aparece em erro', () => {
    it('wa_id da conversa não exposto na resposta de erro', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(makeGraphError('send_failed')));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(JSON.stringify(res._body)).not.toContain(FAKE_WA_ID);
    });
  });

  describe('SEC-05: credential lookup NÃO ocorre antes de instance válida', () => {
    it('quando instance não encontrada, from é chamado somente 1 vez (instances)', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn().mockReturnValue(makeInstChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSvc.from).toHaveBeenCalledTimes(1);
      expect(mockSvc.from.mock.calls[0][0]).toBe('meta_whatsapp_instances');
    });

    it('quando status disconnected, conversation e credential lookup não ocorrem', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn().mockReturnValue(makeInstChain({ ...FAKE_INSTANCE, status: 'disconnected' }));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSvc.from).toHaveBeenCalledTimes(1);
    });
  });

  describe('SEC-06: decrypt NÃO ocorre antes de credential válida', () => {
    it('quando credential ausente, decryptMetaToken não é chamado', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockDecryptMetaToken).not.toHaveBeenCalled();
    });
  });

  describe('SEC-07: send NÃO ocorre antes de todas as validações', () => {
    it('quando instance não encontrada, sendTextMessage não é chamado', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn().mockReturnValue(makeInstChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSendTextMessage).not.toHaveBeenCalled();
    });

    it('quando guard falha, sendTextMessage não é chamado', async () => {
      setupGuardFail(403, 'Permissão insuficiente');
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSendTextMessage).not.toHaveBeenCalled();
    });

    it('quando body inválido (instance_id), sendTextMessage não é chamado', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn();
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, instance_id: 'bad' } }), res);
      expect(mockSendTextMessage).not.toHaveBeenCalled();
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Assertions de query (query structure verification)
  // ──────────────────────────────────────────────────────────────────────────
  describe('Query structure: instance lookup', () => {
    it('lookup de instance inclui id=instanceId', async () => {
      setupGuardOk();
      const instChain = makeInstChain(null);
      mockSvc.from = vi.fn().mockReturnValue(instChain);
      const res = makeRes();
      await handler(makeReq(), res);
      const idEqCall = instChain.eq.mock.calls.find(([col]) => col === 'id');
      expect(idEqCall).toBeDefined();
      expect(idEqCall[1]).toBe(FAKE_INSTANCE_ID);
    });

    it('lookup de instance inclui company_id=auth.companyId', async () => {
      setupGuardOk(FAKE_COMPANY_ID);
      const instChain = makeInstChain(null);
      mockSvc.from = vi.fn().mockReturnValue(instChain);
      const res = makeRes();
      await handler(makeReq(), res);
      const companyEqCall = instChain.eq.mock.calls.find(([col]) => col === 'company_id');
      expect(companyEqCall).toBeDefined();
      expect(companyEqCall[1]).toBe(FAKE_COMPANY_ID);
    });

    it('lookup de instance inclui deleted_at IS NULL', async () => {
      setupGuardOk();
      const instChain = makeInstChain(null);
      mockSvc.from = vi.fn().mockReturnValue(instChain);
      const res = makeRes();
      await handler(makeReq(), res);
      expect(instChain.is).toHaveBeenCalledWith('deleted_at', null);
    });
  });

  describe('Query structure: credential lookup', () => {
    it('credential lookup usa instance.id (do banco, não do body)', async () => {
      setupGuardOk();
      const credChain = makeCredChain(FAKE_CRED);
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(credChain)
        .mockReturnValueOnce(makeInsertChain())
        .mockReturnValueOnce(makeInsertChain());
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      mockSendTextMessage.mockResolvedValue({ messageId: FAKE_WAMID });
      const res = makeRes();
      await handler(makeReq(), res);
      // eq deve ter sido chamado com ('instance_id', FAKE_INSTANCE_ID)
      const instanceIdCall = credChain.eq.mock.calls.find(([col]) => col === 'instance_id');
      expect(instanceIdCall).toBeDefined();
      expect(instanceIdCall[1]).toBe(FAKE_INSTANCE_ID);
    });

    it('ordem das tabelas no happy path: instances→conversations→inbound→credentials→tracking→chat', async () => {
      setupHappyPath();
      const res = makeRes();
      await handler(makeReq(), res);
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables[0]).toBe('meta_whatsapp_instances');
      expect(tables[1]).toBe('meta_conversations');
      expect(tables[2]).toBe('meta_messages');              // gate inbound
      expect(tables[3]).toBe('meta_whatsapp_credentials');
      expect(tables[4]).toBe('meta_whatsapp_messages');     // tracking INSERT
      expect(tables[5]).toBe('meta_messages');              // chat INSERT
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // PERSIST: persistência do wamid em meta_whatsapp_messages
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Helper: configura tudo até Graph inclusive (permite testar variações de INSERT).
   * trackingError: erro para meta_whatsapp_messages INSERT (default: null = sucesso)
   * chatError: erro para meta_messages INSERT (default: null = sucesso)
   */
  function setupPreInsert({ trackingError = null, chatError = null } = {}) {
    setupGuardOk();
    mockSvc.from = vi.fn()
      .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
      .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
      .mockReturnValueOnce(openWindowChain())
      .mockReturnValueOnce(makeCredChain(FAKE_CRED))
      .mockReturnValueOnce(makeInsertChain(trackingError))   // meta_whatsapp_messages
      .mockReturnValueOnce(makeInsertChain(chatError));       // meta_messages
    mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
    mockSendTextMessage.mockResolvedValue({ messageId: FAKE_WAMID });
  }

  describe('PERSIST-01: Graph success + ambos INSERTs success → 200', () => {
    it('retorna 200 com ok e message_id', async () => {
      setupPreInsert();
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(200);
      expect(res._body).toEqual({ ok: true, message_id: FAKE_WAMID });
    });

    it('ambos os INSERTs são executados no happy path', async () => {
      setupPreInsert();
      const res = makeRes();
      await handler(makeReq(), res);
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).toContain('meta_whatsapp_messages');
      expect(tables).toContain('meta_messages');
    });
  });

  describe('PERSIST-02: Graph success + meta_whatsapp_messages falha → 500', () => {
    it('retorna 500 send_persistence_failed quando INSERT de tracking falha', async () => {
      setupPreInsert({ trackingError: new Error('db error') });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(500);
      expect(res._body).toEqual({ error: 'send_persistence_failed' });
    });

    it('sendTextMessage é chamado exatamente uma vez antes da falha', async () => {
      setupPreInsert({ trackingError: new Error('db error') });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    });
  });

  describe('PERSIST-03: Graph success + meta_whatsapp_messages unique violation (23505) → 500', () => {
    it('retorna 500 send_persistence_failed em conflito de unicidade no tracking', async () => {
      const uniqueErr = Object.assign(new Error('duplicate key value'), { code: '23505' });
      setupPreInsert({ trackingError: uniqueErr });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(500);
      expect(res._body).toEqual({ error: 'send_persistence_failed' });
    });

    it('unique violation no tracking NÃO retorna 200', async () => {
      const uniqueErr = Object.assign(new Error('duplicate key value'), { code: '23505' });
      setupPreInsert({ trackingError: uniqueErr });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).not.toBe(200);
    });
  });

  describe('PERSIST-04: Graph failure → nenhum INSERT', () => {
    it('quando Graph falha, nenhum INSERT é tentado', async () => {
      setupGuardOk();
      const graphErr = Object.assign(new Error('send failed'), { code: 'send_failed' });
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED));
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      mockSendTextMessage.mockRejectedValue(graphErr);
      const res = makeRes();
      await handler(makeReq(), res);
      // 4 chamadas: instances + conversations + inbound window + credentials. Sem INSERT.
      expect(mockSvc.from).toHaveBeenCalledTimes(4);
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).toEqual([
        'meta_whatsapp_instances',
        'meta_conversations',
        'meta_messages',
        'meta_whatsapp_credentials',
      ]);
    });

    it('send_timeout → sem nenhum INSERT', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED));
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      mockSendTextMessage.mockRejectedValue(
        Object.assign(new Error('timeout'), { code: 'send_timeout' }),
      );
      const res = makeRes();
      await handler(makeReq(), res);
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).not.toContain('meta_whatsapp_messages');
      expect(tables.filter((t) => t === 'meta_messages')).toEqual(['meta_messages']);
    });
  });

  describe('PERSIST-05: Auth failure → nenhum Graph, nenhum INSERT', () => {
    it('guard falha → sem sendTextMessage, sem INSERT', async () => {
      setupGuardFail(403, 'Permissão insuficiente');
      mockSvc.from = vi.fn();
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSendTextMessage).not.toHaveBeenCalled();
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).not.toContain('meta_whatsapp_messages');
      expect(tables).not.toContain('meta_messages');
    });
  });

  describe('PERSIST-06: Instance inexistente/cross-tenant → nenhum Graph, nenhum INSERT', () => {
    it('instance não encontrada → sem sendTextMessage, sem INSERT', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn().mockReturnValue(makeInstChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSendTextMessage).not.toHaveBeenCalled();
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).not.toContain('meta_whatsapp_messages');
      expect(tables).not.toContain('meta_messages');
    });
  });

  describe('PERSIST-07: Instance disconnected → nenhum Graph, nenhum INSERT', () => {
    it('status disconnected → sem INSERT', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn().mockReturnValue(
        makeInstChain({ ...FAKE_INSTANCE, status: 'disconnected' }),
      );
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSendTextMessage).not.toHaveBeenCalled();
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).not.toContain('meta_whatsapp_messages');
      expect(tables).not.toContain('meta_messages');
    });
  });

  describe('PERSIST-08: Credential/decrypt failure → nenhum INSERT', () => {
    it('credential ausente → sem INSERT', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).not.toContain('meta_whatsapp_messages');
      expect(tables.filter((t) => t === 'meta_messages')).toEqual(['meta_messages']);
    });

    it('decrypt falha → sem INSERT', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED));
      mockDecryptMetaToken.mockImplementation(() => { throw new Error('decrypt failed'); });
      const res = makeRes();
      await handler(makeReq(), res);
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).not.toContain('meta_whatsapp_messages');
    });
  });

  describe('PERSIST-09: conversation inexistente → nenhum Graph, nenhum INSERT', () => {
    it('conversation não encontrada → sem sendTextMessage, sem INSERT', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(null));   // conversa não encontrada
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSendTextMessage).not.toHaveBeenCalled();
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).not.toContain('meta_whatsapp_messages');
      expect(tables).not.toContain('meta_messages');
    });

    it('retorna 404 conversation_not_found (opaco)', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(404);
      expect(res._body).toEqual({ error: 'conversation_not_found' });
    });
  });

  describe('PERSIST-10: Graph success + meta_messages falha → 500 send_persistence_failed', () => {
    it('retorna 500 quando meta_messages INSERT falha', async () => {
      setupPreInsert({ chatError: new Error('db error on chat table') });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(500);
      expect(res._body).toEqual({ error: 'send_persistence_failed' });
    });

    it('meta_whatsapp_messages INSERT foi executado antes de meta_messages falhar', async () => {
      setupPreInsert({ chatError: new Error('db error on chat table') });
      const res = makeRes();
      await handler(makeReq(), res);
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      // tracking deve ter sido tentado (posição 4 — após inbound window + credencial)
      expect(tables[4]).toBe('meta_whatsapp_messages');
      // meta_messages INSERT deve ter sido tentado (posição 5)
      expect(tables[5]).toBe('meta_messages');
    });

    it('sendTextMessage é chamado exatamente 1 vez (sem retry após falha de chat)', async () => {
      setupPreInsert({ chatError: new Error('db error on chat table') });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    });
  });

  describe('PERSIST-11: campos do INSERT em meta_messages (tabela de chat)', () => {
    let capturedChatArg;

    beforeEach(async () => {
      setupGuardOk();
      const trackingInsertChain = makeInsertChain();
      const chatInsertChain     = makeInsertChain();
      // Capturar argumento do INSERT de meta_messages (segundo INSERT)
      chatInsertChain.insert = vi.fn().mockImplementation((arg) => {
        capturedChatArg = arg;
        return Promise.resolve({ data: null, error: null });
      });
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED))
        .mockReturnValueOnce(trackingInsertChain)    // meta_whatsapp_messages
        .mockReturnValueOnce(chatInsertChain);        // meta_messages
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      mockSendTextMessage.mockResolvedValue({ messageId: FAKE_WAMID });
      await handler(makeReq(), makeRes());
    });

    it('company_id = auth.companyId', () => {
      expect(capturedChatArg.company_id).toBe(FAKE_COMPANY_ID);
    });

    it('conversation_id = conversation.id (do banco)', () => {
      expect(capturedChatArg.conversation_id).toBe(FAKE_CONVERSATION_ID);
    });

    it('instance_id = instance.id (do banco)', () => {
      expect(capturedChatArg.instance_id).toBe(FAKE_INSTANCE_ID);
    });

    it('meta_message_id = wamid retornado pelo Graph', () => {
      expect(capturedChatArg.meta_message_id).toBe(FAKE_WAMID);
    });

    it('direction = outbound', () => {
      expect(capturedChatArg.direction).toBe('outbound');
    });

    it('message_type = text', () => {
      expect(capturedChatArg.message_type).toBe('text');
    });

    it('body = message.text.body trimado', () => {
      expect(capturedChatArg.body).toBe(FAKE_TEXT.trim());
    });

    it('provider_timestamp é string ISO não nula', () => {
      expect(typeof capturedChatArg.provider_timestamp).toBe('string');
      expect(capturedChatArg.provider_timestamp.length).toBeGreaterThan(0);
      // Validar que é uma data ISO válida
      expect(() => new Date(capturedChatArg.provider_timestamp)).not.toThrow();
    });
  });

  describe('PERSIST-12: meta_messages NÃO é criado quando Graph falha', () => {
    it('Graph failed → sem meta_messages INSERT', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED));
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      mockSendTextMessage.mockRejectedValue(makeGraphError('send_failed'));
      const res = makeRes();
      await handler(makeReq(), res);
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).toEqual([
        'meta_whatsapp_instances',
        'meta_conversations',
        'meta_messages',
        'meta_whatsapp_credentials',
      ]);
    });
  });

  describe('PERSIST-13: meta_messages NÃO é criado quando meta_whatsapp_messages falha', () => {
    it('tracking INSERT failed → sem meta_messages INSERT', async () => {
      setupPreInsert({ trackingError: new Error('tracking db error') });
      const res = makeRes();
      await handler(makeReq(), res);
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).toContain('meta_whatsapp_messages'); // tentado
      // Somente o SELECT do gate (não o INSERT de chat)
      expect(tables.filter((t) => t === 'meta_messages')).toEqual(['meta_messages']);
    });
  });

  describe('PERSIST-14: campos do INSERT em meta_whatsapp_messages (tracking)', () => {
    let capturedTrackingArg;

    beforeEach(async () => {
      setupGuardOk();
      const trackingInsertChain = makeInsertChain();
      trackingInsertChain.insert = vi.fn().mockImplementation((arg) => {
        capturedTrackingArg = arg;
        return Promise.resolve({ data: null, error: null });
      });
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED))
        .mockReturnValueOnce(trackingInsertChain)
        .mockReturnValueOnce(makeInsertChain());
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      mockSendTextMessage.mockResolvedValue({ messageId: FAKE_WAMID });
      await handler(makeReq(), makeRes());
    });

    it('tracking INSERT contém exatamente 4 campos', () => {
      expect(Object.keys(capturedTrackingArg).sort()).toEqual(
        ['company_id', 'instance_id', 'meta_message_id', 'status'].sort(),
      );
    });

    it('tracking INSERT NÃO contém to, body, token, phone_number_id, conversation_id', () => {
      const keys = Object.keys(capturedTrackingArg);
      expect(keys).not.toContain('to');
      expect(keys).not.toContain('body');
      expect(keys).not.toContain('conversation_id');
      expect(keys).not.toContain('phone_number_id');
      expect(keys).not.toContain('access_token');
      expect(keys).not.toContain('access_token_enc');
      const vals = JSON.stringify(capturedTrackingArg);
      expect(vals).not.toContain(FAKE_PLAIN_TOKEN);
      expect(vals).not.toContain(FAKE_ENC_TOKEN);
    });

    it('tracking INSERT: status = accepted', () => {
      expect(capturedTrackingArg.status).toBe('accepted');
    });
  });

  describe('PERSIST-15: resposta de persistence failure não expõe dados sensíveis', () => {
    it('send_persistence_failed não expõe wamid, wa_id, body, token, erro Supabase', async () => {
      setupPreInsert({ trackingError: new Error('SUPABASE_RAW_ERROR_SENTINEL') });
      const res = makeRes();
      await handler(makeReq(), res);
      const bodyStr = JSON.stringify(res._body);
      expect(bodyStr).not.toContain(FAKE_WAMID);
      expect(bodyStr).not.toContain(FAKE_WA_ID);
      expect(bodyStr).not.toContain(FAKE_TEXT);
      expect(bodyStr).not.toContain(FAKE_PLAIN_TOKEN);
      expect(bodyStr).not.toContain('SUPABASE_RAW_ERROR_SENTINEL');
    });
  });

  describe('PERSIST-16: nenhum retry de Graph após persistence failure', () => {
    it('sendTextMessage é chamado exatamente 1 vez mesmo quando tracking INSERT falha', async () => {
      setupPreInsert({ trackingError: new Error('db error') });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    });

    it('sendTextMessage é chamado exatamente 1 vez mesmo quando meta_messages INSERT falha', async () => {
      setupPreInsert({ chatError: new Error('db error') });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // SIDEBAR (MVP5.B1.3) — helper após persistência do chat
  // ──────────────────────────────────────────────────────────────────────────

  describe('SB-TXT-01: Graph + tracking + chat OK → helper chamado; HTTP 200', () => {
    it('chama updateConversationPreview após persistir meta_messages', async () => {
      setupHappyPath();
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(200);
      expect(mockUpdateConversationPreview).toHaveBeenCalledTimes(1);
      const args = mockUpdateConversationPreview.mock.calls[0][0];
      expect(args.companyId).toBe(FAKE_COMPANY_ID);
      expect(args.instanceId).toBe(FAKE_INSTANCE_ID);
      expect(args.conversationId).toBe(FAKE_CONVERSATION_ID);
      expect(args.supabase).toBe(mockSvc);
    });
  });

  describe('SB-TXT-02: preview limitada a 100 caracteres', () => {
    it('passa preview = body trimado cortado em 100', async () => {
      const longBody = `X${'a'.repeat(150)}`;
      setupHappyPath();
      const res = makeRes();
      await handler(makeReq({
        body: { ...HAPPY_BODY, message: { type: 'text', text: { body: longBody } } },
      }), res);
      expect(res._status).toBe(200);
      const { preview } = mockUpdateConversationPreview.mock.calls[0][0];
      expect(preview).toBe(longBody.trim().slice(0, 100));
      expect(preview.length).toBe(100);
    });
  });

  describe('SB-TXT-03: falha Graph → sem helper', () => {
    it('send_failed não chama updateConversationPreview', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED));
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      mockSendTextMessage.mockRejectedValue(
        Object.assign(new Error('fail'), { code: 'send_failed' }),
      );
      const res = makeRes();
      await handler(makeReq(), res);
      expect(mockUpdateConversationPreview).not.toHaveBeenCalled();
    });
  });

  describe('SB-TXT-04: falha tracking → sem helper', () => {
    it('send_persistence_failed no tracking não chama helper', async () => {
      setupPreInsert({ trackingError: new Error('tracking fail') });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(500);
      expect(mockUpdateConversationPreview).not.toHaveBeenCalled();
    });
  });

  describe('SB-TXT-05: falha chat → sem helper', () => {
    it('send_persistence_failed no chat não chama helper', async () => {
      setupPreInsert({ chatError: new Error('chat fail') });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(500);
      expect(mockUpdateConversationPreview).not.toHaveBeenCalled();
    });
  });

  describe('SB-TXT-06: falha sidebar → HTTP 200, sem segunda chamada Graph', () => {
    it('helper failed não altera 200 e não retenta Graph', async () => {
      setupHappyPath();
      mockUpdateConversationPreview.mockResolvedValue({ outcome: 'failed' });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(200);
      expect(res._body).toEqual({ ok: true, message_id: FAKE_WAMID });
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    });

    it('helper throw não vira 500 nem retenta Graph', async () => {
      setupHappyPath();
      mockUpdateConversationPreview.mockRejectedValue(new Error('preview boom'));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(200);
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    });
  });

  describe('SB-TXT-07: timestamp do helper idêntico ao persistido em meta_messages', () => {
    it('providerTimestamp do helper = insert.provider_timestamp', async () => {
      setupGuardOk();
      let capturedChatArg;
      const chatInsertChain = makeInsertChain();
      chatInsertChain.insert = vi.fn().mockImplementation((arg) => {
        capturedChatArg = arg;
        return Promise.resolve({ data: null, error: null });
      });
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED))
        .mockReturnValueOnce(makeInsertChain())
        .mockReturnValueOnce(chatInsertChain);
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      mockSendTextMessage.mockResolvedValue({ messageId: FAKE_WAMID });

      const res = makeRes();
      await handler(makeReq(), res);

      expect(res._status).toBe(200);
      const args = mockUpdateConversationPreview.mock.calls[0][0];
      expect(args.providerTimestamp).toBe(capturedChatArg.provider_timestamp);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // CSW: gate da janela de atendimento de 24h (MVP5.B2.2)
  // Motor B2.1 real — sem vi.mock de resolveCustomerServiceWindow/loadLastInboundTimestamp
  // ──────────────────────────────────────────────────────────────────────────

  function isoAt(ms) {
    return new Date(ms).toISOString();
  }

  function expectNoGraphDecryptOrPersist() {
    expect(mockSendTextMessage).not.toHaveBeenCalled();
    expect(mockDecryptMetaToken).not.toHaveBeenCalled();
    expect(mockUpdateConversationPreview).not.toHaveBeenCalled();
    const tables = mockSvc.from.mock.calls.map(([t]) => t);
    expect(tables).not.toContain('meta_whatsapp_credentials');
    expect(tables).not.toContain('meta_whatsapp_messages');
  }

  describe('CSW: gate da janela de 24h', () => {
    afterEach(() => {
      vi.spyOn(Date, 'now').mockRestore();
    });

    it('S-01: inbound recente → Graph 1x, HTTP 200, persistência e preview', async () => {
      setupHappyPath();
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(200);
      expect(res._body).toEqual({ ok: true, message_id: FAKE_WAMID });
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
      expect(mockDecryptMetaToken).toHaveBeenCalledTimes(1);
      expect(mockUpdateConversationPreview).toHaveBeenCalledTimes(1);
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).toContain('meta_whatsapp_messages');
      expect(tables.filter((t) => t === 'meta_messages')).toHaveLength(2);
    });

    it('S-02: janela closed → 409 customer_service_window_closed; Graph/decrypt/INSERT não chamados', async () => {
      const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        setupGuardOk();
        mockSvc.from = vi.fn()
          .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
          .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
          .mockReturnValueOnce(makeWindowChain({
            data: { provider_timestamp: isoAt(Date.now() - 25 * 60 * 60 * 1000) },
          }));
        const res = makeRes();
        await handler(makeReq(), res);
        expect(res._status).toBe(409);
        expect(res._body).toEqual({ error: 'customer_service_window_closed' });
        expectNoGraphDecryptOrPersist();
        const logged = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(logged).not.toContain('customer_service_window_unproven');
      } finally {
        logSpy.mockRestore();
      }
    });

    it('S-03: nenhuma linha inbound → 409 unproven; Graph não chamado', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(makeWindowChain({ data: null }));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(409);
      expect(res._body).toEqual({ error: 'customer_service_window_unproven' });
      expect(mockSendTextMessage).not.toHaveBeenCalled();
    });

    it('S-04: timestamp inválido → 409 unproven', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(makeWindowChain({
          data: { provider_timestamp: '2026-11-12T15:00:00' },
        }));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(409);
      expect(res._body).toEqual({ error: 'customer_service_window_unproven' });
      expect(mockSendTextMessage).not.toHaveBeenCalled();
    });

    it('S-05: erro Supabase no SELECT inbound → 409 unproven, sem Graph, log sanitizado', async () => {
      const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        setupGuardOk();
        mockSvc.from = vi.fn()
          .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
          .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
          .mockReturnValueOnce(makeWindowChain({
            data: null,
            error: { message: 'SUPABASE_RAW_ERROR_SENTINEL' },
          }));
        const res = makeRes();
        await handler(makeReq(), res);
        expect(res._status).toBe(409);
        expect(res._body).toEqual({ error: 'customer_service_window_unproven' });
        expect(JSON.stringify(res._body)).not.toContain('SUPABASE_RAW_ERROR_SENTINEL');
        expect(mockSendTextMessage).not.toHaveBeenCalled();
        const logged = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(logged).toContain('reason=db_error');
        expect(logged).not.toContain('SUPABASE_RAW_ERROR_SENTINEL');
        expect(logged).not.toContain(FAKE_WA_ID);
        expect(logged).not.toContain(FAKE_PLAIN_TOKEN);
        expect(logged).not.toContain(FAKE_TEXT);
      } finally {
        logSpy.mockRestore();
      }
    });

    it('S-06: exatamente 23h59min → closed', async () => {
      const frozenNow = Date.parse('2026-11-12T15:00:00.000Z');
      vi.spyOn(Date, 'now').mockReturnValue(frozenNow);
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(makeWindowChain({
          data: { provider_timestamp: isoAt(frozenNow - EFFECTIVE_WINDOW_MS) },
        }));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(409);
      expect(res._body).toEqual({ error: 'customer_service_window_closed' });
      expect(mockSendTextMessage).not.toHaveBeenCalled();
    });

    it('S-07: um milissegundo antes do corte → open, relógio controlado', async () => {
      const frozenNow = Date.parse('2026-11-12T15:00:00.000Z');
      vi.spyOn(Date, 'now').mockReturnValue(frozenNow);
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(makeWindowChain({
          data: { provider_timestamp: isoAt(frozenNow - (EFFECTIVE_WINDOW_MS - 1)) },
        }))
        .mockReturnValueOnce(makeCredChain(FAKE_CRED))
        .mockReturnValueOnce(makeInsertChain())
        .mockReturnValueOnce(makeInsertChain());
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      mockSendTextMessage.mockResolvedValue({ messageId: FAKE_WAMID });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(200);
      expect(res._body).toEqual({ ok: true, message_id: FAKE_WAMID });
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    });

    it('S-08: timestamp futuro (+30s) → unproven', async () => {
      const frozenNow = Date.parse('2026-11-12T15:00:00.000Z');
      vi.spyOn(Date, 'now').mockReturnValue(frozenNow);
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(makeWindowChain({
          data: { provider_timestamp: isoAt(frozenNow + 30_000) },
        }));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(409);
      expect(res._body).toEqual({ error: 'customer_service_window_unproven' });
      expect(mockSendTextMessage).not.toHaveBeenCalled();
    });

    it('S-09: SELECT inbound filtra company_id, instance_id, conversation_id e direction=inbound', async () => {
      const windowChain = openWindowChain();
      const otherCompanyId = 'eeee0000-0000-0000-0000-000000000099';
      setupGuardOk(FAKE_COMPANY_ID);
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(windowChain)
        .mockReturnValueOnce(makeCredChain(FAKE_CRED))
        .mockReturnValueOnce(makeInsertChain())
        .mockReturnValueOnce(makeInsertChain());
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      mockSendTextMessage.mockResolvedValue({ messageId: FAKE_WAMID });
      const res = makeRes();
      await handler(makeReq({ body: { ...HAPPY_BODY, company_id: otherCompanyId } }), res);
      expect(res._status).toBe(200);
      expect(windowChain.select).toHaveBeenCalledWith('provider_timestamp');
      expect(windowChain.eq).toHaveBeenCalledWith('company_id', FAKE_COMPANY_ID);
      expect(windowChain.eq).toHaveBeenCalledWith('instance_id', FAKE_INSTANCE_ID);
      expect(windowChain.eq).toHaveBeenCalledWith('conversation_id', FAKE_CONVERSATION_ID);
      expect(windowChain.eq).toHaveBeenCalledWith('direction', 'inbound');
      expect(windowChain.eq).not.toHaveBeenCalledWith('company_id', otherCompanyId);
      expect(windowChain.not).toHaveBeenCalledWith('provider_timestamp', 'is', null);
      expect(windowChain.order).toHaveBeenCalledWith(
        'provider_timestamp',
        { ascending: false, nullsFirst: false },
      );
      expect(windowChain.limit).toHaveBeenCalledWith(1);
    });

    it('S-10: conversa de outra empresa → 404 existente; gate e Graph não chamados', async () => {
      const loaderSpy = vi.spyOn(customerServiceWindow, 'loadLastInboundTimestamp');
      try {
        setupGuardOk();
        mockSvc.from = vi.fn()
          .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
          .mockReturnValueOnce(makeConvChain(null));
        const res = makeRes();
        await handler(makeReq(), res);
        expect(res._status).toBe(404);
        expect(res._body).toEqual({ error: 'conversation_not_found' });
        expect(loaderSpy).not.toHaveBeenCalled();
        expect(mockSendTextMessage).not.toHaveBeenCalled();
        const tables = mockSvc.from.mock.calls.map(([t]) => t);
        expect(tables).not.toContain('meta_messages');
      } finally {
        loaderSpy.mockRestore();
      }
    });

    it('S-11: instância de outra empresa → 404 existente; gate não chamado', async () => {
      const loaderSpy = vi.spyOn(customerServiceWindow, 'loadLastInboundTimestamp');
      try {
        setupGuardOk();
        mockSvc.from = vi.fn().mockReturnValue(makeInstChain(null));
        const res = makeRes();
        await handler(makeReq(), res);
        expect(res._status).toBe(404);
        expect(res._body).toEqual({ error: 'instance_not_found' });
        expect(loaderSpy).not.toHaveBeenCalled();
        expect(mockSendTextMessage).not.toHaveBeenCalled();
      } finally {
        loaderSpy.mockRestore();
      }
    });

    it('S-12: RBAC negado → sem consulta a meta_messages, sem Graph', async () => {
      const loaderSpy = vi.spyOn(customerServiceWindow, 'loadLastInboundTimestamp');
      try {
        setupGuardFail(403, 'Permissão insuficiente para esta operação');
        mockSvc.from = vi.fn();
        const res = makeRes();
        await handler(makeReq(), res);
        expect(res._status).toBe(403);
        expect(loaderSpy).not.toHaveBeenCalled();
        expect(mockSvc.from).not.toHaveBeenCalled();
        expect(mockSendTextMessage).not.toHaveBeenCalled();
      } finally {
        loaderSpy.mockRestore();
      }
    });

    it('S-13: closed → decryptMetaToken não chamado', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(makeWindowChain({
          data: { provider_timestamp: isoAt(Date.now() - 25 * 60 * 60 * 1000) },
        }));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(409);
      expect(mockDecryptMetaToken).not.toHaveBeenCalled();
    });

    it('S-14: closed → nenhum INSERT de tracking/chat e nenhum preview', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(makeWindowChain({
          data: { provider_timestamp: isoAt(Date.now() - 25 * 60 * 60 * 1000) },
        }));
      const res = makeRes();
      await handler(makeReq(), res);
      expectNoGraphDecryptOrPersist();
      expect(mockUpdateConversationPreview).not.toHaveBeenCalled();
    });

    it('S-15: open + Graph send_failed → 502 provider_error, sem persistência', async () => {
      setupPreGraph(() => mockSendTextMessage.mockRejectedValue(
        Object.assign(new Error('fail'), { code: 'send_failed' }),
      ));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(502);
      expect(res._body).toEqual({ error: 'provider_error' });
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables).not.toContain('meta_whatsapp_messages');
      expect(tables.filter((t) => t === 'meta_messages')).toEqual(['meta_messages']);
      expect(mockUpdateConversationPreview).not.toHaveBeenCalled();
    });

    it('S-16: send-template.js não foi alterado e não aplica o gate', () => {
      const here = dirname(fileURLToPath(import.meta.url));
      const src = readFileSync(resolve(here, '../send-template.js'), 'utf8');
      expect(src).not.toContain('customerServiceWindow');
      expect(src).not.toContain('customer_service_window');
      expect(src).not.toContain('loadLastInboundTimestamp');
      expect(src).not.toContain('resolveCustomerServiceWindow');
    });

    it('S-17: instância desconectada → 409 instance_not_connected, sem gate', async () => {
      const loaderSpy = vi.spyOn(customerServiceWindow, 'loadLastInboundTimestamp');
      try {
        setupGuardOk();
        mockSvc.from = vi.fn().mockReturnValue(
          makeInstChain({ ...FAKE_INSTANCE, status: 'disconnected' }),
        );
        const res = makeRes();
        await handler(makeReq(), res);
        expect(res._status).toBe(409);
        expect(res._body).toEqual({ error: 'instance_not_connected' });
        expect(loaderSpy).not.toHaveBeenCalled();
      } finally {
        loaderSpy.mockRestore();
      }
    });

    it('S-18: body inválido → 400 invalid_request, sem gate', async () => {
      const loaderSpy = vi.spyOn(customerServiceWindow, 'loadLastInboundTimestamp');
      try {
        setupGuardOk();
        mockSvc.from = vi.fn();
        const res = makeRes();
        await handler(makeReq({ body: { ...HAPPY_BODY, instance_id: 'not-a-uuid' } }), res);
        expect(res._status).toBe(400);
        expect(res._body).toEqual({ error: 'invalid_request' });
        expect(loaderSpy).not.toHaveBeenCalled();
        expect(mockSvc.from).not.toHaveBeenCalled();
      } finally {
        loaderSpy.mockRestore();
      }
    });

    it('S-19: dois sends independentes → duas consultas ao último inbound, sem cache', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED))
        .mockReturnValueOnce(makeInsertChain())
        .mockReturnValueOnce(makeInsertChain())
        .mockReturnValueOnce(makeReconcilePendingChain())
        .mockReturnValueOnce(makeReconcileMarkerChain())
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(FAKE_CRED))
        .mockReturnValueOnce(makeInsertChain())
        .mockReturnValueOnce(makeInsertChain())
        .mockReturnValueOnce(makeReconcilePendingChain())
        .mockReturnValueOnce(makeReconcileMarkerChain());
      mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
      mockSendTextMessage.mockResolvedValue({ messageId: FAKE_WAMID });
      const res1 = makeRes();
      const res2 = makeRes();
      await handler(makeReq(), res1);
      await handler(makeReq(), res2);
      expect(res1._status).toBe(200);
      expect(res2._status).toBe(200);
      const tables = mockSvc.from.mock.calls.map(([t]) => t);
      expect(tables.filter((t) => t === 'meta_messages')).toHaveLength(4);
      expect(tables[2]).toBe('meta_messages');
      expect(tables[10]).toBe('meta_messages');
      expect(mockSendTextMessage).toHaveBeenCalledTimes(2);
    });

    it('S-20: exceção inesperada no gate → 409 unproven, sem Graph', async () => {
      const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const loaderSpy = vi.spyOn(customerServiceWindow, 'loadLastInboundTimestamp')
        .mockRejectedValueOnce(new Error('unexpected boom'));
      try {
        setupGuardOk();
        mockSvc.from = vi.fn()
          .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
          .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION));
        const res = makeRes();
        await handler(makeReq(), res);
        expect(res._status).toBe(409);
        expect(res._body).toEqual({ error: 'customer_service_window_unproven' });
        expect(JSON.stringify(res._body)).not.toContain('unexpected boom');
        expect(mockSendTextMessage).not.toHaveBeenCalled();
        const logged = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(logged).toContain('reason=unexpected_gate_error');
        expect(logged).not.toContain('unexpected boom');
      } finally {
        try {
          loaderSpy.mockRestore();
        } finally {
          logSpy.mockRestore();
        }
      }
    });

    it('loaded.ok === false com invalid_client → 409 unproven, sem Graph', async () => {
      const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        setupGuardOk();
        const convChain = makeConvChain(FAKE_CONVERSATION);
        convChain.maybeSingle = vi.fn().mockImplementation(async () => {
          mockSvc.from = 123;
          return { data: FAKE_CONVERSATION, error: null };
        });
        mockSvc.from = vi.fn()
          .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
          .mockReturnValueOnce(convChain);
        const res = makeRes();
        await handler(makeReq(), res);
        expect(res._status).toBe(409);
        expect(res._body).toEqual({ error: 'customer_service_window_unproven' });
        expect(mockSendTextMessage).not.toHaveBeenCalled();
        const logged = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(logged).toContain('reason=invalid_client');
      } finally {
        logSpy.mockRestore();
      }
    });

    it('loaded.ok === false com invalid_ids → 409 unproven, sem Graph', async () => {
      const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        setupGuardOk();
        mockSvc.from = vi.fn()
          .mockReturnValueOnce(makeInstChain({ ...FAKE_INSTANCE, id: 'not-a-uuid' }))
          .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION));
        const res = makeRes();
        await handler(makeReq(), res);
        expect(res._status).toBe(409);
        expect(res._body).toEqual({ error: 'customer_service_window_unproven' });
        expect(mockSendTextMessage).not.toHaveBeenCalled();
        const logged = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(logged).toContain('reason=invalid_ids');
      } finally {
        logSpy.mockRestore();
      }
    });

    it('falha de credencial após gate aberto mantém 500 credential_unavailable', async () => {
      setupGuardOk();
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
        .mockReturnValueOnce(openWindowChain())
        .mockReturnValueOnce(makeCredChain(null));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(500);
      expect(res._body).toEqual({ error: 'credential_unavailable' });
      expect(mockSendTextMessage).not.toHaveBeenCalled();
    });

    it('erro de persistência após Graph 2xx mantém 500 send_persistence_failed', async () => {
      setupPreInsert({ trackingError: new Error('db error') });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(500);
      expect(res._body).toEqual({ error: 'send_persistence_failed' });
      expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    });

    it('ausência de chamada ao loader antes da validação de auth', async () => {
      const loaderSpy = vi.spyOn(customerServiceWindow, 'loadLastInboundTimestamp');
      try {
        setupGuardFail(401, 'Não autenticado');
        mockSvc.from = vi.fn();
        const res = makeRes();
        await handler(makeReq(), res);
        expect(res._status).toBe(401);
        expect(loaderSpy).not.toHaveBeenCalled();
      } finally {
        loaderSpy.mockRestore();
      }
    });
  });
});

function makeReconcilePendingChain() {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data: [], error: null }),
  };
}

function makeReconcileMarkerChain() {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
  };
}

describe('POST /api/whatsapp/meta/messages/send — reconciliação posterior', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('consulta o wamid persistido e preserva o 200', async () => {
    setupHappyPath();
    const pending = makeReconcilePendingChain();
    mockSvc.from
      .mockReturnValueOnce(pending)
      .mockReturnValueOnce(makeReconcileMarkerChain());
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(200);
    expect(res._body).toEqual({ ok: true, message_id: FAKE_WAMID });
    expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    expect(pending.eq).toHaveBeenCalledWith('company_id', FAKE_COMPANY_ID);
    expect(pending.eq).toHaveBeenCalledWith('instance_id', FAKE_INSTANCE_ID);
    expect(pending.eq).toHaveBeenCalledWith('meta_message_id', FAKE_WAMID);
    expect(pending.order).toHaveBeenCalledWith('received_at', { ascending: true });
    expect(pending.order).toHaveBeenCalledWith('id', { ascending: true });
    expect(pending.limit).toHaveBeenCalledWith(4);
    expect(mockSvc.rpc).not.toHaveBeenCalled();
  });

  it('falha exclusiva da reconciliação preserva message_id', async () => {
    const spy = vi.spyOn(outboundStatusTracking, 'reconcilePersistedOutboundStatus')
      .mockResolvedValue({ ok: false, reason: 'db_error' });
    setupHappyPath();
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(200);
    expect(res._body).toEqual({ ok: true, message_id: FAKE_WAMID });
    expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('exceção da reconciliação não vira erro de envio', async () => {
    vi.spyOn(outboundStatusTracking, 'reconcilePersistedOutboundStatus')
      .mockRejectedValue(new Error('reconcile exploded'));
    setupHappyPath();
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(200);
    expect(res._body).toEqual({ ok: true, message_id: FAKE_WAMID });
    expect(JSON.stringify(res._body)).not.toContain('reconcile exploded');
    expect(mockSendTextMessage).toHaveBeenCalledTimes(1);
  });

  it('falha de tracking ou chat não reconcilia', async () => {
    const spy = vi.spyOn(outboundStatusTracking, 'reconcilePersistedOutboundStatus');
    setupGuardOk();
    mockSvc.from = vi.fn()
      .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
      .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
      .mockReturnValueOnce(openWindowChain())
      .mockReturnValueOnce(makeCredChain(FAKE_CRED))
      .mockReturnValueOnce(makeInsertChain(new Error('db error')));
    mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
    mockSendTextMessage.mockResolvedValue({ messageId: FAKE_WAMID });
    const tracking = makeRes();
    await handler(makeReq(), tracking);
    expect(tracking._status).toBe(500);
    expect(tracking._body).toEqual({ error: 'send_persistence_failed' });

    mockSvc.from = vi.fn()
      .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
      .mockReturnValueOnce(makeConvChain(FAKE_CONVERSATION))
      .mockReturnValueOnce(openWindowChain())
      .mockReturnValueOnce(makeCredChain(FAKE_CRED))
      .mockReturnValueOnce(makeInsertChain())
      .mockReturnValueOnce(makeInsertChain(new Error('db error')));
    const chat = makeRes();
    await handler(makeReq(), chat);
    expect(chat._status).toBe(500);
    expect(chat._body).toEqual({ error: 'send_persistence_failed' });
    expect(spy).not.toHaveBeenCalled();
    expect(mockSendTextMessage).toHaveBeenCalledTimes(2);
  });

  it('aguarda a reconciliação antes da resposta', async () => {
    let entered;
    const enteredGate = new Promise((resolve) => { entered = resolve; });
    let release;
    const block = new Promise((resolve) => { release = resolve; });
    vi.spyOn(outboundStatusTracking, 'reconcilePersistedOutboundStatus')
      .mockImplementation(() => {
        entered();
        return block.then(() => ({ ok: true, notified: false }));
      });
    setupHappyPath();
    const res = makeRes();
    const pending = handler(makeReq(), res);
    await enteredGate;
    expect(res._status).toBeNull();
    release();
    await pending;
    expect(res._status).toBe(200);
    expect(res._body).toEqual({ ok: true, message_id: FAKE_WAMID });
  });
});

describe('POST /api/whatsapp/meta/messages/send — visibilidade por atribuição', () => {
  const OTHER_USER_ID = 'abab0000-0000-0000-0000-000000000099';

  function asSeller() {
    mockValidateMetaCaller.mockResolvedValue({
      ok: true,
      userId: FAKE_USER_ID,
      companyId: FAKE_COMPANY_ID,
      role: 'seller',
      accessPath: 'direct',
    });
  }

  function ownConversation() {
    return { ...FAKE_CONVERSATION, assigned_to: FAKE_USER_ID };
  }

  function queueSend(conversation, windowChain = openWindowChain()) {
    const convChain = makeConvChain(conversation);
    mockDecryptMetaToken.mockReturnValue(FAKE_PLAIN_TOKEN);
    mockSendTextMessage.mockResolvedValue({ messageId: FAKE_WAMID });
    mockSvc.from = vi.fn()
      .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
      .mockReturnValueOnce(convChain)
      .mockReturnValueOnce(windowChain)
      .mockReturnValueOnce(makeCredChain(FAKE_CRED))
      .mockReturnValueOnce(makeInsertChain())
      .mockReturnValueOnce(makeInsertChain());
    return convChain;
  }

  it('A: seller com flag desligada envia sem filtrar assigned_to', async () => {
    asSeller();
    visibilityProbe.flag = false;
    const convChain = queueSend(FAKE_CONVERSATION);
    const res = makeRes();
    await handler(makeReq({ body: { ...HAPPY_BODY, to: '5500000000000', assigned_to: OTHER_USER_ID } }), res);

    expect(res._status).toBe(200);
    expect(convChain.eq).toHaveBeenCalledWith('company_id', FAKE_COMPANY_ID);
    expect(convChain.eq).toHaveBeenCalledWith('id', FAKE_CONVERSATION_ID);
    expect(convChain.eq).toHaveBeenCalledWith('instance_id', FAKE_INSTANCE_ID);
    expect(convChain.eq).not.toHaveBeenCalledWith('assigned_to', expect.anything());
    expect(mockSendTextMessage).toHaveBeenCalledWith(
      FAKE_PLAIN_TOKEN,
      FAKE_PHONE_NUM_ID,
      FAKE_WA_ID,
      FAKE_TEXT,
    );
  });

  it('B/Q/AB: seller restrito envia a própria conversa dentro da janela e reconcilia', async () => {
    asSeller();
    visibilityProbe.flag = true;
    const reconcile = vi.spyOn(outboundStatusTracking, 'reconcilePersistedOutboundStatus')
      .mockResolvedValue({ ok: true });
    const convChain = queueSend(ownConversation());
    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(convChain.eq).toHaveBeenCalledWith('assigned_to', FAKE_USER_ID);
    expect(visibilityProbe.flagChains[0].eq).toHaveBeenCalledWith('id', FAKE_COMPANY_ID);
    expect(reconcile).toHaveBeenCalled();
    reconcile.mockRestore();
  });

  it('C/D/E/M/P: atribuição alheia, nula ou ausente não chama Graph nem persiste', async () => {
    asSeller();
    visibilityProbe.flag = true;
    for (const conversation of [
      { ...FAKE_CONVERSATION, assigned_to: OTHER_USER_ID },
      { ...FAKE_CONVERSATION, assigned_to: null },
      null,
    ]) {
      const convChain = makeConvChain(conversation);
      mockSvc.from = vi.fn()
        .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
        .mockReturnValueOnce(convChain);
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._status).toBe(404);
      expect(res._body).toEqual({ error: 'conversation_not_found' });
      expect(convChain.eq).toHaveBeenCalledWith('assigned_to', FAKE_USER_ID);
    }
    expect(mockSendTextMessage).not.toHaveBeenCalled();
    expect(mockDecryptMetaToken).not.toHaveBeenCalled();
  });

  it('F/G/AC: outra empresa, outra instância e destinatário do cliente não ampliam o escopo', async () => {
    asSeller();
    visibilityProbe.flag = true;
    const convChain = makeConvChain(null);
    mockSvc.from = vi.fn()
      .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
      .mockReturnValueOnce(convChain);
    const res = makeRes();
    await handler(makeReq({
      body: {
        ...HAPPY_BODY,
        company_id: FAKE_COMPANY_ID,
        to: '5500000000000',
        assigned_to: OTHER_USER_ID,
      },
    }), res);

    expect(res._status).toBe(404);
    expect(convChain.eq).toHaveBeenCalledWith('company_id', FAKE_COMPANY_ID);
    expect(convChain.eq).toHaveBeenCalledWith('instance_id', FAKE_INSTANCE_ID);
    expect(convChain.eq).toHaveBeenCalledWith('assigned_to', FAKE_USER_ID);
    expect(convChain.eq).not.toHaveBeenCalledWith('assigned_to', OTHER_USER_ID);
    expect(mockSendTextMessage).not.toHaveBeenCalled();
  });

  it('H/I: partner sem atribuição e membership inativa não consultam conversa', async () => {
    mockValidateMetaCaller.mockResolvedValue({
      ok: false,
      status: 403,
      error: 'Acesso negado a esta empresa',
    });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(403);
    expect(res._body).toEqual({ error: 'Acesso negado a esta empresa' });
    expect(mockSvc.from).not.toHaveBeenCalled();
    expect(mockSendTextMessage).not.toHaveBeenCalled();
  });

  it('J: role desconhecido é negado antes da instância', async () => {
    mockValidateMetaCaller.mockResolvedValue({
      ok: true,
      userId: FAKE_USER_ID,
      companyId: FAKE_COMPANY_ID,
      role: 'auditor',
      accessPath: 'direct',
    });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(403);
    expect(res._body).toEqual({ error: 'Acesso negado' });
    expect(mockSvc.from).not.toHaveBeenCalled();
  });

  it('K: falha de leitura da flag não abre envio', async () => {
    asSeller();
    visibilityProbe.flagError = { message: 'flag down' };
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(503);
    expect(res._body).toEqual({ error: 'internal_error' });
    expect(JSON.stringify(res._body)).not.toContain('flag down');
    expect(mockSvc.from).not.toHaveBeenCalled();
    expect(mockSendTextMessage).not.toHaveBeenCalled();
  });

  it('L: falha de banco permanece 500', async () => {
    asSeller();
    visibilityProbe.flag = true;
    mockSvc.from = vi.fn()
      .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
      .mockReturnValueOnce(makeConvChain(null, { message: 'connection lost' }));
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(500);
    expect(res._body).toEqual({ error: 'internal_error' });
    expect(JSON.stringify(res._body)).not.toContain('connection lost');
    expect(mockSendTextMessage).not.toHaveBeenCalled();
  });

  it('R: texto fora da janela continua bloqueado para o seller restrito', async () => {
    asSeller();
    visibilityProbe.flag = true;
    queueSend(ownConversation(), makeWindowChain({
      data: { provider_timestamp: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() },
    }));
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(409);
    expect(res._body).toEqual({ error: 'customer_service_window_closed' });
    expect(mockSendTextMessage).not.toHaveBeenCalled();
    expect(mockDecryptMetaToken).not.toHaveBeenCalled();
  });

  it('V/W: transferência e desativação são reavaliadas na requisição seguinte', async () => {
    asSeller();
    visibilityProbe.flag = true;
    queueSend(ownConversation());
    const opened = makeRes();
    await handler(makeReq(), opened);
    expect(opened._status).toBe(200);

    const transferred = makeConvChain(null);
    mockSvc.from = vi.fn()
      .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
      .mockReturnValueOnce(transferred);
    const moved = makeRes();
    await handler(makeReq(), moved);
    expect(moved._status).toBe(404);
    expect(transferred.eq).toHaveBeenCalledWith('assigned_to', FAKE_USER_ID);

    mockValidateMetaCaller.mockResolvedValue({
      ok: false,
      status: 403,
      error: 'Acesso negado a esta empresa',
    });
    const callsBefore = mockSvc.from.mock.calls.length;
    const disabled = makeRes();
    await handler(makeReq(), disabled);
    expect(disabled._status).toBe(403);
    expect(mockSvc.from.mock.calls).toHaveLength(callsBefore);
  });

  it('AD: revogação depois da janela impede credencial e Graph', async () => {
    asSeller();
    visibilityProbe.flag = true;
    const convChain = queueSend(ownConversation());
    const credChain = makeCredChain(FAKE_CRED);
    visibilityProbe.revalidateChain = makeConvChain(null);
    mockSvc.from = vi.fn()
      .mockReturnValueOnce(makeInstChain(FAKE_INSTANCE))
      .mockReturnValueOnce(convChain)
      .mockReturnValueOnce(openWindowChain())
      .mockReturnValueOnce(credChain);
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(404);
    expect(res._body).toEqual({ error: 'conversation_not_found' });
    expect(credChain.maybeSingle).not.toHaveBeenCalled();
    expect(mockSendTextMessage).not.toHaveBeenCalled();
  });
});
