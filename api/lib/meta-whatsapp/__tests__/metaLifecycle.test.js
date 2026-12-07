import { createHmac } from 'crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { hashMetaUserId } from '../metaUserHash.js';
import { classifyBusinessToken } from '../readBusinessTokenIdentity.js';
import { deletionStatusHtml, readMetaSignedUser } from '../metaDeletionCallback.js';
import { revokeIfMetaAuthError } from '../revokeIfMetaAuthError.js';

const SECRET = 'app-secret-de-teste';
const HASH_KEY = 'k'.repeat(32);

function sign(payload, secret = SECRET) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${sig}.${body}`;
}

describe('digest e identidade', () => {
  const previous = process.env.META_USER_HASH_KEY_V1;

  afterEach(() => {
    if (previous === undefined) delete process.env.META_USER_HASH_KEY_V1;
    else process.env.META_USER_HASH_KEY_V1 = previous;
  });

  it('recusa chave ausente ou curta', () => {
    delete process.env.META_USER_HASH_KEY_V1;
    expect(hashMetaUserId('123')).toBeNull();
    process.env.META_USER_HASH_KEY_V1 = 'curta';
    expect(hashMetaUserId('123')).toBeNull();
  });

  it('gera o mesmo digest para o mesmo id e não aceita id não numérico', () => {
    process.env.META_USER_HASH_KEY_V1 = HASH_KEY;
    const first = hashMetaUserId('123456');
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(hashMetaUserId('123456')).toBe(first);
    expect(hashMetaUserId('abc')).toBeNull();
  });

  it('USER confirmado e outro tipo com user_id fica unconfirmed', () => {
    const base = {
      is_valid: true,
      app_id: '99',
      user_id: '42',
      granular_scopes: [{ scope: 'whatsapp_business_management', target_ids: ['1'] }],
    };
    expect(classifyBusinessToken({ ...base, type: 'USER' }, '99').identityStatus).toBe('confirmed');
    expect(classifyBusinessToken({ ...base, type: 'SYSTEM_USER' }, '99')).toMatchObject({
      ok: true,
      identityStatus: 'unconfirmed',
    });
    expect(classifyBusinessToken({ ...base, user_id: null }, '99').ok).toBe(false);
    expect(classifyBusinessToken({ ...base, is_valid: false }, '99').ok).toBe(false);
    expect(classifyBusinessToken({ ...base, app_id: 'outro' }, '99').ok).toBe(false);
  });
});

describe('signed request e página pública', () => {
  beforeEach(() => {
    process.env.META_APP_SECRET = SECRET;
    process.env.META_USER_HASH_KEY_V1 = HASH_KEY;
  });

  it('assinatura inválida não produz digest', () => {
    const result = readMetaSignedUser({ body: { signed_request: 'aa.bb' } });
    expect(result).toEqual({ ok: false, status: 400, error: 'invalid_signed_request' });
  });

  it('assinatura válida recente é fresh', () => {
    const signed = sign({
      algorithm: 'HMAC-SHA256',
      user_id: '123456',
      issued_at: Math.floor(Date.now() / 1000),
    });
    const result = readMetaSignedUser({ body: { signed_request: signed } });
    expect(result.ok).toBe(true);
    expect(result.fresh).toBe(true);
    expect(result.hash).toBe(hashMetaUserId('123456'));
  });

  it('página não revela empresa, telefone ou token', () => {
    const html = deletionStatusHtml({
      confirmation_code: 'A'.repeat(43),
      status: 'completed',
      created_at: '2026-12-07T00:00:00.000Z',
    });
    expect(html).toContain('Leads, conversas e histórico');
    expect(html).toContain('não declara exclusão integral');
    expect(html).not.toContain('company_id');
    expect(html).not.toContain('access_token');
    const unmatched = deletionStatusHtml({
      confirmation_code: 'B'.repeat(43),
      status: 'unmatched',
      created_at: '2026-12-07T00:00:00.000Z',
    });
    expect(unmatched).toContain('não foi concluída');
  });
});

describe('erro 190', () => {
  it('não revoga timeout, janela ou ciphertext ausente', async () => {
    const rpc = vi.fn();
    const svc = { rpc };
    expect(await revokeIfMetaAuthError(svc, {
      companyId: 'c', instanceId: 'i', accessTokenEnc: 'v1:a', error: { code: 'send_timeout', metaErrorCode: 190 },
    })).toBe(false);
    expect(await revokeIfMetaAuthError(svc, {
      companyId: 'c', instanceId: 'i', accessTokenEnc: 'v1:a', error: { code: 'send_failed', metaErrorCode: 131047 },
    })).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('revoga somente o ciphertext informado', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    const ok = await revokeIfMetaAuthError({ rpc }, {
      companyId: 'company',
      instanceId: 'instance',
      accessTokenEnc: 'v1:atual',
      error: { code: 'send_failed', metaErrorCode: 190 },
    });
    expect(ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith('rpc_revoke_meta_credential_if_current', {
      p_instance_id: 'instance',
      p_company_id: 'company',
      p_access_token_enc: 'v1:atual',
    });
  });
});
