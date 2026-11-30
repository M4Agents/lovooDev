import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockValidate, mockSvc, mockSignRows } = vi.hoisted(() => ({
  mockValidate: vi.fn(),
  mockSvc: { from: vi.fn() },
  mockSignRows: vi.fn(),
}));

vi.mock('../../../../../lib/meta-whatsapp/validateMetaCaller.js', () => ({
  validateMetaCaller: (...args) => mockValidate(...args),
  META_VIEW_ROLES: ['admin'],
}));
vi.mock('../../../../../lib/automation/supabaseAdmin.js', () => ({
  getSupabaseAdmin: () => mockSvc,
}));
vi.mock('../../../../../lib/meta-whatsapp/metaConversationAccess.js', () => ({
  resolveMetaConversationVisibility: async () => ({ ok: true, visibility: 'company' }),
  applyMetaConversationFilters: () => ({ ok: true, query: conversationQuery }),
}));
vi.mock('../messages.js', () => ({
  signedAudioUrlsForRows: (...args) => mockSignRows(...args),
}));

const conversationQuery = {
  eq: () => conversationQuery,
  maybeSingle: vi.fn(),
};

function chain(result) {
  const query = {
    select: () => query,
    eq: () => query,
    in: () => Promise.resolve(result),
  };
  return query;
}

import handler from '../media.js';

const companyId = 'aaaa0000-0000-0000-0000-000000000001';
const conversationId = 'bbbb0000-0000-0000-0000-000000000002';
const messageId = 'dddd0000-0000-0000-0000-000000000004';
const assetId = 'eeee0000-0000-0000-0000-000000000005';

function res() {
  return { _status: 0, _body: null, status(code) { this._status = code; return this; }, json(body) { this._body = body; return this; } };
}

describe('GET media assinada', () => {
  beforeEach(() => {
    mockSignRows.mockClear();
    mockValidate.mockResolvedValue({ ok: true, companyId, userId: 'ffff0000-0000-0000-0000-000000000006' });
    conversationQuery.maybeSingle.mockResolvedValue({
      data: { id: conversationId, company_id: companyId, instance_id: 'cccc0000-0000-0000-0000-000000000003', assigned_to: null },
      error: null,
    });
    mockSignRows.mockResolvedValue(new Map([[assetId, 'https://signed.example/audio.ogg']]));
    mockSvc.from.mockImplementation((table) => {
      if (table === 'meta_messages') {
        return chain({ data: [{ id: messageId, direction: 'inbound', message_type: 'audio', media_asset_id: assetId }], error: null });
      }
      return chain({ data: [{ id: assetId, s3_key: 'clientes/secreto/audio.ogg' }], error: null });
    });
  });

  it('assina o lote uma vez e não devolve a chave', async () => {
    const response = res();
    await handler({
      method: 'GET',
      headers: { authorization: 'Bearer test' },
      query: { company_id: companyId, conversationId, ids: messageId },
    }, response);
    expect(response._status).toBe(200);
    expect(response._body.urls[messageId]).toBe('https://signed.example/audio.ogg');
    expect(mockSignRows).toHaveBeenCalledOnce();
    expect(JSON.stringify(response._body)).not.toContain('s3_key');
    expect(JSON.stringify(response._body)).not.toContain('secreto');
  });

  it('nega conversa de outro tenant sem assinar', async () => {
    conversationQuery.maybeSingle.mockResolvedValue({ data: null, error: null });
    const response = res();
    await handler({
      method: 'GET',
      query: { company_id: companyId, conversationId, ids: messageId },
    }, response);
    expect(response._status).toBe(404);
    expect(mockSignRows).not.toHaveBeenCalled();
  });
});
