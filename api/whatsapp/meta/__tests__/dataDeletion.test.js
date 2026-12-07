import { createHmac } from 'crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
const from = vi.fn();
vi.mock('../../../lib/automation/supabaseAdmin.js', () => ({
  getSupabaseAdmin: () => ({ rpc, from }),
}));

import deletion from '../data-deletion/index.js';
import deauthorize from '../deauthorize.js';
import status from '../data-deletion/status.js';

const SECRET = 'app-secret-de-teste';
const HASH_KEY = 'k'.repeat(32);

function sign(payload, secret = SECRET) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${sig}.${body}`;
}

function res() {
  return {
    _status: 0,
    _body: null,
    _headers: {},
    status(code) { this._status = code; return this; },
    json(body) { this._body = body; return this; },
    send(body) { this._body = body; return this; },
    setHeader(name, value) { this._headers[name] = value; },
  };
}

describe('callbacks Meta', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.META_APP_SECRET = SECRET;
    process.env.META_USER_HASH_KEY_V1 = HASH_KEY;
  });

  it('exclusão sem correspondência devolve protocolo e não diz que terminou', async () => {
    rpc.mockResolvedValue({
      data: [{ confirmation_code: 'C'.repeat(43), status: 'unmatched' }],
      error: null,
    });
    const response = res();
    await deletion({
      method: 'POST',
      body: { signed_request: sign({ algorithm: 'HMAC-SHA256', user_id: '555', issued_at: Math.floor(Date.now() / 1000) }) },
      headers: { host: 'app.lovoocrm.com' },
    }, response);
    expect(response._status).toBe(200);
    expect(response._body.confirmation_code).toHaveLength(43);
    expect(response._body.url).toContain('https://app.lovoocrm.com/api/whatsapp/meta/data-deletion/status?code=');
    expect(JSON.stringify(response._body)).not.toContain('555');
  });

  it('replay antigo devolve o protocolo existente', async () => {
    from.mockReturnValue({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { confirmation_code: 'D'.repeat(43) }, error: null }),
          }),
        }),
      }),
    });
    const response = res();
    await deletion({
      method: 'POST',
      body: {
        signed_request: sign({
          algorithm: 'HMAC-SHA256',
          user_id: '555',
          issued_at: Math.floor(Date.now() / 1000) - 7200,
        }),
      },
      headers: { host: 'app.lovoocrm.com' },
    }, response);
    expect(response._status).toBe(200);
    expect(response._body.confirmation_code).toBe('D'.repeat(43));
    expect(rpc).not.toHaveBeenCalled();
  });

  it('pedido antigo sem protocolo não grava exclusão', async () => {
    from.mockReturnValue({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }),
    });
    const response = res();
    await deletion({
      method: 'POST',
      body: {
        signed_request: sign({
          algorithm: 'HMAC-SHA256',
          user_id: '555',
          issued_at: Math.floor(Date.now() / 1000) - 7200,
        }),
      },
      headers: { host: 'evil.example' },
    }, response);
    expect(response._status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('assinatura de outro segredo é recusada', async () => {
    const response = res();
    await deletion({
      method: 'POST',
      body: { signed_request: sign({ algorithm: 'HMAC-SHA256', user_id: '555', issued_at: Math.floor(Date.now() / 1000) }, 'outro') },
      headers: {},
    }, response);
    expect(response._status).toBe(400);
  });

  it('desautorização revoga o ciphertext e conserva o caminho para exclusão posterior', async () => {
    from.mockImplementation((table) => {
      if (table === 'meta_whatsapp_credentials') {
        return {
          select: () => ({
            eq: async () => ({
              data: [{
                instance_id: 'inst',
                access_token_enc: 'v1:atual',
                meta_user_bound_at: new Date(Date.now() - 60_000).toISOString(),
              }],
              error: null,
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            is: () => ({
              maybeSingle: async () => ({ data: { id: 'inst', company_id: 'company' }, error: null }),
            }),
          }),
        }),
      };
    });
    rpc.mockResolvedValue({ data: true, error: null });
    const response = res();
    await deauthorize({
      method: 'POST',
      body: { signed_request: sign({ algorithm: 'HMAC-SHA256', user_id: '555', issued_at: Math.floor(Date.now() / 1000) }) },
    }, response);
    expect(response._status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('rpc_revoke_meta_credential_if_current', {
      p_instance_id: 'inst',
      p_company_id: 'company',
      p_access_token_enc: 'v1:atual',
    });
  });

  it('desautorização anterior à reconexão não revoga o token novo', async () => {
    from.mockImplementation((table) => {
      if (table === 'meta_whatsapp_credentials') {
        return {
          select: () => ({
            eq: async () => ({
              data: [{
                instance_id: 'inst',
                access_token_enc: 'v1:novo',
                meta_user_bound_at: new Date().toISOString(),
              }],
              error: null,
            }),
          }),
        };
      }
      return { select: () => ({ eq: () => ({ is: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) };
    });
    const response = res();
    await deauthorize({
      method: 'POST',
      body: {
        signed_request: sign({
          algorithm: 'HMAC-SHA256',
          user_id: '555',
          issued_at: Math.floor(Date.now() / 1000) - 120,
        }),
      },
    }, response);
    expect(response._status).toBe(200);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('página pública de código inexistente não vaza dados', async () => {
    from.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    });
    const response = res();
    await status({ method: 'GET', query: { code: 'E'.repeat(43) } }, response);
    expect(response._status).toBe(404);
    expect(JSON.stringify(response._body)).not.toContain('company');
  });

  it('página concluída explica a retenção comercial', async () => {
    from.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              confirmation_code: 'F'.repeat(43),
              status: 'completed',
              created_at: '2026-12-07T00:00:00.000Z',
            },
            error: null,
          }),
        }),
      }),
    });
    const response = res();
    await status({ method: 'GET', query: { code: 'F'.repeat(43) } }, response);
    expect(response._status).toBe(200);
    expect(response._body).toContain('Leads, conversas e histórico');
    expect(response._body).not.toContain('meta_user');
  });
});
