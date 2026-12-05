import { beforeEach, describe, expect, it, vi } from 'vitest';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const INSTANCE = '22222222-2222-4222-8222-222222222222';
const CONVERSATION = '33333333-3333-4333-8333-333333333333';
const MESSAGE = '44444444-4444-4444-8444-444444444444';

const loadAuthorizedConversation = vi.fn();
const revalidateAuthorizedConversation = vi.fn();

vi.mock('../../../../lib/automation/supabaseAdmin.js', () => ({
  getSupabaseAdmin: () => svc,
}));
vi.mock('../../../../lib/meta-whatsapp/validateMetaCaller.js', () => ({
  META_SEND_ROLES: ['admin'],
  validateMetaCaller: vi.fn(async () => ({ ok: true, companyId: COMPANY, userId: 'user-1' })),
}));
vi.mock('../../../../lib/meta-whatsapp/tokenCrypto.js', () => ({
  decryptMetaToken: () => 'plain-token',
}));
vi.mock('../../../../lib/meta-whatsapp/graphClient.js', () => ({
  sendReactionMessage: (...args) => mockSend(...args),
}));
vi.mock('../send.js', () => ({
  UUID_RE: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  normalizeWaId: (value) => String(value ?? '').replace(/\D/g, ''),
  resolveSendScope: vi.fn(async () => ({ ok: true, scope: {} })),
  loadAuthorizedConversation: (...args) => loadAuthorizedConversation(...args),
  revalidateAuthorizedConversation: (...args) => revalidateAuthorizedConversation(...args),
}));

const mockSend = vi.fn(async () => ({ messageId: 'wamid.sent' }));
const svc = { from: vi.fn(), rpc: vi.fn() };

function chain(result) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    is: vi.fn(() => query),
    maybeSingle: vi.fn(async () => result),
    insert: vi.fn(async () => ({ error: null })),
    update: vi.fn(() => query),
  };
  return query;
}

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    setHeader() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function request(body) {
  return {
    method: 'POST',
    headers: { authorization: 'Bearer test' },
    body: {
      company_id: COMPANY,
      instance_id: INSTANCE,
      conversation_id: CONVERSATION,
      message_id: MESSAGE,
      emoji: '👍',
      ...body,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  loadAuthorizedConversation.mockResolvedValue({
    ok: true,
    conversation: { id: CONVERSATION, wa_id: '5511999999999' },
  });
  revalidateAuthorizedConversation.mockResolvedValue({
    ok: true,
    conversation: { id: CONVERSATION, wa_id: '5511999999999' },
  });
  mockSend.mockResolvedValue({ messageId: 'wamid.sent' });
  svc.rpc.mockResolvedValue({ data: 'applied', error: null });
});

describe('POST /api/whatsapp/meta/messages/react', () => {
  it('rejeita alvo outbound sem chamar a Graph nem alterar a conversa', async () => {
    const { default: handler } = await import('../react.js');
    const messageQuery = chain({
      data: { id: MESSAGE, meta_message_id: 'wamid.out', direction: 'outbound', provider_timestamp: new Date().toISOString() },
      error: null,
    });
    svc.from.mockImplementation((table) => {
      if (table === 'meta_whatsapp_instances') {
        return chain({
          data: { id: INSTANCE, company_id: COMPANY, phone_number_id: '123', status: 'connected' },
          error: null,
        });
      }
      if (table === 'meta_messages') return messageQuery;
      throw new Error(`tabela inesperada ${table}`);
    });

    const res = makeRes();
    await handler(request(), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_request' });
    expect(mockSend).not.toHaveBeenCalled();
    expect(svc.rpc).not.toHaveBeenCalled();
    expect(messageQuery.update).not.toHaveBeenCalled();
    expect(messageQuery.insert).not.toHaveBeenCalled();
  });

  it('persiste reação inbound sem atualizar preview da conversa', async () => {
    const { default: handler } = await import('../react.js');
    const tables = [];
    svc.from.mockImplementation((table) => {
      tables.push(table);
      if (table === 'meta_whatsapp_instances') {
        return chain({
          data: { id: INSTANCE, company_id: COMPANY, phone_number_id: '123', status: 'connected' },
          error: null,
        });
      }
      if (table === 'meta_messages') {
        return chain({
          data: {
            id: MESSAGE,
            meta_message_id: 'wamid.in',
            direction: 'inbound',
            provider_timestamp: new Date().toISOString(),
          },
          error: null,
        });
      }
      if (table === 'meta_whatsapp_credentials') {
        return chain({ data: { access_token_enc: 'enc' }, error: null });
      }
      throw new Error(`tabela inesperada ${table}`);
    });

    const res = makeRes();
    await handler(request(), res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, result: 'applied' });
    expect(tables).toEqual([
      'meta_whatsapp_instances',
      'meta_messages',
      'meta_whatsapp_credentials',
    ]);
    expect(svc.rpc).toHaveBeenCalledWith('apply_meta_message_reaction', expect.objectContaining({
      p_company_id: COMPANY,
      p_conversation_id: CONVERSATION,
      p_actor: 'business',
      p_emoji: '👍',
      p_target_wamid: 'wamid.in',
    }));
  });
});
