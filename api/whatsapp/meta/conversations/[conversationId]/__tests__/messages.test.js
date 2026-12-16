// =============================================================================
// messages.test.js
//
// Testes unitários para GET /api/whatsapp/meta/conversations/:conversationId/messages
// Todos os testes usam mocks — sem banco, rede ou valores reais.
//
// COBERTURA:
//   MSG-01 … MSG-02  Happy path / lista vazia
//   MSG-03 … MSG-05  Erros de params obrigatórios
//   MSG-06          Limit adversarial (table-driven)
//   MSG-07          Limit clamp > 100
//   MSG-08 … MSG-10 Auth / RBAC
//   MSG-11 … MSG-13 Conversation lookup (inexistente / cross-tenant / archived)
//   MSG-14 … MSG-15 Erros de DB
//   MSG-16          SELECT público (campos esperados, campos proibidos, sem *)
//   MSG-17          Query usa auth.companyId (não req.query.company_id)
//   MSG-18          conversation_id vem do DB (não do caller)
//   MSG-19          instance_id vem do DB (não do caller)
//   MSG-20          Ordenação DESC + limit corretos
//   MSG-21          Resposta invertida: DB newest→oldest → API oldest→newest
// =============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Mocks (vi.hoisted garante disponibilidade antes do hoist de vi.mock)
// =============================================================================

const {
  mockValidateMetaCaller,
  mockSvc,
  mockSignMetaInboundAudioGetUrl,
  mockGetSignedUrl,
  mockS3Client,
} = vi.hoisted(() => ({
  mockValidateMetaCaller:            vi.fn(),
  mockSvc:                           { from: vi.fn(), rpc: vi.fn() },
  mockSignMetaInboundAudioGetUrl:    vi.fn(),
  mockGetSignedUrl:                  vi.fn(),
  mockS3Client:                      vi.fn(function MockS3Client(config) {
    this.config = config;
    this.send = vi.fn();
  }),
}));

vi.mock('../../../../../lib/meta-whatsapp/validateMetaCaller.js', () => ({
  validateMetaCaller: (...args) => mockValidateMetaCaller(...args),
  META_VIEW_ROLES:    ['super_admin', 'system_admin', 'partner', 'admin', 'manager', 'seller'],
}));

vi.mock('../../../../../lib/automation/supabaseAdmin.js', () => ({
  getSupabaseAdmin: vi.fn(() => mockSvc),
}));

vi.mock('../../../../../lib/meta-whatsapp/awsUpload.js', () => ({
  SIGNED_URL_TTL_SECONDS: 300,
  signMetaInboundAudioGetUrl: (...args) => mockSignMetaInboundAudioGetUrl(...args),
}));

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: (...args) => mockGetSignedUrl(...args),
}));

vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: mockS3Client,
  GetObjectCommand: vi.fn(function MockGetObjectCommand(input) {
    this.input = input;
  }),
}));

import handler from '../messages.js';

// =============================================================================
// Fixtures — todos fictícios, nunca reais
// =============================================================================

const FAKE_COMPANY_ID      = 'aaaa0000-0000-0000-0000-000000000001';
const FAKE_CONV_ID         = 'bbbb0000-0000-0000-0000-000000000002';
const FAKE_INSTANCE_ID     = 'cccc0000-0000-0000-0000-000000000003';
const FAKE_MSG_ID_A        = 'dddd0000-0000-0000-0000-000000000004';
const FAKE_MSG_ID_B        = 'eeee0000-0000-0000-0000-000000000005';
const FAKE_MSG_ID_C        = 'ffff0000-0000-0000-0000-000000000006';

const FAKE_AUTH_OK = {
  ok:         true,
  companyId:  FAKE_COMPANY_ID,
  userId:     'eeee0000-0000-0000-0000-000000000007',
  role:       'admin',
  accessPath: 'direct',
};

// Conversa retornada pelo DB (apenas campos do SELECT: id, instance_id)
const FAKE_CONV_DB = {
  id:          FAKE_CONV_ID,
  instance_id: FAKE_INSTANCE_ID,
  company_id:  FAKE_COMPANY_ID,
  assigned_to: null,
};

// Mensagens fictícias — DB retorna DESC (mais recente primeiro).
// Não incluem media_asset_id → handler trata como null → media:null no DTO.
const FAKE_MSG_NEWEST = {
  id:                 FAKE_MSG_ID_C,
  conversation_id:    FAKE_CONV_ID,
  instance_id:        FAKE_INSTANCE_ID,
  direction:          'inbound',
  message_type:       'text',
  body:               'Mensagem mais recente',
  provider_timestamp: '2026-09-21T14:00:00.000Z',
  created_at:         '2026-09-21T14:00:00.000Z',
};

const FAKE_MSG_MIDDLE = {
  id:                 FAKE_MSG_ID_B,
  conversation_id:    FAKE_CONV_ID,
  instance_id:        FAKE_INSTANCE_ID,
  direction:          'inbound',
  message_type:       'text',
  body:               'Mensagem do meio',
  provider_timestamp: '2026-09-21T13:30:00.000Z',
  created_at:         '2026-09-21T13:30:00.000Z',
};

const FAKE_MSG_OLDEST = {
  id:                 FAKE_MSG_ID_A,
  conversation_id:    FAKE_CONV_ID,
  instance_id:        FAKE_INSTANCE_ID,
  direction:          'inbound',
  message_type:       'text',
  body:               'Mensagem mais antiga',
  provider_timestamp: '2026-09-21T13:00:00.000Z',
  created_at:         '2026-09-21T13:00:00.000Z',
};

// Shape esperado no DTO final — media:null, template_buttons:null, delivery_status:null (inbound).
const REPLY_DEFAULTS = {
  reply_to: null,
  reply_unavailable: false,
  reactions: [],
  my_reaction: null,
};
const FAKE_MSG_NEWEST_DTO = { ...FAKE_MSG_NEWEST, media: null, template_buttons: null, delivery_status: null, ...REPLY_DEFAULTS };
const FAKE_MSG_MIDDLE_DTO = { ...FAKE_MSG_MIDDLE, media: null, template_buttons: null, delivery_status: null, ...REPLY_DEFAULTS };
const FAKE_MSG_OLDEST_DTO = { ...FAKE_MSG_OLDEST, media: null, template_buttons: null, delivery_status: null, ...REPLY_DEFAULTS };
const FAKE_MSGS_DESC_DTO  = [FAKE_MSG_NEWEST_DTO, FAKE_MSG_MIDDLE_DTO, FAKE_MSG_OLDEST_DTO];
const FAKE_MSGS_ASC_DTO   = [FAKE_MSG_OLDEST_DTO, FAKE_MSG_MIDDLE_DTO, FAKE_MSG_NEWEST_DTO];

// Ordem que o DB retorna (DESC): newest → oldest
const FAKE_MSGS_DESC = [FAKE_MSG_NEWEST, FAKE_MSG_MIDDLE, FAKE_MSG_OLDEST];
// Ordem que o handler deve retornar (após reverse): oldest → newest
const FAKE_MSGS_ASC  = [FAKE_MSG_OLDEST, FAKE_MSG_MIDDLE, FAKE_MSG_NEWEST];

// =============================================================================
// Factories / helpers
// =============================================================================

/** Request GET mínimo. */
function makeReq({
  method         = 'GET',
  company_id     = FAKE_COMPANY_ID,
  conversationId = FAKE_CONV_ID,
  limit,
  media,
  headers        = { authorization: 'Bearer fake_token_for_tests' },
} = {}) {
  const query = { company_id, conversationId };
  if (limit !== undefined) query.limit = limit;
  if (media !== undefined) query.media = media;
  return { method, headers, query };
}

/** Res mock com captura de status e body. */
function makeRes() {
  return {
    _status: null,
    _body:   null,
    status(code)  { this._status = code; return this; },
    json(body)    { this._body = body;   return this; },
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

/**
 * Chain para meta_messages:
 * select().eq().eq().eq().order().order().limit()
 */
function makeMsgChain(data, error = null) {
  return {
    select: vi.fn().mockReturnThis(),
    eq:     vi.fn().mockReturnThis(),
    order:  vi.fn().mockReturnThis(),
    limit:  vi.fn().mockResolvedValue({ data, error }),
  };
}

/**
 * Chain para company_media_library (resolução de assets de mídia):
 * select().eq().in()
 */
function makeAssetChain(data, error = null) {
  return {
    select: vi.fn().mockReturnThis(),
    eq:     vi.fn().mockReturnThis(),
    in:     vi.fn().mockResolvedValue({ data, error }),
  };
}

/**
 * Chain para meta_whatsapp_messages (tracking de entrega):
 * select().eq().eq().in() — mesma forma do asset chain.
 */
function makeTrackingChain(data, error = null) {
  return makeAssetChain(data, error);
}

const FAKE_WAMID_A = 'wamid.FAKE_TRACKING_A';
const FAKE_WAMID_B = 'wamid.FAKE_TRACKING_B';

function makeOutboundDbMsg(id, wamid, overrides = {}) {
  return {
    id,
    conversation_id:    FAKE_CONV_ID,
    instance_id:        FAKE_INSTANCE_ID,
    direction:          'outbound',
    message_type:       'text',
    body:               'Mensagem outbound',
    provider_timestamp: '2026-09-21T14:00:00.000Z',
    created_at:         '2026-09-21T14:00:00.000Z',
    meta_message_id:    wamid,
    ...overrides,
  };
}

// =============================================================================
// Setup padrão
// =============================================================================

const FAKE_AUDIO_OBJECT_ID = 'c3d4e5f6-a7b8-9012-cdef-123456789012';
const FAKE_AWS_AUDIO_KEY =
  `clientes/${FAKE_COMPANY_ID}/meta-inbound/${FAKE_AUDIO_OBJECT_ID}/inbound.ogg`;
const FAKE_OPERATION_ID = '11111111-1111-4111-8111-111111111111';
const FAKE_OUTBOUND_AUDIO_KEY =
  `clientes/${FAKE_COMPANY_ID}/meta-outbound/${FAKE_OPERATION_ID}/audio.m4a`;
const FAKE_SIGNED_AUDIO_URL =
  'https://s3.example.test/get?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=fakesignature3600';

const FAKE_AWS_CREDS = {
  access_key_id:     'AKIATESTFAKE',
  secret_access_key: 'secret-test-fixture',
  region:            'sa-east-1',
  bucket:            'lovoo-tenant-bucket',
};

let visibilityFlag = false;
let visibilityError = null;
const queuedFrom = [];

function makeFlagChain() {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({
      data: visibilityError ? null : { chat_visibility_by_assigned_to: visibilityFlag },
      error: visibilityError,
    }),
  };
}

function installFromRouter() {
  queuedFrom.length = 0;
  mockSvc.from.mockImplementation((table) => {
    if (table === 'companies') return makeFlagChain();
    if (table === 'meta_message_reactions') {
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        in: vi.fn().mockReturnThis(),
        not: vi.fn().mockResolvedValue({ data: [], error: null }),
      };
    }
    return queuedFrom.shift();
  });
  mockSvc.from.mockReturnValueOnce = (value) => {
    queuedFrom.push(value);
    return mockSvc.from;
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  visibilityFlag = false;
  visibilityError = null;
  mockValidateMetaCaller.mockResolvedValue(FAKE_AUTH_OK);
  mockSignMetaInboundAudioGetUrl.mockResolvedValue({
    url:       FAKE_SIGNED_AUDIO_URL,
    expiresIn: 3600,
  });
  mockGetSignedUrl.mockResolvedValue(FAKE_SIGNED_AUDIO_URL);
  mockSvc.rpc = vi.fn().mockResolvedValue({ data: [FAKE_AWS_CREDS], error: null });
  installFromRouter();
});

/** Configura happy path: conv lookup OK + messages query OK. */
function setupHappyPath(messages = FAKE_MSGS_DESC) {
  mockSvc.from
    .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
    .mockReturnValueOnce(makeMsgChain(messages));
}

// =============================================================================
// MSG-01 … MSG-02 — Happy path
// =============================================================================

describe('GET messages — happy path', () => {
  it('MSG-01: happy path — retorna mensagens em ordem cronológica (oldest→newest) com media:null', async () => {
    setupHappyPath();
    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    // Deve estar invertido: DB retorna DESC, handler retorna ASC
    // media:null adicionado a todas mensagens sem media_asset_id
    expect(res._body.messages).toEqual(FAKE_MSGS_ASC_DTO);
    expect(res._body.messages[0].body).toBe('Mensagem mais antiga');
    expect(res._body.messages[2].body).toBe('Mensagem mais recente');
    expect(res._body.messages[0].media).toBeNull();
  });

  it('MSG-02: conversa existe sem mensagens → 200 { messages: [] }', async () => {
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    expect(res._body).toEqual({
      messages: [],
      customerServiceWindow: { state: 'unknown', expiresAt: null },
    });
  });
});

// =============================================================================
// MSG-03 … MSG-05 — Params obrigatórios
// =============================================================================

describe('GET messages — params obrigatórios', () => {
  it('MSG-03: método != GET → 405 sem DB', async () => {
    const req = makeReq({ method: 'POST' });
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(405);
    expect(mockSvc.from).not.toHaveBeenCalled();
  });

  it('MSG-04: company_id ausente → 400 sem DB', async () => {
    const req = makeReq();
    delete req.query.company_id;
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(400);
    expect(res._body).toMatchObject({ error: expect.stringContaining('company_id') });
    expect(mockSvc.from).not.toHaveBeenCalled();
  });

  it('MSG-05: conversationId UUID inválido → 400 sem DB', async () => {
    const req = makeReq({ conversationId: 'not-a-valid-uuid' });
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(400);
    expect(res._body).toMatchObject({ error: expect.stringContaining('conversationId') });
    expect(mockSvc.from).not.toHaveBeenCalled();
  });
});

// =============================================================================
// MSG-06 — Limit adversarial (table-driven)
// =============================================================================

describe('GET messages — limit adversarial', () => {
  const INVALID_LIMIT_CASES = [
    { label: 'zero',             value: '0'   },
    { label: 'negativo',         value: '-1'  },
    { label: 'decimal 1.5',      value: '1.5' },
    { label: "não-inteiro 'abc'", value: 'abc' },
    { label: 'whitespace " 50"', value: ' 50' },
    { label: 'string vazia',     value: ''    },
  ];

  it.each(INVALID_LIMIT_CASES)(
    'MSG-06 limit inválido ($label) → 400 sem DB',
    async ({ value }) => {
      const req = makeReq({ limit: value });
      const res = makeRes();
      await handler(req, res);

      expect(res._status).toBe(400);
      expect(res._body).toMatchObject({ error: expect.stringContaining('limit') });
      expect(mockSvc.from).not.toHaveBeenCalled();
    },
  );
});

// =============================================================================
// MSG-07 — Limit clamp
// =============================================================================

describe('GET messages — limit clamp', () => {
  it('MSG-07: limit > 100 → clampado para 100, 200', async () => {
    const convChain = makeConvChain(FAKE_CONV_DB);
    const msgChain  = makeMsgChain([]);
    mockSvc.from
      .mockReturnValueOnce(convChain)
      .mockReturnValueOnce(msgChain);

    const req = makeReq({ limit: '999' });
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    // Confirmar que limit() foi chamado com 100 (clampado — não 999)
    expect(msgChain.limit).toHaveBeenCalledWith(100);
  });
});

// =============================================================================
// MSG-08 … MSG-10 — Auth / RBAC
// =============================================================================

describe('GET messages — auth e RBAC', () => {
  it('MSG-08: sem Bearer → 401, nenhuma query tenant', async () => {
    mockValidateMetaCaller.mockResolvedValue({ ok: false, status: 401, error: 'Autenticação necessária' });

    const req = makeReq({ headers: {} });
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(401);
    expect(res._body).toMatchObject({ error: 'Autenticação necessária' });
    expect(mockSvc.from).not.toHaveBeenCalled();
  });

  it('MSG-09: role insuficiente → 403, sem conversation lookup', async () => {
    mockValidateMetaCaller.mockResolvedValue({ ok: false, status: 403, error: 'Permissão insuficiente para esta operação' });

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(403);
    expect(mockSvc.from).not.toHaveBeenCalled();
  });

  it('MSG-10: feature flag off → 403, sem conversation lookup', async () => {
    mockValidateMetaCaller.mockResolvedValue({ ok: false, status: 403, error: 'Meta WhatsApp não habilitado para esta empresa' });

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(403);
    expect(res._body).toMatchObject({ error: expect.stringContaining('Meta WhatsApp') });
    expect(mockSvc.from).not.toHaveBeenCalled();
  });
});

// =============================================================================
// MSG-11 … MSG-13 — Conversation lookup
// =============================================================================

describe('GET messages — conversation lookup', () => {
  it('MSG-11: conversation inexistente → 404, sem messages query', async () => {
    mockSvc.from.mockReturnValueOnce(makeConvChain(null));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(404);
    expect(mockSvc.from.mock.calls.map((call) => call[0])).toEqual([
      'companies',
      'meta_conversations',
    ]);
  });

  it('MSG-12: conversation cross-tenant → 404 idêntico', async () => {
    // Auth retorna companyId diferente do que teria a conversa
    mockValidateMetaCaller.mockResolvedValue({
      ok:         true,
      companyId:  'ffff0000-0000-0000-0000-000000000099',
      userId:     'eeee0000-0000-0000-0000-000000000007',
      role:       'admin',
      accessPath: 'direct',
    });
    // DB retorna null porque company_id = auth.companyId não bate
    mockSvc.from.mockReturnValueOnce(makeConvChain(null));

    const req = makeReq(); // req.query.company_id = FAKE_COMPANY_ID (diferente)
    const res = makeRes();
    await handler(req, res);

    // Resposta 404 — idêntica à conversa inexistente
    expect(res._status).toBe(404);
    expect(mockSvc.from.mock.calls.map((call) => call[0])).toEqual([
      'companies',
      'meta_conversations',
    ]);
  });

  it('MSG-13: conversation archived → 404 idêntico', async () => {
    const convChain = makeConvChain(null);
    mockSvc.from.mockReturnValueOnce(convChain);

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(404);
    // Verificar que o filtro status='active' foi aplicado
    const statusCall = convChain.eq.mock.calls.find(c => c[0] === 'status');
    expect(statusCall).toBeDefined();
    expect(statusCall[1]).toBe('active');
  });
});

// =============================================================================
// MSG-14 … MSG-15 — Erros de DB
// =============================================================================

describe('GET messages — erros de DB', () => {
  it('MSG-14: DB error no conversation lookup → 500 internal_error', async () => {
    mockSvc.from.mockReturnValueOnce(makeConvChain(null, { message: 'db connection error' }));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(500);
    expect(res._body).toMatchObject({ error: 'internal_error' });
    // Erro bruto do Supabase não deve estar na resposta
    expect(JSON.stringify(res._body)).not.toContain('db connection error');
  });

  it('MSG-15: DB error na messages query → 500 internal_error', async () => {
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain(null, { message: 'query timeout' }));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(500);
    expect(res._body).toMatchObject({ error: 'internal_error' });
    expect(JSON.stringify(res._body)).not.toContain('query timeout');
  });
});

// =============================================================================
// MSG-16 — SELECT público
// =============================================================================

describe('GET messages — SELECT público', () => {
  it('MSG-16: select de messages — campos esperados presentes, proibidos ausentes, sem *', async () => {
    const msgChain = makeMsgChain([FAKE_MSG_OLDEST]);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(msgChain);

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);

    // Verificar diretamente a string passada a .select() na messages query
    expect(msgChain.select).toHaveBeenCalledTimes(1);
    const selectArg = msgChain.select.mock.calls[0][0];

    // Campos esperados (inclui template metadata, media_asset_id interno e
    // meta_message_id interno para correlacionar tracking — nunca no DTO)
    const EXPECTED = ['id', 'conversation_id', 'instance_id', 'direction',
                      'message_type', 'body', 'provider_timestamp', 'created_at',
                      'template_name', 'template_language',
                      'media_asset_id',
                      'meta_message_id'];
    for (const field of EXPECTED) {
      expect(selectArg).toContain(field);
    }

    // Campos proibidos no SELECT (confidenciais / nunca expostos)
    expect(selectArg).not.toContain('company_id');
    expect(selectArg).not.toContain('updated_at');
    // Sem SELECT *
    expect(selectArg).not.toBe('*');
    expect(selectArg).not.toContain('*');

    // DTO público: wamid, error_code e meta_message_id nunca expostos
    const dto = res._body.messages[0];
    expect(dto).not.toHaveProperty('meta_message_id');
    expect(dto).not.toHaveProperty('wamid');
    expect(dto).not.toHaveProperty('error_code');
    expect(dto).toHaveProperty('delivery_status', null);
    expect(JSON.stringify(res._body)).not.toContain('"meta_message_id"');
    expect(JSON.stringify(res._body)).not.toContain('"wamid"');
    expect(JSON.stringify(res._body)).not.toContain('"error_code"');
  });
});

// =============================================================================
// MSG-17 — Query usa auth.companyId (não req.query.company_id)
// =============================================================================

describe('GET messages — auth.companyId na query', () => {
  it('MSG-17: messages query usa auth.companyId — nunca req.query.company_id', async () => {
    const CHILD_COMPANY_ID = 'cccc0000-0000-0000-0000-000000000099';
    mockValidateMetaCaller.mockResolvedValue({
      ok:         true,
      companyId:  CHILD_COMPANY_ID,
      userId:     'eeee0000-0000-0000-0000-000000000007',
      role:       'super_admin',
      accessPath: 'parent',
    });

    const convChain = makeConvChain({
      id: FAKE_CONV_ID,
      instance_id: FAKE_INSTANCE_ID,
      company_id: CHILD_COMPANY_ID,
    });
    const msgChain  = makeMsgChain([]);
    mockSvc.from
      .mockReturnValueOnce(convChain)
      .mockReturnValueOnce(msgChain);

    // req.query.company_id = FAKE_COMPANY_ID (diferente de CHILD_COMPANY_ID)
    const req = makeReq({ company_id: FAKE_COMPANY_ID });
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);

    // Confirmar que eq('company_id', CHILD_COMPANY_ID) foi chamado na messages query
    const msgEqCalls = msgChain.eq.mock.calls;
    const companyCall = msgEqCalls.find(c => c[0] === 'company_id');
    expect(companyCall).toBeDefined();
    expect(companyCall[1]).toBe(CHILD_COMPANY_ID);

    // Garantir que req.query.company_id (FAKE_COMPANY_ID) NÃO foi usado
    const wrongCall = msgEqCalls.find(c => c[0] === 'company_id' && c[1] === FAKE_COMPANY_ID);
    expect(wrongCall).toBeUndefined();
  });
});

// =============================================================================
// MSG-18 … MSG-19 — conversation_id e instance_id vêm do DB
// =============================================================================

describe('GET messages — IDs vêm do DB, não do caller', () => {
  it('MSG-18: conversation_id na query de messages vem do objeto DB', async () => {
    // O DB retorna um conversation_id específico
    const convChain  = makeConvChain({
      id: FAKE_CONV_ID,
      instance_id: FAKE_INSTANCE_ID,
      company_id: FAKE_COMPANY_ID,
    });
    const msgChain   = makeMsgChain([]);
    mockSvc.from
      .mockReturnValueOnce(convChain)
      .mockReturnValueOnce(msgChain);

    // req.query.conversationId é diferente do que o DB retorna como 'id'
    // (em cenário real seriam iguais, mas testamos que o código usa conversation.id)
    const req = makeReq({ conversationId: FAKE_CONV_ID });
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);

    // Confirmar que eq('conversation_id', DB_CONV_ID) foi chamado na messages query
    const eqCalls = msgChain.eq.mock.calls;
    const convIdCall = eqCalls.find(c => c[0] === 'conversation_id');
    expect(convIdCall).toBeDefined();
    expect(convIdCall[1]).toBe(FAKE_CONV_ID);
  });

  it('MSG-19: instance_id na query de messages vem do objeto DB', async () => {
    // O DB retorna um instance_id específico
    const DB_INST_ID = 'db-inst00-0000-0000-0000-000000000002';
    const convChain  = makeConvChain({
      id: FAKE_CONV_ID,
      instance_id: DB_INST_ID,
      company_id: FAKE_COMPANY_ID,
    });
    const msgChain   = makeMsgChain([]);
    mockSvc.from
      .mockReturnValueOnce(convChain)
      .mockReturnValueOnce(msgChain);

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);

    // Confirmar que eq('instance_id', DB_INST_ID) foi chamado na messages query
    const eqCalls = msgChain.eq.mock.calls;
    const instIdCall = eqCalls.find(c => c[0] === 'instance_id');
    expect(instIdCall).toBeDefined();
    expect(instIdCall[1]).toBe(DB_INST_ID);
  });
});

// =============================================================================
// MSG-20 — Ordenação correta
// =============================================================================

describe('GET messages — ordenação', () => {
  it('MSG-20: order() chamado com provider_timestamp DESC, created_at DESC e limit correto', async () => {
    const msgChain = makeMsgChain([]);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(msgChain);

    const req = makeReq({ limit: '25' });
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);

    // Verificar as duas chamadas a .order()
    const orderCalls = msgChain.order.mock.calls;
    expect(orderCalls).toHaveLength(2);

    // 1ª chamada: provider_timestamp DESC NULLS LAST
    expect(orderCalls[0][0]).toBe('provider_timestamp');
    expect(orderCalls[0][1]).toMatchObject({ ascending: false, nullsFirst: false });

    // 2ª chamada: created_at DESC (tiebreaker)
    expect(orderCalls[1][0]).toBe('created_at');
    expect(orderCalls[1][1]).toMatchObject({ ascending: false });

    // limit com valor fornecido (25, dentro do máximo)
    expect(msgChain.limit).toHaveBeenCalledWith(25);
  });
});

// =============================================================================
// MSG-21 — Resposta invertida
// =============================================================================

describe('GET messages — reverse', () => {
  it('MSG-21: DB retorna DESC (newest→oldest), API retorna ASC (oldest→newest) — media:null preservado', async () => {
    // Mock retorna as mensagens como o DB faria: newest primeiro
    setupHappyPath(FAKE_MSGS_DESC);

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);

    const msgs = res._body.messages;
    expect(msgs).toHaveLength(3);

    // Deve estar em ordem cronológica após reverse
    expect(msgs[0].id).toBe(FAKE_MSG_ID_A); // mais antiga
    expect(msgs[1].id).toBe(FAKE_MSG_ID_B); // meio
    expect(msgs[2].id).toBe(FAKE_MSG_ID_C); // mais recente

    // Confirmar timestamps crescentes
    expect(msgs[0].provider_timestamp < msgs[1].provider_timestamp).toBe(true);
    expect(msgs[1].provider_timestamp < msgs[2].provider_timestamp).toBe(true);

    // media:null em todas as mensagens (sem media_asset_id no DB mock)
    for (const msg of msgs) {
      expect(msg.media).toBeNull();
      expect(msg).not.toHaveProperty('media_asset_id');
    }
  });
});

// =============================================================================
// MSG-22 — Template metadata: template_name e template_language no SELECT
// =============================================================================

describe('GET messages — template metadata (MVP4A.4)', () => {
  /** Mensagem de texto: template_name/language são null — campo presente no shape.
   *  Sem media_asset_id → media:null no DTO. */
  const FAKE_MSG_TEXT = {
    id:                 'msg-text-0001-0000-0000-000000000001',
    conversation_id:    FAKE_CONV_ID,
    instance_id:        FAKE_INSTANCE_ID,
    direction:          'inbound',
    message_type:       'text',
    body:               'Olá, mundo',
    provider_timestamp: '2026-09-22T10:00:00.000Z',
    created_at:         '2026-09-22T10:00:00.000Z',
    template_name:      null,
    template_language:  null,
  };

  /** Mensagem de template textual: ambos os campos preenchidos; sem mídia. */
  const FAKE_MSG_TEMPLATE = {
    id:                 'msg-tmpl-0001-0000-0000-000000000002',
    conversation_id:    FAKE_CONV_ID,
    instance_id:        FAKE_INSTANCE_ID,
    direction:          'outbound',
    message_type:       'template',
    body:               'Olá, João! Seu código é 12345.',
    provider_timestamp: '2026-09-22T10:01:00.000Z',
    created_at:         '2026-09-22T10:01:00.000Z',
    template_name:      'hello_world',
    template_language:  'pt_BR',
  };

  it('MSG-22a: SELECT inclui template_name e template_language na query de messages', async () => {
    const msgChain = makeMsgChain([FAKE_MSG_TEXT]);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(msgChain);

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);

    const selectArg = msgChain.select.mock.calls[0][0];
    expect(selectArg).toContain('template_name');
    expect(selectArg).toContain('template_language');
    expect(selectArg).toContain('template_buttons');
  });

  it('MSG-22b: mensagem de texto — template_name e template_language preservados como null', async () => {
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([FAKE_MSG_TEXT]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    const msg = res._body.messages[0];
    expect(msg.message_type).toBe('text');
    expect(msg.template_name).toBeNull();
    expect(msg.template_language).toBeNull();
  });

  it('MSG-22c: mensagem template — retorna message_type=template, body, template_name e template_language preenchidos', async () => {
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([FAKE_MSG_TEMPLATE]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    const msgs = res._body.messages;
    expect(msgs).toHaveLength(1);

    const msg = msgs[0];
    expect(msg.message_type).toBe('template');
    expect(msg.body).toBe('Olá, João! Seu código é 12345.');
    expect(msg.template_name).toBe('hello_world');
    expect(msg.template_language).toBe('pt_BR');
    expect(msg.template_buttons).toBeNull();
  });

  it('MSG-22d: template message NÃO expõe company_id mesmo com campos de template presentes', async () => {
    const msgChain = makeMsgChain([FAKE_MSG_TEMPLATE]);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(msgChain);

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    const selectArg = msgChain.select.mock.calls[0][0];
    // template_name/language presentes, mas company_id continua ausente do SELECT
    expect(selectArg).toContain('template_name');
    expect(selectArg).not.toContain('company_id');
    // meta_message_id é interno no SELECT; nunca no DTO
    expect(selectArg).toContain('meta_message_id');
    expect(res._body.messages[0]).not.toHaveProperty('meta_message_id');
    expect(res._body.messages[0].delivery_status).toBeNull();
  });
});

// =============================================================================
// B-01..12 — MVP4B.6C: Media resolution (batched, tenant-safe)
// =============================================================================

const FAKE_ASSET_ID_1    = 'aaaa1111-0000-0000-0000-000000000001';
const FAKE_ASSET_ID_2    = 'aaaa2222-0000-0000-0000-000000000002';
const FAKE_ASSET_ID_3    = 'aaaa3333-0000-0000-0000-000000000003';
const OTHER_COMPANY_ID   = 'ffff0000-0000-0000-0000-000000000099';

/** Mensagem de template com media_asset_id */
function makeMsgWithAsset(id, assetId, overrides = {}) {
  return {
    id,
    conversation_id:    FAKE_CONV_ID,
    instance_id:        FAKE_INSTANCE_ID,
    direction:          'outbound',
    message_type:       'template',
    body:               'Corpo do template',
    provider_timestamp: '2026-09-23T18:00:00.000Z',
    created_at:         '2026-09-23T18:00:00.000Z',
    template_name:      'lovoo_e2e_image',
    template_language:  'en',
    media_asset_id:     assetId,
    ...overrides,
  };
}

/** Asset fictício da company_media_library */
function makeAsset(id, fileType = 'image', overrides = {}) {
  return {
    id,
    preview_url:       `https://storage.example.com/${id}.jpg`,
    original_filename: `arquivo-${id}.jpg`,
    mime_type:         fileType === 'image' ? 'image/jpeg'
                     : fileType === 'video' ? 'video/mp4'
                     : 'application/pdf',
    file_type:         fileType,
    file_size:         134750,
    ...overrides,
  };
}

describe('GET messages — MVP4B.6C media resolution (batched, tenant-safe)', () => {

  it('B-01: mensagens sem media_asset_id → nenhuma query company_media_library; media:null', async () => {
    // DB retorna mensagens sem media_asset_id
    setupHappyPath(FAKE_MSGS_DESC);

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    // companies + meta_conversations + meta_messages + janela
    // Nenhuma chamada para company_media_library
    expect(mockSvc.from).toHaveBeenCalledTimes(4);
    for (const msg of res._body.messages) {
      expect(msg.media).toBeNull();
    }
  });

  it('B-02: template IMAGE same-company → media{type,url,filename,mime_type,file_size}', async () => {
    const dbMsg  = makeMsgWithAsset('msg-img-001', FAKE_ASSET_ID_1);
    const asset  = makeAsset(FAKE_ASSET_ID_1, 'image');

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([asset]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    expect(res._body.messages).toHaveLength(1);

    const media = res._body.messages[0].media;
    expect(media).not.toBeNull();
    expect(media.type).toBe('image');
    expect(media.url).toBe(asset.preview_url);
    expect(media.filename).toBe(asset.original_filename);
    expect(media.mime_type).toBe('image/jpeg');
    expect(media.file_size).toBe(134750);
  });

  it('B-03: template VIDEO same-company → media.type=video', async () => {
    const dbMsg = makeMsgWithAsset('msg-vid-001', FAKE_ASSET_ID_1);
    const asset = makeAsset(FAKE_ASSET_ID_1, 'video', { mime_type: 'video/mp4' });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([asset]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    const media = res._body.messages[0].media;
    expect(media.type).toBe('video');
    expect(media.mime_type).toBe('video/mp4');
  });

  it('B-04: template DOCUMENT same-company → media.type=document', async () => {
    const dbMsg = makeMsgWithAsset('msg-doc-001', FAKE_ASSET_ID_1);
    const asset = makeAsset(FAKE_ASSET_ID_1, 'document', { mime_type: 'application/pdf' });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([asset]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    const media = res._body.messages[0].media;
    expect(media.type).toBe('document');
  });

  it('B-05: múltiplas mensagens com mesmo asset → deduplicação; asset query batched', async () => {
    // 2 mensagens apontando para o mesmo asset
    const msg1  = makeMsgWithAsset('msg-dup-001', FAKE_ASSET_ID_1);
    const msg2  = makeMsgWithAsset('msg-dup-002', FAKE_ASSET_ID_1);
    const asset = makeAsset(FAKE_ASSET_ID_1, 'image');

    const assetChain = makeAssetChain([asset]);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([msg1, msg2]))
      .mockReturnValueOnce(assetChain);

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    // Apenas 1 chamada para company_media_library (deduplicado)
    expect(mockSvc.from).toHaveBeenCalledTimes(5);
    expect(assetChain.in).toHaveBeenCalledTimes(1);

    const ids = assetChain.in.mock.calls[0][1];
    // Deduplicado: somente 1 ID único
    expect(ids).toHaveLength(1);
    expect(ids[0]).toBe(FAKE_ASSET_ID_1);

    // Ambas mensagens recebem a mídia
    expect(res._body.messages[0].media.type).toBe('image');
    expect(res._body.messages[1].media.type).toBe('image');
  });

  it('B-06: múltiplos assets distintos → UMA query de assets (não N+1)', async () => {
    const msg1   = makeMsgWithAsset('msg-multi-001', FAKE_ASSET_ID_1);
    const msg2   = makeMsgWithAsset('msg-multi-002', FAKE_ASSET_ID_2);
    const msg3   = makeMsgWithAsset('msg-multi-003', FAKE_ASSET_ID_3);
    const asset1 = makeAsset(FAKE_ASSET_ID_1, 'image');
    const asset2 = makeAsset(FAKE_ASSET_ID_2, 'video', { mime_type: 'video/mp4' });
    const asset3 = makeAsset(FAKE_ASSET_ID_3, 'document', { mime_type: 'application/pdf' });

    const assetChain = makeAssetChain([asset1, asset2, asset3]);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([msg1, msg2, msg3]))
      .mockReturnValueOnce(assetChain);

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    // UMA única chamada para company_media_library — não N+1
    expect(mockSvc.from).toHaveBeenCalledTimes(5);
    expect(assetChain.in).toHaveBeenCalledTimes(1);

    const ids = assetChain.in.mock.calls[0][1];
    expect(ids).toHaveLength(3);

    // Cada mensagem recebe mídia (independente da ordem após reverse)
    const msgs = res._body.messages;
    const mediaTypes = msgs.map(m => m.media?.type).sort();
    expect(mediaTypes).toEqual(['document', 'image', 'video']);
  });

  it('B-07: asset ID inexistente → media:null (fail-closed)', async () => {
    const dbMsg = makeMsgWithAsset('msg-missing-001', FAKE_ASSET_ID_1);

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([])); // asset não encontrado

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media).toBeNull();
  });

  it('B-08: asset de outro company nunca resolvido → media:null; boundary tenant explícita', async () => {
    const dbMsg = makeMsgWithAsset('msg-xten-001', FAKE_ASSET_ID_1);
    const assetChain = makeAssetChain([]); // DB retorna vazio porque company_id não bate

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(assetChain);

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media).toBeNull();

    // Confirmar que o filtro de company_id foi aplicado na query de assets
    const eqCalls = assetChain.eq.mock.calls;
    const companyCall = eqCalls.find(c => c[0] === 'company_id');
    expect(companyCall).toBeDefined();
    expect(companyCall[1]).toBe(FAKE_COMPANY_ID); // auth.companyId, não do caller
  });

  it('B-09: message_type=template + asset file_type=audio → media:null (audio só com message_type=audio)', async () => {
    const dbMsg = makeMsgWithAsset('msg-audio-001', FAKE_ASSET_ID_1);
    const asset = makeAsset(FAKE_ASSET_ID_1, 'audio', { mime_type: 'audio/mpeg', file_type: 'audio' });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([asset]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    // Isolamento: AUDIO não é anexado a template/image/video/document
    expect(res._body.messages[0].media).toBeNull();
  });

  it('B-10: asset query error → 500 internal_error (consistente com padrão do endpoint)', async () => {
    const dbMsg = makeMsgWithAsset('msg-err-001', FAKE_ASSET_ID_1);

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain(null, { message: 'db timeout on assets' }));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(500);
    expect(res._body).toMatchObject({ error: 'internal_error' });
    // Erro real nunca exposto
    expect(JSON.stringify(res._body)).not.toContain('db timeout on assets');
  });

  it('B-11: response não contém campos proibidos (s3_key, company_id do asset, media_asset_id)', async () => {
    const dbMsg  = makeMsgWithAsset('msg-sec-001', FAKE_ASSET_ID_1);
    const assetWithS3Key = {
      ...makeAsset(FAKE_ASSET_ID_1, 'image'),
      s3_key:     'private/bucket/key.jpg', // campo confidencial — nunca deve chegar ao DTO
      company_id: FAKE_COMPANY_ID,           // nunca exposto ao frontend
    };

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([assetWithS3Key]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    const responseBody = JSON.stringify(res._body);

    // media_asset_id não deve aparecer no DTO público
    expect(responseBody).not.toContain('media_asset_id');
    // s3_key não deve aparecer (somente preview_url é mapeado)
    expect(responseBody).not.toContain('s3_key');
    expect(responseBody).not.toContain('private/bucket/key.jpg');
    // company_id do asset nunca no DTO
    // (FAKE_COMPANY_ID pode aparecer em outros contextos, mas media não expõe)
    const msg = res._body.messages[0];
    expect(msg.media).not.toHaveProperty('company_id');
    expect(msg.media).not.toHaveProperty('s3_key');
    expect(msg.media).not.toHaveProperty('id'); // ID do asset não exposto
  });

  // ── D-04 — INBOUND-DOC-D: DTO para message_type='document' inbound ────────
  it('D-04 | message_type=document inbound + media_asset_id → DTO media correto com todos os campos', async () => {
    // Prova o contrato GET DTO para o cenário real de D e E:
    // meta_messages row com message_type='document' + direction='inbound' + body=null
    // deve resultar em media.type='document' com todos os campos obrigatórios no DTO.
    const FAKE_DOC_ASSET_ID = 'dddd9999-0000-0000-0000-000000000099';
    const inboundDocMsg = makeMsgWithAsset('msg-inb-doc-001', FAKE_DOC_ASSET_ID, {
      direction:     'inbound',
      message_type:  'document',
      body:          null,
      template_name: null,
      template_language: null,
    });
    const docAsset = makeAsset(FAKE_DOC_ASSET_ID, 'document', {
      mime_type:         'application/pdf',
      original_filename: 'contrato-inbound.pdf',
      file_size:         204800,
      preview_url:       'https://storage.example.com/contrato-inbound.pdf',
    });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([inboundDocMsg]))
      .mockReturnValueOnce(makeAssetChain([docAsset]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    expect(res._body.messages).toHaveLength(1);

    const msg = res._body.messages[0];

    // Shape da mensagem
    expect(msg.direction).toBe('inbound');
    expect(msg.message_type).toBe('document');
    expect(msg.body).toBeNull();

    // DTO de mídia presente e completo
    expect(msg.media).not.toBeNull();
    expect(msg.media.type).toBe('document');
    expect(msg.media.mime_type).toBe('application/pdf');
    expect(msg.media.filename).toBe('contrato-inbound.pdf');
    expect(msg.media.file_size).toBe(204800);
    expect(msg.media.url).toBe('https://storage.example.com/contrato-inbound.pdf');

    // media_asset_id nunca exposto no DTO público
    expect(msg).not.toHaveProperty('media_asset_id');
  });

  // ── D-AUD — inbound AUDIO DTO (MVP5.B3.2.C) ────────────────────────────────
  it('D-AUD-01: message_type=audio inbound + asset audio same-company → DTO completo', async () => {
    const inboundAudioMsg = makeMsgWithAsset('msg-inb-aud-001', FAKE_ASSET_ID_1, {
      direction:         'inbound',
      message_type:      'audio',
      body:              null,
      template_name:     null,
      template_language: null,
    });
    const audioAsset = makeAsset(FAKE_ASSET_ID_1, 'audio', {
      mime_type:         'audio/ogg',
      original_filename: 'inbound.ogg',
      file_size:         48000,
      preview_url:       'https://storage.example.com/inbound.ogg',
      file_type:         'audio',
    });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([inboundAudioMsg]))
      .mockReturnValueOnce(makeAssetChain([audioAsset]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    const msg = res._body.messages[0];
    expect(msg.direction).toBe('inbound');
    expect(msg.message_type).toBe('audio');
    expect(msg.body).toBeNull();
    expect(msg.media).toEqual({
      type:      'audio',
      url:       'https://storage.example.com/inbound.ogg',
      filename:  'inbound.ogg',
      mime_type: 'audio/ogg',
      file_size: 48000,
    });
    expect(msg).not.toHaveProperty('media_asset_id');
  });

  it('D-AUD-02: asset de outra empresa → media:null; boundary tenant explícita', async () => {
    const inboundAudioMsg = makeMsgWithAsset('msg-inb-aud-xten', FAKE_ASSET_ID_1, {
      direction:    'inbound',
      message_type: 'audio',
      body:         null,
    });
    const assetChain = makeAssetChain([]);

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([inboundAudioMsg]))
      .mockReturnValueOnce(assetChain);

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media).toBeNull();

    const companyCall = assetChain.eq.mock.calls.find(c => c[0] === 'company_id');
    expect(companyCall).toBeDefined();
    expect(companyCall[1]).toBe(FAKE_COMPANY_ID);
    expect(companyCall[1]).not.toBe(OTHER_COMPANY_ID);
  });

  it('D-AUD-03: asset ausente → media:null (fail-closed)', async () => {
    const inboundAudioMsg = makeMsgWithAsset('msg-inb-aud-miss', FAKE_ASSET_ID_1, {
      direction:    'inbound',
      message_type: 'audio',
      body:         null,
    });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([inboundAudioMsg]))
      .mockReturnValueOnce(makeAssetChain([]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media).toBeNull();
  });

  it('D-AUD-04: message_type=audio + asset.file_type=video → media:null', async () => {
    const inboundAudioMsg = makeMsgWithAsset('msg-inb-aud-mismatch', FAKE_ASSET_ID_1, {
      direction:    'inbound',
      message_type: 'audio',
      body:         null,
    });
    const videoAsset = makeAsset(FAKE_ASSET_ID_1, 'video', { mime_type: 'video/mp4' });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([inboundAudioMsg]))
      .mockReturnValueOnce(makeAssetChain([videoAsset]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media).toBeNull();
  });

  it('D-AUD-05: preview_url null → DTO com url:null; sem URL inventada', async () => {
    const inboundAudioMsg = makeMsgWithAsset('msg-inb-aud-nourl', FAKE_ASSET_ID_1, {
      direction:    'inbound',
      message_type: 'audio',
      body:         null,
    });
    const audioAsset = makeAsset(FAKE_ASSET_ID_1, 'audio', {
      mime_type:         'audio/mpeg',
      original_filename: 'inbound.mp3',
      file_type:         'audio',
      preview_url:       null,
    });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([inboundAudioMsg]))
      .mockReturnValueOnce(makeAssetChain([audioAsset]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    const media = res._body.messages[0].media;
    expect(media).not.toBeNull();
    expect(media.type).toBe('audio');
    expect(media.url).toBeNull();
    expect(JSON.stringify(res._body)).not.toContain('https://');
  });

  it('D-AUD-06: campos internos e sensíveis ausentes do DTO', async () => {
    const inboundAudioMsg = makeMsgWithAsset('msg-inb-aud-sec', FAKE_ASSET_ID_1, {
      direction:    'inbound',
      message_type: 'audio',
      body:         null,
    });
    const assetWithSecrets = {
      ...makeAsset(FAKE_ASSET_ID_1, 'audio', {
        mime_type:         'audio/ogg',
        original_filename: 'inbound.ogg',
        file_type:         'audio',
        preview_url:       'https://storage.example.com/inbound.ogg',
      }),
      s3_key:     'private/bucket/inbound.ogg',
      company_id: FAKE_COMPANY_ID,
    };

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([inboundAudioMsg]))
      .mockReturnValueOnce(makeAssetChain([assetWithSecrets]));

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);
    const responseBody = JSON.stringify(res._body);
    expect(responseBody).not.toContain('media_asset_id');
    expect(responseBody).not.toContain('s3_key');
    expect(responseBody).not.toContain('private/bucket/inbound.ogg');
    expect(res._body.messages[0]).not.toHaveProperty('meta_message_id');
    expect(res._body.messages[0].media).not.toHaveProperty('company_id');
    expect(res._body.messages[0].media).not.toHaveProperty('id');
    expect(responseBody).not.toContain('wamid');
  });

  it('B-12: filtros originais de conversation/company/instance preservados com media resolution', async () => {
    const dbMsg     = makeMsgWithAsset('msg-filt-001', FAKE_ASSET_ID_1);
    const asset     = makeAsset(FAKE_ASSET_ID_1, 'image');
    const convChain = makeConvChain(FAKE_CONV_DB);
    const msgChain  = makeMsgChain([dbMsg]);
    const assetChain = makeAssetChain([asset]);

    mockSvc.from
      .mockReturnValueOnce(convChain)
      .mockReturnValueOnce(msgChain)
      .mockReturnValueOnce(assetChain);

    const req = makeReq();
    const res = makeRes();
    await handler(req, res);

    expect(res._status).toBe(200);

    // Confirmar filtros da messages query preservados
    const msgEqCalls = msgChain.eq.mock.calls;
    expect(msgEqCalls.find(c => c[0] === 'company_id'   && c[1] === FAKE_COMPANY_ID)).toBeDefined();
    expect(msgEqCalls.find(c => c[0] === 'conversation_id')).toBeDefined();
    expect(msgEqCalls.find(c => c[0] === 'instance_id')).toBeDefined();

    // Ordenação preservada
    expect(msgChain.order).toHaveBeenCalledTimes(2);
    expect(msgChain.limit).toHaveBeenCalledWith(50); // LIMIT_DEFAULT=50

    // Asset query tem boundary correta
    const assetEqCalls = assetChain.eq.mock.calls;
    expect(assetEqCalls.find(c => c[0] === 'company_id' && c[1] === FAKE_COMPANY_ID)).toBeDefined();
  });
});

// =============================================================================
// MVP4C.4B — template_buttons sanitizado no GET
// =============================================================================

describe('GET messages — template_buttons snapshot (MVP4C.4B)', () => {
  it('MSG-23a: SELECT inclui template_buttons e nunca company_id/wamid no DTO', async () => {
    const msgChain = makeMsgChain([FAKE_MSG_OLDEST]);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(msgChain);

    const res = makeRes();
    await handler(makeReq(), res);
    const selectArg = msgChain.select.mock.calls[0][0];
    expect(selectArg).toContain('template_buttons');
    expect(selectArg).not.toContain('company_id');
    // meta_message_id é interno no SELECT; wamid nunca no DTO
    expect(selectArg).toContain('meta_message_id');
    expect(res._body.messages[0]).not.toHaveProperty('meta_message_id');
    expect(JSON.stringify(res._body)).not.toContain('"wamid"');
  });

  it('MSG-23b: DB NULL/ausente → DTO null', async () => {
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([{ ...FAKE_MSG_OLDEST, template_buttons: null }]));

    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._body.messages[0].template_buttons).toBeNull();
  });

  it('MSG-23c: QR v1 → array sanitizado sem payload/v', async () => {
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([{
        ...FAKE_MSG_OLDEST,
        message_type: 'template',
        template_buttons: {
          v: 1,
          buttons: [{
            type: 'QUICK_REPLY', index: 0, text: 'Sim',
            extra: 'drop-me',
          }],
        },
      }]));

    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._body.messages[0].template_buttons).toEqual([
      { type: 'QUICK_REPLY', index: 0, text: 'Sim' },
    ]);
    expect(JSON.stringify(res._body.messages[0].template_buttons)).not.toContain('"v"');
    expect(JSON.stringify(res._body)).not.toContain('extra');
  });

  it('MSG-23d: URL v1 → href sanitizado', async () => {
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([{
        ...FAKE_MSG_OLDEST,
        message_type: 'template',
        template_buttons: {
          v: 1,
          buttons: [{
            type: 'URL', index: 0, text: 'Abrir teste',
            href: 'https://example.com/test/12345',
            suffix: '12345',
          }],
        },
      }]));

    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._body.messages[0].template_buttons).toEqual([{
      type: 'URL', index: 0, text: 'Abrir teste',
      href: 'https://example.com/test/12345',
    }]);
    expect(JSON.stringify(res._body)).not.toContain('suffix');
  });

  it('MSG-23e: wrapper inválido / QR payload / unsafe href → null', async () => {
    const cases = [
      { v: 2, buttons: [{ type: 'QUICK_REPLY', index: 0, text: 'Sim' }] },
      { v: 1, buttons: [{ type: 'QUICK_REPLY', index: 0, text: 'Sim', payload: 'lovoo:qr:v1:x' }] },
      { v: 1, buttons: [{ type: 'URL', index: 0, text: 'A', href: 'javascript:alert(1)' }] },
    ];

    for (const raw of cases) {
      mockSvc.from
        .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
        .mockReturnValueOnce(makeMsgChain([{ ...FAKE_MSG_OLDEST, template_buttons: raw }]));
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res._body.messages[0].template_buttons).toBeNull();
      expect(JSON.stringify(res._body)).not.toContain('lovoo:qr:v1');
      expect(JSON.stringify(res._body)).not.toContain('javascript:');
    }
  });
});

// =============================================================================
// DS-01 … DS-13 — MVP5.B1.1 delivery_status (batched, tenant-safe)
// =============================================================================

describe('GET messages — delivery_status (MVP5.B1.1)', () => {
  const STATUSES = ['accepted', 'sent', 'delivered', 'read', 'failed'];

  function setupOutboundWithTracking(dbMsg, trackingRows, trackingError = null) {
    const trackingChain = makeTrackingChain(trackingRows, trackingError);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(trackingChain);
    return trackingChain;
  }

  function assertPublicDto(msg) {
    expect(msg).not.toHaveProperty('meta_message_id');
    expect(msg).not.toHaveProperty('wamid');
    expect(msg).not.toHaveProperty('error_code');
    expect(JSON.stringify(msg)).not.toContain('"meta_message_id"');
    expect(JSON.stringify(msg)).not.toContain('"wamid"');
    expect(JSON.stringify(msg)).not.toContain('"error_code"');
  }

  it.each(STATUSES)('DS-01: outbound com tracking status=%s → delivery_status correspondente', async (status) => {
    const dbMsg = makeOutboundDbMsg('msg-out-001', FAKE_WAMID_A);
    setupOutboundWithTracking(dbMsg, [{ meta_message_id: FAKE_WAMID_A, status }]);

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages).toHaveLength(1);
    expect(res._body.messages[0].delivery_status).toBe(status);
    expect(res._body.messages[0].failure_code).toBeUndefined();
    assertPublicDto(res._body.messages[0]);
  });

  it('DS-02: inbound com meta_message_id → delivery_status null e sem query de tracking', async () => {
    const inbound = {
      ...FAKE_MSG_OLDEST,
      meta_message_id: FAKE_WAMID_A,
    };
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([inbound]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(mockSvc.from).toHaveBeenCalledTimes(5);
    expect(mockSvc.from.mock.calls.map((c) => c[0])).toEqual([
      'companies',
      'meta_conversations',
      'meta_messages',
      'meta_message_reactions',
      'meta_messages',
    ]);
    expect(res._body.messages[0].delivery_status).toBeNull();
    expect(res._body.messages[0].direction).toBe('inbound');
    assertPublicDto(res._body.messages[0]);
  });

  it('DS-03: outbound sem tracking correspondente → delivery_status null, chat 200', async () => {
    const dbMsg = makeOutboundDbMsg('msg-out-002', FAKE_WAMID_A);
    setupOutboundWithTracking(dbMsg, []);

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].body).toBe('Mensagem outbound');
    expect(res._body.messages[0].delivery_status).toBeNull();
    assertPublicDto(res._body.messages[0]);
  });

  it('DS-04: outbound sem meta_message_id → delivery_status null, sem query de tracking', async () => {
    const dbMsg = makeOutboundDbMsg('msg-out-003', null);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(mockSvc.from).toHaveBeenCalledTimes(4);
    expect(res._body.messages[0].delivery_status).toBeNull();
    assertPublicDto(res._body.messages[0]);
  });

  it('DS-05: correlação por instance_id + meta_message_id (não cruza wamids)', async () => {
    const msgA = makeOutboundDbMsg('msg-out-a', FAKE_WAMID_A);
    const msgB = makeOutboundDbMsg('msg-out-b', FAKE_WAMID_B);
    const trackingChain = makeTrackingChain([
      { meta_message_id: FAKE_WAMID_A, status: 'sent' },
      { meta_message_id: FAKE_WAMID_B, status: 'read' },
    ]);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([msgA, msgB]))
      .mockReturnValueOnce(trackingChain);

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    const byId = Object.fromEntries(res._body.messages.map((m) => [m.id, m]));
    expect(byId['msg-out-a'].delivery_status).toBe('sent');
    expect(byId['msg-out-b'].delivery_status).toBe('read');
    assertPublicDto(byId['msg-out-a']);
    assertPublicDto(byId['msg-out-b']);
  });

  it('DS-06: isolamento por company_id + instance_id na query de tracking', async () => {
    const dbMsg = makeOutboundDbMsg('msg-out-004', FAKE_WAMID_A);
    const trackingChain = setupOutboundWithTracking(dbMsg, [
      { meta_message_id: FAKE_WAMID_A, status: 'delivered' },
    ]);

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(mockSvc.from.mock.calls[3][0]).toBe('meta_whatsapp_messages');
    expect(trackingChain.select).toHaveBeenCalledWith('meta_message_id, status, error_code');
    expect(trackingChain.eq).toHaveBeenNthCalledWith(1, 'company_id', FAKE_COMPANY_ID);
    expect(trackingChain.eq).toHaveBeenNthCalledWith(2, 'instance_id', FAKE_INSTANCE_ID);
    expect(trackingChain.in).toHaveBeenCalledWith('meta_message_id', [FAKE_WAMID_A]);
  });

  it('DS-07: consulta de tracking em lote — uma query para N outbound', async () => {
    const msgA = makeOutboundDbMsg('msg-out-a', FAKE_WAMID_A);
    const msgB = makeOutboundDbMsg('msg-out-b', FAKE_WAMID_B);
    const trackingChain = makeTrackingChain([
      { meta_message_id: FAKE_WAMID_A, status: 'accepted' },
      { meta_message_id: FAKE_WAMID_B, status: 'failed' },
    ]);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([msgA, msgB]))
      .mockReturnValueOnce(trackingChain);

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(mockSvc.from).toHaveBeenCalledTimes(6);
    expect(trackingChain.in).toHaveBeenCalledTimes(1);
    const ids = trackingChain.in.mock.calls[0][1];
    expect(ids).toHaveLength(2);
    expect(ids).toEqual(expect.arrayContaining([FAKE_WAMID_A, FAKE_WAMID_B]));
    const byId = Object.fromEntries(res._body.messages.map((m) => [m.id, m]));
    expect(byId['msg-out-a'].delivery_status).toBe('accepted');
    expect(byId['msg-out-b'].delivery_status).toBe('failed');
  });

  it('DS-08: DTO não expõe wamid, meta_message_id nem error_code bruto', async () => {
    const dbMsg = makeOutboundDbMsg('msg-out-005', FAKE_WAMID_A);
    setupOutboundWithTracking(dbMsg, [{
      meta_message_id: FAKE_WAMID_A,
      status: 'failed',
      error_code: 131026,
      error_message: 'Message undeliverable',
    }]);

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    const bodyStr = JSON.stringify(res._body);
    expect(bodyStr).not.toContain('wamid.FAKE_TRACKING_A');
    expect(bodyStr).not.toContain('"meta_message_id"');
    expect(bodyStr).not.toContain('"wamid"');
    expect(bodyStr).not.toContain('"error_code"');
    expect(bodyStr).not.toContain('Message undeliverable');
    expect(res._body.messages[0].delivery_status).toBe('failed');
    expect(res._body.messages[0].failure_code).toBe(131026);
  });

  it('DS-09: falha na consulta de tracking → 500 internal_error, sem status inventado', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dbMsg = makeOutboundDbMsg('msg-out-006', FAKE_WAMID_A);
    setupOutboundWithTracking(dbMsg, null, { message: 'query timeout' });

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(500);
    expect(res._body).toEqual({ error: 'internal_error' });
    expect(JSON.stringify(res._body)).not.toContain('query timeout');
    expect(JSON.stringify(res._body)).not.toContain('delivery_status');
    expect(JSON.stringify(res._body)).not.toContain(FAKE_WAMID_A);
    spy.mockRestore();
  });

  it('DS-10: status desconhecido no tracking → delivery_status null (não inventa)', async () => {
    const dbMsg = makeOutboundDbMsg('msg-out-007', FAKE_WAMID_A);
    setupOutboundWithTracking(dbMsg, [{ meta_message_id: FAKE_WAMID_A, status: 'queued' }]);

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].delivery_status).toBeNull();
  });

  it('DS-11: auth inválido continua 401 e não consulta tracking', async () => {
    mockValidateMetaCaller.mockResolvedValue({
      ok:     false,
      status: 401,
      body:   { error: 'unauthorized' },
    });

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(401);
    expect(mockSvc.from).not.toHaveBeenCalled();
  });

  it('DS-12: tracking usa auth.companyId — nunca o company_id da query', async () => {
    mockValidateMetaCaller.mockResolvedValue({
      ...FAKE_AUTH_OK,
      companyId: FAKE_COMPANY_ID,
    });
    const dbMsg = makeOutboundDbMsg('msg-out-008', FAKE_WAMID_A);
    const trackingChain = setupOutboundWithTracking(dbMsg, [
      { meta_message_id: FAKE_WAMID_A, status: 'sent' },
    ]);

    const res = makeRes();
    await handler(makeReq({ company_id: 'zzzz0000-0000-0000-0000-000000000099' }), res);

    expect(res._status).toBe(200);
    expect(trackingChain.eq).toHaveBeenCalledWith('company_id', FAKE_COMPANY_ID);
    expect(trackingChain.eq).not.toHaveBeenCalledWith(
      'company_id',
      'zzzz0000-0000-0000-0000-000000000099',
    );
  });

  it('DS-13: contrato anterior preservado — media/template + delivery_status no inbound', async () => {
    setupHappyPath(FAKE_MSGS_DESC);

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages).toEqual(FAKE_MSGS_ASC_DTO);
    expect(mockSvc.from).toHaveBeenCalledTimes(4);
  });

  it('DS-14: failed histórico com 131042 expõe só failure_code', async () => {
    const dbMsg = makeOutboundDbMsg('msg-out-167', FAKE_WAMID_A);
    setupOutboundWithTracking(dbMsg, [{
      meta_message_id: FAKE_WAMID_A,
      status: 'failed',
      error_code: 131042,
      error_message: 'Business eligibility payment issue',
      error_data: { details: 'credit line' },
      access_token: 'EAAFAKE_TOKEN_VALUE',
    }]);

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].delivery_status).toBe('failed');
    expect(res._body.messages[0].failure_code).toBe(131042);
    const bodyStr = JSON.stringify(res._body);
    expect(bodyStr).not.toContain('"error_code"');
    expect(bodyStr).not.toContain('Business eligibility');
    expect(bodyStr).not.toContain('credit line');
    expect(bodyStr).not.toContain('EAAFAKE_TOKEN_VALUE');
    expect(bodyStr).not.toContain(FAKE_WAMID_A);
    expect(mockSvc.from.mock.calls.filter((call) => call[0] === 'meta_whatsapp_messages')).toHaveLength(1);
  });

  it('DS-15: código zero é publicado e código ausente ou inválido não vira motivo', async () => {
    const zero = makeOutboundDbMsg('msg-zero', FAKE_WAMID_A);
    setupOutboundWithTracking(zero, [{ meta_message_id: FAKE_WAMID_A, status: 'failed', error_code: 0 }]);
    const zeroRes = makeRes();
    await handler(makeReq(), zeroRes);
    expect(zeroRes._body.messages[0].failure_code).toBe(0);

    const missing = makeOutboundDbMsg('msg-missing', FAKE_WAMID_A);
    setupOutboundWithTracking(missing, [{ meta_message_id: FAKE_WAMID_A, status: 'failed', error_code: null }]);
    const missingRes = makeRes();
    await handler(makeReq(), missingRes);
    expect(missingRes._body.messages[0].delivery_status).toBe('failed');
    expect(missingRes._body.messages[0].failure_code).toBeUndefined();

    const sent = makeOutboundDbMsg('msg-sent', FAKE_WAMID_A);
    setupOutboundWithTracking(sent, [{ meta_message_id: FAKE_WAMID_A, status: 'sent', error_code: 131042 }]);
    const sentRes = makeRes();
    await handler(makeReq(), sentRes);
    expect(sentRes._body.messages[0].delivery_status).toBe('sent');
    expect(sentRes._body.messages[0].failure_code).toBeUndefined();
  });
});

// =============================================================================
// AWS-AUD — signed GetObject para AUDIO inbound AWS (MVP5.B3.2.AWS-3)
// =============================================================================

function makeInboundAudioDbMsg(id, assetId, overrides = {}) {
  return makeMsgWithAsset(id, assetId, {
    direction:         'inbound',
    message_type:      'audio',
    body:              null,
    template_name:     null,
    template_language: null,
    ...overrides,
  });
}

function makeAwsAudioAsset(id, overrides = {}) {
  return makeAsset(id, 'audio', {
    mime_type:         'audio/ogg',
    original_filename: 'inbound.ogg',
    file_size:         48000,
    preview_url:       null,
    file_type:         'audio',
    company_id:        FAKE_COMPANY_ID,
    s3_key:            FAKE_AWS_AUDIO_KEY,
    ...overrides,
  });
}

describe('GET messages — AWS inbound AUDIO signed URL (MVP5.B3.2.AWS-3)', () => {
  it('AWS-AUD-01: AUDIO AWS com preview_url null e s3_key válida gera signed URL no DTO', async () => {
    const dbMsg = makeInboundAudioDbMsg('msg-aws-aud-001', FAKE_ASSET_ID_1);
    const asset = makeAwsAudioAsset(FAKE_ASSET_ID_1);
    const assetChain = makeAssetChain([asset]);

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(assetChain);

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    const msg = res._body.messages[0];
    expect(msg.media).toEqual({
      type:      'audio',
      url:       FAKE_SIGNED_AUDIO_URL,
      filename:  'inbound.ogg',
      mime_type: 'audio/ogg',
      file_size: 48000,
    });
    expect(msg).not.toHaveProperty('s3_key');
    expect(msg.media).not.toHaveProperty('s3_key');
    expect(JSON.stringify(res._body)).not.toContain('"s3_key"');
    expect(JSON.stringify(res._body)).not.toContain(FAKE_AWS_AUDIO_KEY);

    expect(mockSignMetaInboundAudioGetUrl).toHaveBeenCalledOnce();
    expect(mockSignMetaInboundAudioGetUrl).toHaveBeenCalledWith(expect.objectContaining({
      svc:       mockSvc,
      companyId: FAKE_COMPANY_ID,
      objectKey: FAKE_AWS_AUDIO_KEY,
    }));

    const companyCall = assetChain.eq.mock.calls.find((c) => c[0] === 'company_id');
    expect(companyCall[1]).toBe(FAKE_COMPANY_ID);
    expect(assetChain.select.mock.calls[0][0]).toContain('s3_key');
  });

  it('media=defer devolve o balão sem esperar a URL assinada', async () => {
    const dbMsg = makeInboundAudioDbMsg('msg-aws-aud-defer', FAKE_ASSET_ID_1);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([makeAwsAudioAsset(FAKE_ASSET_ID_1)]));

    const res = makeRes();
    await handler(makeReq({ media: 'defer' }), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].body).toBeNull();
    expect(res._body.messages[0].media.url).toBeNull();
    expect(mockSignMetaInboundAudioGetUrl).not.toHaveBeenCalled();
    expect(JSON.stringify(res._body)).not.toContain('s3_key');
  });

  it('AWS-AUD-02: preview_url público não é devolvido; a assinatura segue', async () => {
    const dbMsg = makeInboundAudioDbMsg('msg-aws-aud-preview', FAKE_ASSET_ID_1);
    const asset = makeAwsAudioAsset(FAKE_ASSET_ID_1, {
      preview_url: 'https://storage.example.com/inbound.ogg',
    });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([asset]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media.url).toBe(FAKE_SIGNED_AUDIO_URL);
    expect(JSON.stringify(res._body)).not.toContain('storage.example.com');
    expect(mockSignMetaInboundAudioGetUrl).toHaveBeenCalledTimes(1);
  });

  it('AWS-AUD-03: IMAGE/VIDEO/DOCUMENT não chamam o signer', async () => {
    const imgMsg = makeMsgWithAsset('msg-aws-img', FAKE_ASSET_ID_1);
    const vidMsg = makeMsgWithAsset('msg-aws-vid', FAKE_ASSET_ID_2, { message_type: 'video' });
    const docMsg = makeMsgWithAsset('msg-aws-doc', FAKE_ASSET_ID_3, { message_type: 'document' });
    const assets = [
      makeAsset(FAKE_ASSET_ID_1, 'image', { s3_key: FAKE_AWS_AUDIO_KEY, company_id: FAKE_COMPANY_ID }),
      makeAsset(FAKE_ASSET_ID_2, 'video', { mime_type: 'video/mp4', s3_key: FAKE_AWS_AUDIO_KEY, company_id: FAKE_COMPANY_ID }),
      makeAsset(FAKE_ASSET_ID_3, 'document', { mime_type: 'application/pdf', s3_key: FAKE_AWS_AUDIO_KEY, company_id: FAKE_COMPANY_ID }),
    ];

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([imgMsg, vidMsg, docMsg]))
      .mockReturnValueOnce(makeAssetChain(assets));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(mockSignMetaInboundAudioGetUrl).not.toHaveBeenCalled();
    expect(res._body.messages.map((m) => m.media?.type).sort()).toEqual(['document', 'image', 'video']);
  });

  it('AWS-AUD-04: texto e interativo não chamam o signer', async () => {
    const textMsg = { ...FAKE_MSG_OLDEST, message_type: 'text' };
    const interactiveMsg = {
      ...FAKE_MSG_MIDDLE,
      message_type: 'interactive',
      body:         'Sim',
    };

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([interactiveMsg, textMsg]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(mockSignMetaInboundAudioGetUrl).not.toHaveBeenCalled();
    expect(res._body.messages[0].media).toBeNull();
    expect(res._body.messages[1].media).toBeNull();
  });

  it('AWS-AUD-05: conversa de outro tenant → 404; signer não é chamado', async () => {
    mockValidateMetaCaller.mockResolvedValue({
      ok:         true,
      companyId:  OTHER_COMPANY_ID,
      userId:     'eeee0000-0000-0000-0000-000000000007',
      role:       'admin',
      accessPath: 'direct',
    });
    mockSvc.from.mockReturnValueOnce(makeConvChain(null));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(404);
    expect(mockSignMetaInboundAudioGetUrl).not.toHaveBeenCalled();
  });

  it('AWS-AUD-06: asset de outro company_id não é assinado', async () => {
    const dbMsg = makeInboundAudioDbMsg('msg-aws-xten', FAKE_ASSET_ID_1);
    const foreignAsset = makeAwsAudioAsset(FAKE_ASSET_ID_1, {
      company_id: OTHER_COMPANY_ID,
      s3_key:     `clientes/${OTHER_COMPANY_ID}/meta-inbound/${FAKE_AUDIO_OBJECT_ID}/inbound.ogg`,
    });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([foreignAsset]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(mockSignMetaInboundAudioGetUrl).not.toHaveBeenCalled();
    expect(res._body.messages[0].media.url).toBeNull();
    expect(JSON.stringify(res._body)).not.toContain('"s3_key"');
  });

  it('AWS-AUD-07: key fora de clientes/{companyId}/meta-inbound/ não é assinada', async () => {
    const dbMsg = makeInboundAudioDbMsg('msg-aws-badkey', FAKE_ASSET_ID_1);
    const asset = makeAwsAudioAsset(FAKE_ASSET_ID_1, {
      s3_key: `clientes/${FAKE_COMPANY_ID}/whatsapp/2026/11/16/${FAKE_AUDIO_OBJECT_ID}/inbound.ogg`,
    });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([asset]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(mockSignMetaInboundAudioGetUrl).not.toHaveBeenCalled();
    expect(res._body.messages[0].media.url).toBeNull();
  });

  it('AWS-AUD-08: s3_key vazia ou null não é assinada', async () => {
    for (const s3Key of [null, '', '   ']) {
      mockSignMetaInboundAudioGetUrl.mockClear();
      const dbMsg = makeInboundAudioDbMsg('msg-aws-emptykey', FAKE_ASSET_ID_1);
      const asset = makeAwsAudioAsset(FAKE_ASSET_ID_1, { s3_key: s3Key });

      mockSvc.from
        .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
        .mockReturnValueOnce(makeMsgChain([dbMsg]))
        .mockReturnValueOnce(makeAssetChain([asset]));

      const res = makeRes();
      await handler(makeReq(), res);

      expect(res._status).toBe(200);
      expect(mockSignMetaInboundAudioGetUrl).not.toHaveBeenCalled();
      expect(res._body.messages[0].media.url).toBeNull();
    }
  });

  it('AWS-AUD-09: aws_credentials_unavailable → url null; sem vazamento interno', async () => {
    mockSignMetaInboundAudioGetUrl.mockRejectedValueOnce(
      Object.assign(new Error('AWS credentials unavailable for tenant'), {
        code: 'aws_credentials_unavailable',
      }),
    );
    const dbMsg = makeInboundAudioDbMsg('msg-aws-creds', FAKE_ASSET_ID_1);

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([makeAwsAudioAsset(FAKE_ASSET_ID_1)]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media.url).toBeNull();
    const body = JSON.stringify(res._body);
    expect(body).not.toContain('aws_credentials_unavailable');
    expect(body).not.toContain('credentials');
    expect(body).not.toContain(FAKE_AWS_AUDIO_KEY);
    expect(body).not.toContain('AKIA');
    expect(body).not.toContain('"s3_key"');
  });

  it('AWS-AUD-10: falha de assinatura não produz URL falsa; demais mensagens intactas', async () => {
    mockSignMetaInboundAudioGetUrl.mockRejectedValueOnce(
      Object.assign(new Error('AWS request failed'), { code: 'aws_sign_failed' }),
    );
    const audioMsg = makeInboundAudioDbMsg('msg-aws-signfail', FAKE_ASSET_ID_1);
    const textMsg  = { ...FAKE_MSG_OLDEST, id: 'msg-aws-text-ok' };

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([audioMsg, textMsg]))
      .mockReturnValueOnce(makeAssetChain([makeAwsAudioAsset(FAKE_ASSET_ID_1)]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages).toHaveLength(2);
    const audio = res._body.messages.find((m) => m.message_type === 'audio');
    const text  = res._body.messages.find((m) => m.message_type === 'text');
    expect(audio.media.url).toBeNull();
    expect(audio.media.url).not.toBe(FAKE_SIGNED_AUDIO_URL);
    expect(text.body).toBe('Mensagem mais antiga');
    expect(JSON.stringify(res._body)).not.toContain('aws_sign_failed');
  });

  it('AWS-AUD-11: paginação e ordenação preservadas com AUDIO AWS no lote', async () => {
    const newest = makeInboundAudioDbMsg('msg-aws-new', FAKE_ASSET_ID_1, {
      provider_timestamp: '2026-09-21T14:00:00.000Z',
      created_at:         '2026-09-21T14:00:00.000Z',
    });
    const oldest = {
      ...FAKE_MSG_OLDEST,
      provider_timestamp: '2026-09-21T13:00:00.000Z',
    };
    const msgChain = makeMsgChain([newest, oldest]);

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(msgChain)
      .mockReturnValueOnce(makeAssetChain([makeAwsAudioAsset(FAKE_ASSET_ID_1)]));

    const res = makeRes();
    await handler(makeReq({ limit: '50' }), res);

    expect(res._status).toBe(200);
    expect(msgChain.order).toHaveBeenCalledTimes(2);
    expect(msgChain.limit).toHaveBeenCalledWith(50);
    expect(res._body.messages[0].id).toBe(FAKE_MSG_ID_A);
    expect(res._body.messages[1].message_type).toBe('audio');
    expect(res._body.messages[1].media.url).toBe(FAKE_SIGNED_AUDIO_URL);
  });

  it('AWS-AUD-12: signer vazio não inventa URL', async () => {
    mockSignMetaInboundAudioGetUrl.mockResolvedValueOnce({ url: '', expiresIn: 3600 });
    const dbMsg = makeInboundAudioDbMsg('msg-aws-emptyurl', FAKE_ASSET_ID_1);

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([makeAwsAudioAsset(FAKE_ASSET_ID_1)]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media.url).toBeNull();
  });
});

function makeOutboundAudioDbMsg(id, assetId, overrides = {}) {
  return makeMsgWithAsset(id, assetId, {
    direction:         'outbound',
    message_type:      'audio',
    body:              null,
    template_name:     null,
    template_language: null,
    ...overrides,
  });
}

function makeOutboundAudioAsset(id, overrides = {}) {
  return makeAsset(id, 'audio', {
    mime_type:         'audio/mp4',
    original_filename: 'audio.m4a',
    file_size:         64000,
    preview_url:       null,
    file_type:         'audio',
    company_id:        FAKE_COMPANY_ID,
    s3_key:            FAKE_OUTBOUND_AUDIO_KEY,
    ...overrides,
  });
}

function expectNoSecrets(res, extra = []) {
  const body = JSON.stringify(res._body);
  expect(body).not.toContain('"s3_key"');
  expect(body).not.toContain(FAKE_OUTBOUND_AUDIO_KEY);
  expect(body).not.toContain(FAKE_AWS_CREDS.access_key_id);
  expect(body).not.toContain(FAKE_AWS_CREDS.secret_access_key);
  expect(body).not.toContain('AKIA');
  expect(body).not.toContain('credentials');
  for (const item of extra) {
    expect(body).not.toContain(item);
  }
}

describe('GET messages — AWS outbound AUDIO signed URL (E.2-C.1)', () => {
  it('outbound válido gera URL assinada sem expor s3_key', async () => {
    const dbMsg = makeOutboundAudioDbMsg('msg-out-aud-001', FAKE_ASSET_ID_1);
    const asset = makeOutboundAudioAsset(FAKE_ASSET_ID_1);

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([asset]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media).toEqual({
      type:      'audio',
      url:       FAKE_SIGNED_AUDIO_URL,
      filename:  'audio.m4a',
      mime_type: 'audio/mp4',
      file_size: 64000,
    });
    expect(mockSignMetaInboundAudioGetUrl).not.toHaveBeenCalled();
    expect(mockSvc.rpc).toHaveBeenCalledWith('webhook_resolve_aws_credentials', {
      p_company_id: FAKE_COMPANY_ID,
    });
    expect(mockGetSignedUrl).toHaveBeenCalledTimes(1);
    expect(mockS3Client).toHaveBeenCalledWith(expect.objectContaining({
      region:      FAKE_AWS_CREDS.region,
      maxAttempts: 1,
      credentials: {
        accessKeyId:     FAKE_AWS_CREDS.access_key_id,
        secretAccessKey: FAKE_AWS_CREDS.secret_access_key,
      },
    }));
    expectNoSecrets(res);
  });

  it('inbound AWS continua usando o signer inbound', async () => {
    const dbMsg = makeInboundAudioDbMsg('msg-inb-still', FAKE_ASSET_ID_1);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([makeAwsAudioAsset(FAKE_ASSET_ID_1)]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media.url).toBe(FAKE_SIGNED_AUDIO_URL);
    expect(mockSignMetaInboundAudioGetUrl).toHaveBeenCalledOnce();
    expect(mockGetSignedUrl).not.toHaveBeenCalled();
    expect(mockSvc.rpc).toHaveBeenCalledTimes(1);
    expect(mockSvc.rpc).toHaveBeenCalledWith('webhook_resolve_aws_credentials', {
      p_company_id: FAKE_COMPANY_ID,
    });
  });

  it('empresa divergente → 404 e nenhum signer', async () => {
    mockValidateMetaCaller.mockResolvedValue({
      ok:         true,
      companyId:  OTHER_COMPANY_ID,
      userId:     'eeee0000-0000-0000-0000-000000000007',
      role:       'admin',
      accessPath: 'direct',
    });
    mockSvc.from.mockReturnValueOnce(makeConvChain(null));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(404);
    expect(mockGetSignedUrl).not.toHaveBeenCalled();
    expect(mockSignMetaInboundAudioGetUrl).not.toHaveBeenCalled();
    expect(mockSvc.rpc).not.toHaveBeenCalled();
  });

  it('conversa divergente → 404 e nenhum signer', async () => {
    mockSvc.from.mockReturnValueOnce(makeConvChain(null));
    const res = makeRes();
    await handler(makeReq({ conversationId: 'bbbb0000-0000-0000-0000-000000000099' }), res);
    expect(res._status).toBe(404);
    expect(mockGetSignedUrl).not.toHaveBeenCalled();
    expect(mockSvc.rpc).not.toHaveBeenCalled();
  });

  it('asset de outra empresa não é assinado', async () => {
    const dbMsg = makeOutboundAudioDbMsg('msg-out-xten', FAKE_ASSET_ID_1);
    const foreign = makeOutboundAudioAsset(FAKE_ASSET_ID_1, {
      company_id: OTHER_COMPANY_ID,
      s3_key:     `clientes/${OTHER_COMPANY_ID}/meta-outbound/${FAKE_OPERATION_ID}/audio.m4a`,
    });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([foreign]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media.url).toBeNull();
    expect(mockGetSignedUrl).not.toHaveBeenCalled();
    expect(mockSvc.rpc).not.toHaveBeenCalled();
    expectNoSecrets(res);
  });

  it('S3 key fora do prefixo meta-outbound não é assinada', async () => {
    const dbMsg = makeOutboundAudioDbMsg('msg-out-badkey', FAKE_ASSET_ID_1);
    const asset = makeOutboundAudioAsset(FAKE_ASSET_ID_1, {
      s3_key: `clientes/${FAKE_COMPANY_ID}/whatsapp/${FAKE_OPERATION_ID}/audio.m4a`,
    });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([asset]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media.url).toBeNull();
    expect(mockGetSignedUrl).not.toHaveBeenCalled();
    expect(mockSvc.rpc).not.toHaveBeenCalled();
  });

  it('operationId inválido (não UUIDv4) não é assinado', async () => {
    const dbMsg = makeOutboundAudioDbMsg('msg-out-opid', FAKE_ASSET_ID_1);
    const asset = makeOutboundAudioAsset(FAKE_ASSET_ID_1, {
      s3_key: `clientes/${FAKE_COMPANY_ID}/meta-outbound/6ba7b810-9dad-11d1-80b4-00c04fd430c8/audio.m4a`,
    });

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([asset]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media.url).toBeNull();
    expect(mockGetSignedUrl).not.toHaveBeenCalled();
    expect(mockSvc.rpc).not.toHaveBeenCalled();
  });

  it('asset ausente → media null sem signer', async () => {
    const dbMsg = makeOutboundAudioDbMsg('msg-out-missing', FAKE_ASSET_ID_1);
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media).toBeNull();
    expect(mockGetSignedUrl).not.toHaveBeenCalled();
    expect(mockSvc.rpc).not.toHaveBeenCalled();
  });

  it('falha do signer outbound → url null; demais mensagens intactas', async () => {
    mockGetSignedUrl.mockRejectedValueOnce(
      Object.assign(new Error('AWS request failed'), { code: 'aws_sign_failed' }),
    );
    const audioMsg = makeOutboundAudioDbMsg('msg-out-signfail', FAKE_ASSET_ID_1);
    const textMsg  = { ...FAKE_MSG_OLDEST, id: 'msg-out-text-ok' };

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([audioMsg, textMsg]))
      .mockReturnValueOnce(makeAssetChain([makeOutboundAudioAsset(FAKE_ASSET_ID_1)]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    const audio = res._body.messages.find((m) => m.message_type === 'audio');
    const text  = res._body.messages.find((m) => m.message_type === 'text');
    expect(audio.media.url).toBeNull();
    expect(text.body).toBe('Mensagem mais antiga');
    expectNoSecrets(res, ['aws_sign_failed']);
  });

  it('RPC AWS sem credenciais não vaza segredo', async () => {
    mockSvc.rpc.mockResolvedValueOnce({ data: [], error: null });
    const dbMsg = makeOutboundAudioDbMsg('msg-out-creds', FAKE_ASSET_ID_1);

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([makeOutboundAudioAsset(FAKE_ASSET_ID_1)]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media.url).toBeNull();
    expect(mockGetSignedUrl).not.toHaveBeenCalled();
    expectNoSecrets(res, ['aws_credentials_unavailable']);
  });

  it('texto, imagem e inbound no mesmo lote não regressam', async () => {
    const outboundAudio = makeOutboundAudioDbMsg('msg-mix-out', FAKE_ASSET_ID_1);
    const inboundAudio  = makeInboundAudioDbMsg('msg-mix-inb', FAKE_ASSET_ID_2);
    const imageMsg      = makeMsgWithAsset('msg-mix-img', FAKE_ASSET_ID_3);
    const textMsg       = { ...FAKE_MSG_OLDEST, id: 'msg-mix-text' };

    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([outboundAudio, inboundAudio, imageMsg, textMsg]))
      .mockReturnValueOnce(makeAssetChain([
        makeOutboundAudioAsset(FAKE_ASSET_ID_1),
        makeAwsAudioAsset(FAKE_ASSET_ID_2),
        makeAsset(FAKE_ASSET_ID_3, 'image'),
      ]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    const byId = Object.fromEntries(res._body.messages.map((m) => [m.id, m]));
    expect(byId['msg-mix-out'].media.url).toBe(FAKE_SIGNED_AUDIO_URL);
    expect(byId['msg-mix-inb'].media.url).toBe(FAKE_SIGNED_AUDIO_URL);
    expect(byId['msg-mix-img'].media.type).toBe('image');
    expect(byId['msg-mix-img'].media.url).toBe(`https://storage.example.com/${FAKE_ASSET_ID_3}.jpg`);
    expect(byId['msg-mix-text'].media).toBeNull();
    expect(mockSignMetaInboundAudioGetUrl).toHaveBeenCalledTimes(1);
    expect(mockGetSignedUrl).toHaveBeenCalledTimes(1);
    expectNoSecrets(res);
  });

  it('gate Graph permanece fora deste GET', () => {
    expect(handler.toString()).not.toContain('META_OUTBOUND_AUDIO_GRAPH_ENABLED');
  });
});

function makeWindowChain(row, error = null) {
  const chain = {};
  const self = () => chain;
  for (const method of ['select', 'eq', 'not', 'order', 'limit']) {
    chain[method] = vi.fn(self);
  }
  chain.maybeSingle = vi.fn(async () => ({ data: row, error }));
  return chain;
}

describe('GET messages — janela de 24 horas', () => {
  const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();

  it('janela aberta usa o último inbound, não o lote paginado', async () => {
    const windowChain = makeWindowChain({ provider_timestamp: recent });
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([]))
      .mockReturnValueOnce(windowChain);

    const res = makeRes();
    await handler(makeReq({ company_id: 'outra-empresa' }), res);

    expect(res._status).toBe(200);
    expect(res._body.customerServiceWindow.state).toBe('open');
    expect(typeof res._body.customerServiceWindow.expiresAt).toBe('string');
    expect(windowChain.eq).toHaveBeenCalledWith('company_id', FAKE_COMPANY_ID);
    expect(windowChain.eq).toHaveBeenCalledWith('instance_id', FAKE_INSTANCE_ID);
    expect(windowChain.eq).toHaveBeenCalledWith('conversation_id', FAKE_CONV_ID);
    expect(windowChain.eq).toHaveBeenCalledWith('direction', 'inbound');
    expect(windowChain.eq).not.toHaveBeenCalledWith('company_id', 'outra-empresa');
  });

  it('janela fechada quando o inbound passou de 24 horas', async () => {
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([]))
      .mockReturnValueOnce(makeWindowChain({ provider_timestamp: old }));

    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._body.customerServiceWindow).toEqual({ state: 'closed', expiresAt: null });
    expect(res._body.messages).toEqual([]);
  });

  it('estado desconhecido quando não há inbound comprovado', async () => {
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([]))
      .mockReturnValueOnce(makeWindowChain(null));

    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._body.customerServiceWindow).toEqual({ state: 'unknown', expiresAt: null });
  });

  it('falha da consulta da janela preserva o histórico', async () => {
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([FAKE_MSG_OLDEST]))
      .mockReturnValueOnce(makeWindowChain(null, { message: 'db down' }));

    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(200);
    expect(res._body.messages).toHaveLength(1);
    expect(res._body.customerServiceWindow).toEqual({ state: 'unknown', expiresAt: null });
  });

  it('conversa de outra empresa não consulta a janela', async () => {
    mockSvc.from.mockReturnValueOnce(makeConvChain(null));
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(404);
    expect(mockSvc.from.mock.calls.map((call) => call[0])).toEqual([
      'companies',
      'meta_conversations',
    ]);
  });
});

describe('GET messages — visibilidade por atribuição', () => {
  function asSeller() {
    mockValidateMetaCaller.mockResolvedValue({
      ...FAKE_AUTH_OK,
      role: 'seller',
    });
  }

  function ownConversation() {
    return {
      ...FAKE_CONV_DB,
      assigned_to: FAKE_AUTH_OK.userId,
    };
  }

  it('Q/U: histórico autorizado preserva mensagens e a janela de 24 horas', async () => {
    asSeller();
    visibilityFlag = true;
    const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const convChain = makeConvChain(ownConversation());
    const msgChain = makeMsgChain([]);
    const windowChain = makeWindowChain({ provider_timestamp: recent });
    mockSvc.from
      .mockReturnValueOnce(convChain)
      .mockReturnValueOnce(msgChain)
      .mockReturnValueOnce(windowChain);

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages).toEqual([]);
    expect(res._body.customerServiceWindow.state).toBe('open');
    expect(convChain.eq).toHaveBeenCalledWith('company_id', FAKE_COMPANY_ID);
    expect(convChain.eq).toHaveBeenCalledWith('id', FAKE_CONV_ID);
    expect(convChain.eq).toHaveBeenCalledWith('assigned_to', FAKE_AUTH_OK.userId);
    expect(convChain.eq).toHaveBeenCalledWith('status', 'active');
    expect(msgChain.eq).toHaveBeenCalledWith('company_id', FAKE_COMPANY_ID);
    expect(msgChain.eq).toHaveBeenCalledWith('conversation_id', FAKE_CONV_ID);
    expect(msgChain.eq).toHaveBeenCalledWith('instance_id', FAKE_INSTANCE_ID);
    expect(windowChain.eq).toHaveBeenCalledWith('conversation_id', FAKE_CONV_ID);
  });

  it('R/S/T: histórico não autorizado não consulta mensagens nem assina mídia', async () => {
    asSeller();
    visibilityFlag = true;
    const convChain = makeConvChain(null);
    mockSvc.from.mockReturnValueOnce(convChain);

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(404);
    expect(res._body).toEqual({ error: 'Conversa não encontrada' });
    expect(convChain.eq).toHaveBeenCalledWith('assigned_to', FAKE_AUTH_OK.userId);
    expect(mockSvc.from.mock.calls.map((call) => call[0])).toEqual([
      'companies',
      'meta_conversations',
    ]);
    expect(mockSignMetaInboundAudioGetUrl).not.toHaveBeenCalled();
    expect(mockGetSignedUrl).not.toHaveBeenCalled();
  });

  it('V/W: transferência e desativação são reavaliadas sem reutilizar a autorização anterior', async () => {
    asSeller();
    visibilityFlag = true;
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(ownConversation()))
      .mockReturnValueOnce(makeMsgChain([]));

    const opened = makeRes();
    await handler(makeReq(), opened);
    expect(opened._status).toBe(200);

    const transferred = makeConvChain(null);
    mockSvc.from.mockReturnValueOnce(transferred);
    const moved = makeRes();
    await handler(makeReq(), moved);
    expect(moved._status).toBe(404);
    expect(transferred.eq).toHaveBeenCalledWith('assigned_to', FAKE_AUTH_OK.userId);
    expect(mockSignMetaInboundAudioGetUrl).not.toHaveBeenCalled();

    mockValidateMetaCaller.mockResolvedValue({
      ok: false,
      status: 403,
      error: 'Acesso negado a esta empresa',
    });
    const callsBeforeDenial = mockSvc.from.mock.calls.length;
    const disabled = makeRes();
    await handler(makeReq(), disabled);
    expect(disabled._status).toBe(403);
    expect(mockSvc.from.mock.calls).toHaveLength(callsBeforeDenial);

    asSeller();
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(ownConversation()))
      .mockReturnValueOnce(makeMsgChain([]));
    const enabled = makeRes();
    await handler(makeReq(), enabled);
    expect(enabled._status).toBe(200);
  });

  it('X: admin com flag ligada mantém visão ampla no histórico', async () => {
    visibilityFlag = true;
    const convChain = makeConvChain(FAKE_CONV_DB);
    mockSvc.from
      .mockReturnValueOnce(convChain)
      .mockReturnValueOnce(makeMsgChain([]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(convChain.eq).toHaveBeenCalledWith('company_id', FAKE_COMPANY_ID);
    expect(convChain.eq).not.toHaveBeenCalledWith('assigned_to', expect.anything());
    expect(res._body).toHaveProperty('customerServiceWindow');
  });
});

describe('mídia de conversa sem URL pública', () => {
  const objectId = 'dddd0000-0000-4000-8000-000000000010';
  const chatKey = `biblioteca/companies/${FAKE_COMPANY_ID}/meta-inbound/${objectId}/photo.jpg`;
  const signed = 'https://signed.example/chat-photo';

  function mockSign(impl) {
    mockSvc.storage = {
      from: vi.fn().mockReturnValue({
        createSignedUrl: vi.fn(impl),
      }),
    };
  }

  it('imagem inbound recebe URL assinada e não devolve preview_url', async () => {
    mockSign(async () => ({ data: { signedUrl: signed }, error: null }));
    const dbMsg = makeMsgWithAsset('msg-chat-img', FAKE_ASSET_ID_1, { message_type: 'image', template_name: null });
    const asset = makeAsset(FAKE_ASSET_ID_1, 'image', {
      company_id: FAKE_COMPANY_ID,
      source_ref: 'meta-inbound:wamid.OK',
      s3_key: chatKey,
      preview_url: 'https://storage.example.com/public-photo.jpg',
    });
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([asset]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._status).toBe(200);
    expect(res._body.messages[0].media.url).toBe(signed);
    expect(JSON.stringify(res._body)).not.toContain('public-photo.jpg');
    expect(mockSvc.storage.from).toHaveBeenCalledWith('meta-chat-media');
    expect(mockSvc.storage.from().createSignedUrl).toHaveBeenCalledWith(chatKey, 300);
  });

  it('chave de outra empresa ou conversa divergente não assina e não usa preview', async () => {
    mockSign(async () => ({ data: { signedUrl: signed }, error: null }));
    const foreign = makeMsgWithAsset('msg-chat-foreign', FAKE_ASSET_ID_1, { message_type: 'image' });
    const otherConversation = makeMsgWithAsset('msg-chat-other', FAKE_ASSET_ID_2, {
      message_type: 'image',
      conversation_id: 'eeee0000-0000-4000-8000-000000000099',
    });
    const assets = [
      makeAsset(FAKE_ASSET_ID_1, 'image', {
        company_id: FAKE_COMPANY_ID,
        source_ref: 'meta-inbound:wamid.OK',
        s3_key: `biblioteca/companies/${OTHER_COMPANY_ID}/meta-inbound/${objectId}/photo.jpg`,
        preview_url: 'https://storage.example.com/foreign.jpg',
      }),
      makeAsset(FAKE_ASSET_ID_2, 'image', {
        company_id: FAKE_COMPANY_ID,
        source_ref: 'meta-inbound:wamid.OK',
        s3_key: chatKey,
        preview_url: 'https://storage.example.com/other-conversation.jpg',
      }),
    ];
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([foreign, otherConversation]))
      .mockReturnValueOnce(makeAssetChain(assets));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._body.messages.map((message) => message.media.url)).toEqual([null, null]);
    expect(JSON.stringify(res._body)).not.toContain('storage.example.com');
    expect(mockSvc.storage.from).not.toHaveBeenCalled();
  });

  it('template e meta-imports continuam com a URL pública da biblioteca', async () => {
    mockSign(async () => ({ data: { signedUrl: signed }, error: null }));
    const dbMsg = makeMsgWithAsset('msg-template-img', FAKE_ASSET_ID_1);
    const asset = makeAsset(FAKE_ASSET_ID_1, 'image', {
      company_id: FAKE_COMPANY_ID,
      source_ref: null,
      s3_key: `biblioteca/companies/${FAKE_COMPANY_ID}/meta-imports/${objectId}/header.jpg`,
    });
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([asset]));

    const res = makeRes();
    await handler(makeReq(), res);

    expect(res._body.messages[0].media.url).toBe(asset.preview_url);
    expect(mockSvc.storage.from).not.toHaveBeenCalled();
  });

  it('media=defer não assina e não entrega preview da conversa', async () => {
    mockSign(async () => ({ data: { signedUrl: signed }, error: null }));
    const dbMsg = makeMsgWithAsset('msg-chat-defer', FAKE_ASSET_ID_1, { message_type: 'image', body: 'legenda' });
    const asset = makeAsset(FAKE_ASSET_ID_1, 'image', {
      company_id: FAKE_COMPANY_ID,
      source_ref: 'meta-inbound:wamid.OK',
      s3_key: chatKey,
      preview_url: 'https://storage.example.com/public-photo.jpg',
    });
    mockSvc.from
      .mockReturnValueOnce(makeConvChain(FAKE_CONV_DB))
      .mockReturnValueOnce(makeMsgChain([dbMsg]))
      .mockReturnValueOnce(makeAssetChain([asset]));

    const res = makeRes();
    await handler(makeReq({ media: 'defer' }), res);

    expect(res._body.messages[0].body).toBe('legenda');
    expect(res._body.messages[0].media.url).toBeNull();
    expect(mockSvc.storage.from).not.toHaveBeenCalled();
  });
});
