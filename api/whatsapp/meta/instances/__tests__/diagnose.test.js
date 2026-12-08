import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSvc = { from: vi.fn(), rpc: vi.fn(), update: vi.fn() };
const mockGetSupabaseAdmin = vi.fn(() => mockSvc);

vi.mock('../../../../lib/automation/supabaseAdmin.js', () => ({
  getSupabaseAdmin: (...args) => mockGetSupabaseAdmin(...args),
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

const mockDiagnose = vi.fn();
vi.mock('../../../../lib/meta-whatsapp/demoMetaDiagnostics.js', async () => {
  const actual = await vi.importActual('../../../../lib/meta-whatsapp/demoMetaDiagnostics.js');
  return {
    ...actual,
    diagnoseDemoMeta: (...args) => mockDiagnose(...args),
  };
});

import handler from '../diagnose.js';
import { DEMO_COMPANY_ID, DEMO_INSTANCE_ID } from '../../../../lib/meta-whatsapp/demoMetaDiagnostics.js';

const OTHER_COMPANY = 'dddd0000-0000-0000-0000-000000000099';
const OTHER_INSTANCE = 'cccc0000-0000-0000-0000-000000000003';

function makeRes() {
  return {
    _status: null,
    _body: null,
    _headers: {},
    status(code) { this._status = code; return this; },
    json(body) { this._body = body; return this; },
    setHeader(key, value) { this._headers[key] = value; return this; },
  };
}

function chain(data, error = null) {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockValidateMetaCaller.mockResolvedValue({
    ok: true,
    userId: 'bbbb0000-0000-0000-0000-000000000002',
    companyId: DEMO_COMPANY_ID,
    role: 'admin',
  });
  mockSvc.from.mockImplementation((table) => {
    if (table === 'meta_whatsapp_instances') {
      return chain({ id: DEMO_INSTANCE_ID, phone_number_id: '1517701618089809', waba_id: '1871011883916122' });
    }
    if (table === 'meta_whatsapp_credentials') return chain({ access_token_enc: 'cipher' });
    throw new Error(table);
  });
  mockDecryptMetaToken.mockReturnValue('token-demo');
  mockDiagnose.mockResolvedValue({ ok: true, subscribed_apps: { available: true } });
});

describe('POST diagnose da Demo', () => {
  it('recusa outra empresa sem ler a credencial', async () => {
    mockValidateMetaCaller.mockResolvedValue({
      ok: true,
      companyId: OTHER_COMPANY,
      role: 'admin',
    });
    const res = makeRes();
    await handler({
      method: 'POST',
      body: { company_id: OTHER_COMPANY, instance_id: DEMO_INSTANCE_ID },
    }, res);

    expect(res._status).toBe(404);
    expect(res._body).toEqual({ error: 'instance_not_found' });
    expect(mockDecryptMetaToken).not.toHaveBeenCalled();
    expect(mockDiagnose).not.toHaveBeenCalled();
    expect(mockSvc.rpc).not.toHaveBeenCalled();
  });

  it('recusa outra instância da mesma empresa', async () => {
    const res = makeRes();
    await handler({
      method: 'POST',
      body: { company_id: DEMO_COMPANY_ID, instance_id: OTHER_INSTANCE },
    }, res);

    expect(res._status).toBe(404);
    expect(mockDiagnose).not.toHaveBeenCalled();
  });

  it('devolve o relatório sem o token', async () => {
    const res = makeRes();
    await handler({
      method: 'POST',
      body: { company_id: DEMO_COMPANY_ID, instance_id: DEMO_INSTANCE_ID },
    }, res);

    expect(res._status).toBe(200);
    expect(mockDecryptMetaToken).toHaveBeenCalledWith('cipher');
    expect(mockDiagnose).toHaveBeenCalledWith('token-demo', {
      wabaId: '1871011883916122',
      phoneNumberId: '1517701618089809',
    });
    expect(JSON.stringify(res._body)).not.toContain('token-demo');
    expect(mockSvc.rpc).not.toHaveBeenCalled();
  });
});
