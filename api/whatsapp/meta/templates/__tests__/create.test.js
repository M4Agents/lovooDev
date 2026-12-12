import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSvc = { from: vi.fn(), auth: { getUser: vi.fn() } };

vi.mock('../../../../lib/automation/supabaseAdmin.js', () => ({
  getSupabaseAdmin: vi.fn(() => mockSvc),
}));

const mockValidateMetaCaller = vi.fn();
vi.mock('../../../../lib/meta-whatsapp/validateMetaCaller.js', () => ({
  META_CONNECT_ROLES: ['super_admin', 'system_admin', 'partner', 'admin'],
  validateMetaCaller: (...args) => mockValidateMetaCaller(...args),
}));

const mockDecryptMetaToken = vi.fn();
vi.mock('../../../../lib/meta-whatsapp/tokenCrypto.js', () => ({
  decryptMetaToken: (...args) => mockDecryptMetaToken(...args),
}));

const mockCreateMessageTemplate = vi.fn();
vi.mock('../../../../lib/meta-whatsapp/graphClient.js', () => ({
  createMessageTemplate: (...args) => mockCreateMessageTemplate(...args),
}));

const mockValidateMediaAsset = vi.fn();
vi.mock('../../../../lib/meta-whatsapp/mediaAsset.js', () => ({
  validateMediaAsset: (...args) => mockValidateMediaAsset(...args),
}));

const mockImportLeadMedia = vi.fn();
vi.mock('../../../../lib/meta-whatsapp/importLeadMedia.js', () => ({
  importLeadMediaToLibrary: (...args) => mockImportLeadMedia(...args),
}));

const mockUploadTemplateSample = vi.fn();
vi.mock('../../../../lib/meta-whatsapp/templateSampleUpload.js', () => ({
  uploadTemplateSample: (...args) => mockUploadTemplateSample(...args),
}));

vi.mock('../../../../lib/meta-whatsapp/config.js', () => ({
  getMetaServerConfig: () => ({
    appId: '1234567890',
    appSecret: 'server-secret',
    configId: 'cfg',
    graphVersion: 'v26.0',
  }),
}));

import handler from '../create.js';

const FAKE_COMPANY_ID = 'aaaa0000-0000-0000-0000-000000000001';
const FAKE_USER_ID = 'bbbb0000-0000-0000-0000-000000000002';
const FAKE_INSTANCE_ID = 'cccc0000-0000-0000-0000-000000000003';
const FAKE_OTHER_INSTANCE = 'dddd0000-0000-0000-0000-000000000004';
const FAKE_WABA_ID = '111111111111111';
const FAKE_TOKEN_ENC = 'enc:fake:cipher:xyz';
const FAKE_TOKEN_PLAIN = 'EAAFakeTokenForTesting123456789';

function makeAuthOk(overrides = {}) {
  return {
    ok: true,
    userId: FAKE_USER_ID,
    companyId: FAKE_COMPANY_ID,
    role: 'admin',
    accessPath: 'direct',
    ...overrides,
  };
}

function leadChain(row, error = null) {
  const maybeSingle = vi.fn().mockResolvedValue({ data: row, error });
  const eqCompany = vi.fn().mockReturnValue({ maybeSingle });
  const eqId = vi.fn().mockReturnValue({ eq: eqCompany });
  return { select: vi.fn().mockReturnValue({ eq: eqId }) };
}

function setupDbMocks(
  instanceData = { id: FAKE_INSTANCE_ID, waba_id: FAKE_WABA_ID, status: 'connected' },
  credData = { access_token_enc: FAKE_TOKEN_ENC },
  libraryRow = null,
) {
  const maybeSingleInst = vi.fn().mockResolvedValue({ data: instanceData, error: null });
  const isInst = vi.fn().mockReturnValue({ maybeSingle: maybeSingleInst });
  const eqInst2 = vi.fn().mockReturnValue({ is: isInst });
  const eqInst1 = vi.fn().mockReturnValue({ eq: eqInst2 });
  const selectInst = vi.fn().mockReturnValue({ eq: eqInst1 });
  const maybeSingleCred = vi.fn().mockResolvedValue({ data: credData, error: null });
  const eqCred = vi.fn().mockReturnValue({ maybeSingle: maybeSingleCred });
  const selectCred = vi.fn().mockReturnValue({ eq: eqCred });
  const lead = leadChain(libraryRow);

  mockSvc.from.mockImplementation((table) => {
    if (table === 'meta_whatsapp_instances') return { select: selectInst };
    if (table === 'meta_whatsapp_credentials') return { select: selectCred };
    if (table === 'lead_media_unified') return lead;
    return { select: vi.fn().mockReturnValue({ eq: vi.fn() }) };
  });

  return { eqInst2 };
}

function makeReq(overrides = {}) {
  const { body: bodyOverrides, ...rest } = overrides;
  return {
    method: 'POST',
    headers: { authorization: 'Bearer fake-token' },
    body: {
      company_id: FAKE_COMPANY_ID,
      instance_id: FAKE_INSTANCE_ID,
      name: 'pedido_enviado',
      language: 'pt_BR',
      category: 'UTILITY',
      body_text: 'Olá {{1}}, pedido {{2}} enviado.',
      examples: { body: { '1': 'João', '2': 'ORD-1' } },
      ...bodyOverrides,
    },
    ...rest,
  };
}

function makeRes() {
  return {
    _status: null,
    _body: null,
    _headers: {},
    status(code) { this._status = code; return this; },
    json(body) { this._body = body; return this; },
    setHeader(k, v) { this._headers[k] = v; },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockValidateMetaCaller.mockResolvedValue(makeAuthOk());
  mockDecryptMetaToken.mockReturnValue(FAKE_TOKEN_PLAIN);
  mockCreateMessageTemplate.mockResolvedValue({
    id: '594425479261596',
    status: 'PENDING',
    category: 'UTILITY',
  });
  setupDbMocks();
});

describe('POST /api/whatsapp/meta/templates/create', () => {
  it('TPLB-01: admin autorizado cria e recebe status real da Graph', async () => {
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(200);
    expect(res._body).toEqual({
      id: '594425479261596',
      name: 'pedido_enviado',
      language: 'pt_BR',
      status: 'PENDING',
      category: 'UTILITY',
      message: 'Modelo enviado para análise da Meta. Status atual: PENDING. A aprovação não é imediata.',
    });
    expect(res._body.message).not.toMatch(/aprovado/i);
    expect(JSON.stringify(res._body)).not.toContain(FAKE_TOKEN_PLAIN);
    expect(JSON.stringify(res._body)).not.toContain(FAKE_WABA_ID);
  });

  it('TPLB-02: seller recebe 403', async () => {
    mockValidateMetaCaller.mockResolvedValue({
      ok: false,
      status: 403,
      error: 'Permissão insuficiente para esta operação',
    });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(403);
    expect(mockCreateMessageTemplate).not.toHaveBeenCalled();
  });

  it('TPLB-03: partner sem assignment recebe 403', async () => {
    mockValidateMetaCaller.mockResolvedValue({
      ok: false,
      status: 403,
      error: 'Partner sem assignment ativo para esta empresa',
    });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(403);
    expect(mockCreateMessageTemplate).not.toHaveBeenCalled();
  });

  it('TPLB-04: instância de outra empresa → 404', async () => {
    setupDbMocks(null);
    const res = makeRes();
    await handler(makeReq({ body: { instance_id: FAKE_OTHER_INSTANCE } }), res);
    expect(res._status).toBe(404);
    expect(res._body.error).toBe('instance_not_found');
    expect(mockCreateMessageTemplate).not.toHaveBeenCalled();
  });

  it('TPLB-05: WABA e token vêm do banco; client waba/token ignorados', async () => {
    const db = setupDbMocks();
    const res = makeRes();
    await handler(makeReq({
      body: {
        waba_id: '999999999999999',
        access_token: 'EAA-from-client',
      },
    }), res);
    expect(res._status).toBe(200);
    expect(db.eqInst2).toHaveBeenCalledWith('company_id', FAKE_COMPANY_ID);
    expect(mockCreateMessageTemplate).toHaveBeenCalledWith(
      FAKE_TOKEN_PLAIN,
      FAKE_WABA_ID,
      expect.objectContaining({ name: 'pedido_enviado' }),
    );
    const graphArgs = mockCreateMessageTemplate.mock.calls[0];
    expect(graphArgs[1]).not.toBe('999999999999999');
    expect(graphArgs[0]).not.toBe('EAA-from-client');
  });

  it('TPLB-06: AUTHENTICATION rejeitado antes da Graph', async () => {
    const res = makeRes();
    await handler(makeReq({ body: { category: 'AUTHENTICATION' } }), res);
    expect(res._status).toBe(400);
    expect(res._body.error).toBe('authentication_not_supported');
    expect(mockCreateMessageTemplate).not.toHaveBeenCalled();
  });

  it('TPLB-07: components crus, botões inválidos e mídia sem arquivo são recusados', async () => {
    const buttonsRes = makeRes();
    await handler(makeReq({ body: { components: [{ type: 'BODY', text: 'x' }] } }), buttonsRes);
    expect(buttonsRes._body.error).toBe('buttons_not_supported');
    const invalidButtons = makeRes();
    await handler(makeReq({ body: { buttons: [{ type: 'FLOW', text: 'Abrir' }] } }), invalidButtons);
    expect(invalidButtons._body.error).toBe('invalid_template_buttons');
    const utilityCode = makeRes();
    await handler(makeReq({ body: { buttons: [{ type: 'COPY_CODE', example: 'PROMO10' }] } }), utilityCode);
    expect(utilityCode._body.error).toBe('copy_code_marketing_only');
    const mediaRes = makeRes();
    await handler(makeReq({ body: { header_format: 'IMAGE' } }), mediaRes);
    expect(mediaRes._body.error).toBe('media_sample_required');
    const handleRes = makeRes();
    await handler(makeReq({ body: { header_format: 'IMAGE', header_handle: '4::cliente' } }), handleRes);
    expect(handleRes._body.error).toBe('invalid_request');
    const urlRes = makeRes();
    await handler(makeReq({ body: { header_format: 'IMAGE', header_media_asset_id: 'https://evil.test/a.jpg' } }), urlRes);
    expect(urlRes._body.error).toBe('invalid_request');
    expect(mockCreateMessageTemplate).not.toHaveBeenCalled();
    expect(mockUploadTemplateSample).not.toHaveBeenCalled();
  });

  it('TPLB-08: variáveis e exemplos inválidos', async () => {
    const varsRes = makeRes();
    await handler(makeReq({ body: { body_text: 'Oi {{2}}', examples: { body: { '2': 'x' } } } }), varsRes);
    expect(varsRes._body.error).toBe('invalid_template_variables');
    const exRes = makeRes();
    await handler(makeReq({ body: { examples: { body: { '1': 'João' } } } }), exRes);
    expect(exRes._body.error).toBe('invalid_template_examples');
    expect(mockCreateMessageTemplate).not.toHaveBeenCalled();
  });

  it('TPLB-09: erro Graph sanitizado', async () => {
    mockCreateMessageTemplate.mockRejectedValue(Object.assign(new Error('EAA leaked'), {
      code: 'graph_template_create_failed',
    }));
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(502);
    expect(res._body.error).toBe('provider_error');
    expect(JSON.stringify(res._body)).not.toContain('EAA');
  });

  it('TPLB-10: GET create não é permitido; validate usa META_CONNECT_ROLES', async () => {
    const res = makeRes();
    await handler(makeReq({ method: 'GET' }), res);
    expect(res._status).toBe(405);
    expect(res._headers.Allow).toBe('POST');
    const okRes = makeRes();
    await handler(makeReq(), okRes);
    expect(mockValidateMetaCaller.mock.calls[0][3]).toEqual({
      roles: ['super_admin', 'system_admin', 'partner', 'admin'],
    });
  });

  it('TPLB-11: nome inválido rejeitado sem Graph', async () => {
    const res = makeRes();
    await handler(makeReq({ body: { name: 'Hello World' } }), res);
    expect(res._status).toBe(400);
    expect(res._body.error).toBe('invalid_template_name');
    expect(mockCreateMessageTemplate).not.toHaveBeenCalled();
  });

  it('TPLB-13: imagem da própria empresa gera header_handle e a resposta não o devolve', async () => {
    const assetId = 'eeee0000-0000-0000-0000-000000000005';
    mockValidateMediaAsset.mockResolvedValue({
      assetId,
      blob: new Blob([Uint8Array.from([1, 2, 3])]),
      mimeType: 'image/jpeg',
      size: 3,
      mediaType: 'IMAGE',
    });
    mockUploadTemplateSample.mockResolvedValue({ handle: '4::sample-handle' });
    const res = makeRes();
    await handler(makeReq({
      body: {
        header_format: 'IMAGE',
        header_text: '',
        header_media_asset_id: `cml:${assetId}`,
      },
    }), res);
    expect(res._status).toBe(200);
    expect(mockValidateMediaAsset).toHaveBeenCalledWith(expect.objectContaining({
      companyId: FAKE_COMPANY_ID,
      assetId,
      expectedMediaType: 'IMAGE',
    }));
    const payload = mockCreateMessageTemplate.mock.calls[0][2];
    expect(payload.components[0]).toEqual({
      type: 'HEADER',
      format: 'IMAGE',
      example: { header_handle: ['4::sample-handle'] },
    });
    const serialized = JSON.stringify(res._body);
    expect(serialized).not.toContain('4::sample-handle');
    expect(serialized).not.toContain(FAKE_TOKEN_PLAIN);
    expect(serialized).not.toContain('server-secret');
    expect(mockCreateMessageTemplate).toHaveBeenCalledTimes(1);
    expect(mockUploadTemplateSample).toHaveBeenCalledTimes(1);
  });

  it('TPLB-14: arquivo de outra empresa, MIME incompatível e falha de sessão não criam o modelo', async () => {
    const assetId = 'eeee0000-0000-0000-0000-000000000005';
    mockValidateMediaAsset.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'media_asset_not_found' }));
    const missing = makeRes();
    await handler(makeReq({ body: { header_format: 'IMAGE', header_media_asset_id: assetId } }), missing);
    expect(missing._status).toBe(404);
    expect(missing._body.error).toBe('media_asset_not_found');

    mockValidateMediaAsset.mockResolvedValueOnce({
      blob: new Blob([Uint8Array.from([1])]),
      mimeType: 'video/3gpp',
      size: 1,
      mediaType: 'VIDEO',
    });
    const mime = makeRes();
    await handler(makeReq({ body: { header_format: 'VIDEO', header_media_asset_id: assetId } }), mime);
    expect(mime._body.error).toBe('media_asset_type_unsupported');

    mockValidateMediaAsset.mockResolvedValueOnce({
      blob: new Blob([Uint8Array.from([1])]),
      mimeType: 'video/mp4',
      size: 1,
      mediaType: 'VIDEO',
    });
    mockUploadTemplateSample.mockRejectedValueOnce(Object.assign(new Error('session'), { code: 'sample_upload_session_failed' }));
    const session = makeRes();
    await handler(makeReq({ body: { header_format: 'VIDEO', header_media_asset_id: assetId } }), session);
    expect(session._status).toBe(502);
    expect(session._body.error).toBe('sample_upload_session_failed');
    expect(mockCreateMessageTemplate).not.toHaveBeenCalled();
  });

  it('TPLB-15: vídeo e documento seguem o mesmo contrato e a falha de envio não cria o modelo', async () => {
    const assetId = 'eeee0000-0000-0000-0000-000000000005';
    for (const [format, mime] of [['VIDEO', 'video/mp4'], ['DOCUMENT', 'application/pdf']]) {
      mockValidateMediaAsset.mockResolvedValueOnce({
        blob: new Blob([Uint8Array.from([1, 2])]),
        mimeType: mime,
        size: 2,
        mediaType: format,
      });
      mockUploadTemplateSample.mockResolvedValueOnce({ handle: `4::${format}` });
      const res = makeRes();
      await handler(makeReq({
        body: { header_format: format, header_media_asset_id: assetId },
      }), res);
      expect(res._status).toBe(200);
      expect(JSON.stringify(res._body)).not.toContain(`4::${format}`);
      expect(mockCreateMessageTemplate.mock.calls.at(-1)[2].components[0].format).toBe(format);
    }
    mockValidateMediaAsset.mockResolvedValueOnce({
      blob: new Blob([Uint8Array.from([1])]),
      mimeType: 'image/png',
      size: 1,
      mediaType: 'IMAGE',
    });
    mockUploadTemplateSample.mockRejectedValueOnce(Object.assign(new Error('up'), { code: 'sample_upload_failed' }));
    const failed = makeRes();
    await handler(makeReq({ body: { header_format: 'IMAGE', header_media_asset_id: assetId } }), failed);
    expect(failed._status).toBe(502);
    expect(failed._body.error).toBe('sample_upload_failed');
    mockUploadTemplateSample.mockRejectedValueOnce(Object.assign(new Error('slow'), { code: 'sample_upload_timeout' }));
    mockValidateMediaAsset.mockResolvedValueOnce({
      blob: new Blob([Uint8Array.from([1])]),
      mimeType: 'image/png',
      size: 1,
      mediaType: 'IMAGE',
    });
    const slow = makeRes();
    await handler(makeReq({ body: { header_format: 'IMAGE', header_media_asset_id: assetId } }), slow);
    expect(slow._status).toBe(503);
    expect(slow._body.error).toBe('sample_upload_timeout');
  });

  it('TPLB-16: upload local da biblioteca é registrado antes de criar o modelo', async () => {
    const uploadId = 'eeee0000-0000-0000-0000-000000000005';
    const libraryId = 'ffff0000-0000-0000-0000-000000000006';
    const operationId = 'aaaa1111-0000-0000-0000-000000000007';
    setupDbMocks(
      { id: FAKE_INSTANCE_ID, waba_id: FAKE_WABA_ID, status: 'connected' },
      { access_token_enc: FAKE_TOKEN_ENC },
      {
        id: uploadId,
        s3_key: `clientes/${FAKE_COMPANY_ID}/library/2026/12/12/${operationId}/foto.png`,
      },
    );
    mockValidateMediaAsset
      .mockRejectedValueOnce(Object.assign(new Error('ausente'), { code: 'media_asset_not_found' }))
      .mockResolvedValueOnce({
        blob: new Blob([Uint8Array.from([1])]),
        mimeType: 'image/png',
        size: 1,
        mediaType: 'IMAGE',
      });
    mockImportLeadMedia.mockResolvedValueOnce({ ok: true, id: libraryId });
    mockUploadTemplateSample.mockResolvedValueOnce({ handle: '4::local-sample' });
    const res = makeRes();
    await handler(makeReq({
      body: { header_format: 'IMAGE', header_text: '', header_media_asset_id: uploadId },
    }), res);
    expect(res._status).toBe(200);
    expect(mockImportLeadMedia).toHaveBeenCalledWith({
      svc: mockSvc,
      companyId: FAKE_COMPANY_ID,
      sourceId: uploadId,
      createdBy: FAKE_USER_ID,
    });
    expect(mockValidateMediaAsset).toHaveBeenLastCalledWith(expect.objectContaining({
      assetId: libraryId,
      companyId: FAKE_COMPANY_ID,
    }));
    expect(JSON.stringify(res._body)).not.toContain('4::local-sample');
  });

  it('TPLB-17: mídia recebida na conversa não vira exemplo do modelo', async () => {
    const inboundId = 'eeee0000-0000-0000-0000-000000000005';
    setupDbMocks(
      { id: FAKE_INSTANCE_ID, waba_id: FAKE_WABA_ID, status: 'connected' },
      { access_token_enc: FAKE_TOKEN_ENC },
      {
        id: inboundId,
        s3_key: `clientes/${FAKE_COMPANY_ID}/whatsapp/foto.png`,
      },
    );
    mockValidateMediaAsset.mockRejectedValueOnce(Object.assign(new Error('ausente'), { code: 'media_asset_not_found' }));
    const res = makeRes();
    await handler(makeReq({
      body: { header_format: 'IMAGE', header_media_asset_id: inboundId },
    }), res);
    expect(res._status).toBe(404);
    expect(res._body.error).toBe('media_asset_not_found');
    expect(mockImportLeadMedia).not.toHaveBeenCalled();
    expect(mockCreateMessageTemplate).not.toHaveBeenCalled();
  });

  it('TPLB-18: falha do exemplo devolve só o id de correlação', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const assetId = 'eeee0000-0000-0000-0000-000000000005';
    mockValidateMediaAsset.mockResolvedValueOnce({
      blob: new Blob([Uint8Array.from([1])]),
      mimeType: 'image/png',
      size: 1,
      mediaType: 'IMAGE',
    });
    mockUploadTemplateSample.mockResolvedValueOnce({ handle: '4::ok-handle' });
    const created = makeRes();
    await handler(makeReq({ body: { header_format: 'IMAGE', header_media_asset_id: assetId } }), created);
    expect(created._status).toBe(200);
    expect(created._body.diagnostic_id).toBeUndefined();
    expect(JSON.stringify(created._body)).not.toContain('4::ok-handle');

    mockValidateMediaAsset.mockResolvedValueOnce({
      blob: new Blob([Uint8Array.from([1])]),
      mimeType: 'image/png',
      size: 1,
      mediaType: 'IMAGE',
    });
    mockUploadTemplateSample.mockRejectedValueOnce(Object.assign(new Error(FAKE_TOKEN_PLAIN), {
      code: 'sample_upload_failed',
      publicMessage: 'A Meta recusou o arquivo de exemplo.',
    }));
    const failed = makeRes();
    await handler(makeReq({ body: { header_format: 'IMAGE', header_media_asset_id: assetId } }), failed);
    expect(failed._status).toBe(502);
    expect(failed._body.error).toBe('provider_error');
    expect(failed._body.message).toBe('A Meta recusou o arquivo de exemplo.');
    expect(failed._body.diagnostic_id).toMatch(/^mtd_[a-f0-9]{24}$/);
    expect(Object.keys(failed._body).sort()).toEqual(['diagnostic_id', 'error', 'message']);

    mockValidateMediaAsset.mockResolvedValueOnce({
      blob: new Blob([Uint8Array.from([1])]),
      mimeType: 'image/png',
      size: 1,
      mediaType: 'IMAGE',
    });
    mockUploadTemplateSample.mockRejectedValueOnce(Object.assign(new Error('up'), {
      code: 'sample_upload_failed',
      publicMessage: `recusado ${FAKE_TOKEN_PLAIN}`,
    }));
    const leaked = makeRes();
    await handler(makeReq({ body: { header_format: 'IMAGE', header_media_asset_id: assetId } }), leaked);
    expect(leaked._status).toBe(502);
    expect(leaked._body.error).toBe('sample_upload_failed');
    expect(leaked._body.message).toBeUndefined();
    expect(JSON.stringify(leaked._body)).not.toContain(FAKE_TOKEN_PLAIN);
    const logs = info.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(logs).not.toContain(FAKE_TOKEN_PLAIN);
    expect(logs).not.toContain('server-secret');
    expect(logs).not.toContain('4::ok-handle');
    info.mockRestore();
  });

  it('TPLB-12: timeout Graph não reenvia', async () => {
    mockCreateMessageTemplate.mockRejectedValue(Object.assign(new Error('timed out'), {
      code: 'graph_timeout',
    }));
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res._status).toBe(503);
    expect(res._body.error).toBe('provider_unavailable');
    expect(mockCreateMessageTemplate).toHaveBeenCalledTimes(1);
  });
});
