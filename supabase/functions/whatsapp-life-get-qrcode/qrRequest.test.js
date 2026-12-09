import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleQrCodeRequest } from './qrRequest.js';

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMPANY = '11111111-1111-4111-8111-111111111111';
const PARENT = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const INSTANCE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DB_TOKEN = 'db-credential-fixture';
const BROWSER_TOKEN = 'browser-credential-fixture';

function request(method, body, authorization) {
  const headers = { 'Content-Type': 'application/json' };
  if (authorization !== undefined) headers.Authorization = authorization;
  return new Request('https://local.test/functions/v1/whatsapp-life-get-qrcode', {
    method,
    headers,
    body: method === 'GET' || method === 'OPTIONS' ? undefined : JSON.stringify(body ?? {}),
  });
}

function roleQuery(state) {
  const filters = [];
  const builder = {
    select() { return builder; },
    eq(column, value) { filters.push(['eq', column, value]); return builder; },
    in(column, value) { filters.push(['in', column, value]); return builder; },
    then(resolve, reject) {
      const companyId = filters.find((item) => item[0] === 'eq' && item[1] === 'company_id')?.[2];
      const allowed = filters.find((item) => item[0] === 'in' && item[1] === 'role')?.[2];
      let rows = state.roles[companyId] || [];
      if (allowed) rows = rows.filter((row) => allowed.includes(row.role));
      const result = state.roleError ? { data: null, error: { message: 'falha' } } : { data: rows, error: null };
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return builder;
}

function createState(overrides = {}) {
  return {
    user: { id: USER },
    userError: null,
    instance: {
      id: INSTANCE,
      company_id: COMPANY,
      status: 'disconnected',
      deleted_at: null,
      provider_instance_id: 'inst-1',
      qr_code: null,
      qr_expires_at: null,
      assigned_user_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      available_to_all: false,
    },
    instanceError: null,
    roles: { [COMPANY]: [{ role: 'admin' }] },
    parentId: null,
    companyMissing: false,
    token: DB_TOKEN,
    tokenReads: 0,
    serviceCreated: 0,
    userTokens: [],
    fetches: [],
    rpcs: [],
    fetchStatus: 200,
    fetchBody: { success: true, data: { qrcode: 'qr-fixture', paircode: 'PAIR1' } },
    fetchThrows: false,
    rpcError: null,
    now: '2026-12-09T15:00:00.000Z',
    ...overrides,
  };
}

function depsFor(state) {
  const userClient = {
    auth: { getUser: async () => ({ data: { user: state.user }, error: state.userError }) },
    from() {
      const builder = {
        select() { return builder; },
        eq() { return builder; },
        maybeSingle: async () => ({ data: state.instance, error: state.instanceError }),
      };
      return builder;
    },
  };
  const service = {
    from(table) {
      if (table === 'companies') {
        const builder = {
          select() { return builder; },
          eq() { return builder; },
          maybeSingle: async () => ({
            data: state.companyMissing ? null : { id: state.instance.company_id, parent_company_id: state.parentId },
            error: null,
          }),
        };
        return builder;
      }
      if (table === 'whatsapp_life_instances') {
        const builder = {
          select() { state.tokenReads += 1; return builder; },
          eq() { return builder; },
          is() { return builder; },
          maybeSingle: async () => ({ data: { provider_token: state.token }, error: null }),
        };
        return builder;
      }
      return roleQuery(state);
    },
    rpc: async (name, args) => {
      state.rpcs.push({ name, args });
      return { data: null, error: state.rpcError };
    },
  };
  return {
    createUserClient(token) {
      state.userTokens.push(token);
      return userClient;
    },
    createServiceClient() {
      state.serviceCreated += 1;
      return service;
    },
    fetch: async (url, init) => {
      state.fetches.push({ url, init });
      if (state.fetchThrows) throw new Error('timeout');
      return { ok: state.fetchStatus >= 200 && state.fetchStatus < 300, status: state.fetchStatus, json: async () => state.fetchBody };
    },
    now: () => new Date(state.now),
  };
}

async function call(state, method = 'POST', body = { instance_id: INSTANCE }, authorization = 'Bearer session-fixture') {
  const response = await handleQrCodeRequest(request(method, body, authorization), depsFor(state));
  return { status: response.status, body: await response.json() };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('whatsapp-life-get-qrcode', () => {
  it('rejeita Authorization ausente sem consultar credencial', async () => {
    const state = createState();
    const response = await handleQrCodeRequest(request('POST', { instance_id: INSTANCE }), depsFor(state));
    expect(response.status).toBe(401);
    expect(state.serviceCreated).toBe(0);
    expect(state.tokenReads).toBe(0);
    expect(state.fetches).toHaveLength(0);
  });

  it('rejeita token inválido e token expirado', async () => {
    const invalid = createState({ user: null, userError: { message: 'invalid' } });
    const expired = createState({ user: null, userError: { message: 'jwt expired' } });
    expect((await call(invalid)).status).toBe(401);
    expect((await call(expired)).status).toBe(401);
    expect(invalid.tokenReads + expired.tokenReads).toBe(0);
    expect(invalid.fetches.length + expired.fetches.length).toBe(0);
  });

  it('entrega QR ao usuário autenticado e autorizado', async () => {
    const state = createState();
    const result = await call(state);
    expect(result.status).toBe(200);
    expect(result.body.data.qrcode).toBe('qr-fixture');
    expect(result.body.data.paircode).toBe('PAIR1');
    expect(state.fetches[0].url).toBe('https://lovoo.uazapi.com/instance/inst-1/qrcode');
    expect(state.fetches[0].init.redirect).toBe('manual');
    expect(state.rpcs[0].args).toEqual({
      p_instance_id: INSTANCE,
      p_status: 'qr_pending',
      p_qr_code: 'qr-fixture',
    });
  });

  it('nega membership inativa, empresa não autorizada e instância de outra empresa', async () => {
    const inactive = createState({ roles: { [COMPANY]: [] } });
    const hidden = createState({ instance: null });
    const other = createState({
      instance: { ...createState().instance, company_id: OTHER },
      roles: {},
    });
    expect((await call(inactive)).body.error).toBe('not_found');
    expect((await call(hidden)).status).toBe(404);
    expect(hidden.serviceCreated).toBe(0);
    expect((await call(other)).status).toBe(404);
    expect(inactive.tokenReads + hidden.tokenReads + other.tokenReads).toBe(0);
    expect(inactive.fetches.length + hidden.fetches.length + other.fetches.length).toBe(0);
    expect(inactive.rpcs.length + hidden.rpcs.length + other.rpcs.length).toBe(0);
  });

  it('nega instância excluída antes da credencial', async () => {
    const state = createState();
    state.instance.deleted_at = '2026-12-09T14:00:00.000Z';
    const result = await call(state);
    expect(result.status).toBe(404);
    expect(state.serviceCreated).toBe(0);
    expect(state.tokenReads).toBe(0);
  });

  it('nega partner sem assignment e partner com assignment', async () => {
    const absent = createState({ roles: { [COMPANY]: [] } });
    const assigned = createState({ roles: { [COMPANY]: [{ role: 'partner' }] } });
    expect((await call(absent)).status).toBe(404);
    expect((await call(assigned)).status).toBe(403);
    expect(assigned.tokenReads).toBe(0);
    expect(assigned.fetches).toHaveLength(0);
    expect(assigned.rpcs).toHaveLength(0);
  });

  it('nega pai admin e permite pai system_admin', async () => {
    const invalid = createState({ roles: { [COMPANY]: [], [PARENT]: [{ role: 'admin' }] }, parentId: PARENT });
    const valid = createState({ roles: { [COMPANY]: [], [PARENT]: [{ role: 'system_admin' }] }, parentId: PARENT });
    expect((await call(invalid)).status).toBe(404);
    expect((await call(valid)).status).toBe(200);
    expect(invalid.tokenReads).toBe(0);
    expect(valid.fetches).toHaveLength(1);
  });

  it('permite seller e mantém instância restrita no contrato atual', async () => {
    const seller = createState({ roles: { [COMPANY]: [{ role: 'seller' }] } });
    const result = await call(seller);
    expect(result.status).toBe(200);
    expect(seller.instance.available_to_all).toBe(false);
  });

  it('ignora credencial e host enviados pelo navegador', async () => {
    const state = createState();
    await call(state, 'POST', {
      instance_id: INSTANCE,
      provider_token: BROWSER_TOKEN,
      url: 'https://evil.example/qrcode',
      company_id: OTHER,
    });
    expect(state.fetches[0].init.headers.token).toBe(DB_TOKEN);
    expect(state.fetches[0].url).toBe('https://lovoo.uazapi.com/instance/inst-1/qrcode');
    expect(state.rpcs[0].args.p_provider_token).toBeUndefined();
  });

  it('devolve QR em cache ao autorizado e não o registra', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const state = createState();
    state.instance.qr_code = 'cached-qr-fixture';
    state.instance.qr_expires_at = '2026-12-09T15:05:00.000Z';
    const result = await call(state);
    expect(result.body.data.qrcode).toBe('cached-qr-fixture');
    expect(state.tokenReads).toBe(0);
    expect(state.fetches).toHaveLength(0);
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(JSON.stringify(result.body)).not.toContain(DB_TOKEN);
  });

  it('não propaga credencial em erro externo nem segue redirect', async () => {
    const leaked = createState({
      fetchStatus: 500,
      fetchBody: { success: false, error: `falha ${DB_TOKEN}`, token: DB_TOKEN },
    });
    const redirect = createState({ fetchStatus: 302, fetchBody: { token: DB_TOKEN } });
    const leakedResult = await call(leaked);
    const redirectResult = await call(redirect);
    expect(leakedResult.status).toBe(502);
    expect(redirectResult.status).toBe(502);
    expect(JSON.stringify(leakedResult.body)).not.toContain(DB_TOKEN);
    expect(JSON.stringify(redirectResult.body)).not.toContain(DB_TOKEN);
    expect(leaked.rpcs.length + redirect.rpcs.length).toBe(0);
  });

  it('não executa operação no preflight e preserva falhas controladas', async () => {
    const state = createState();
    const options = await handleQrCodeRequest(request('OPTIONS', {}, 'Bearer session-fixture'), depsFor(state));
    expect(options.status).toBe(200);
    expect(await options.text()).toBe('ok');
    expect(state.serviceCreated).toBe(0);
    const provider = createState({ fetchThrows: true });
    const admin = createState({ rpcError: { message: `sql ${DB_TOKEN}` } });
    const connected = createState();
    connected.instance.status = 'connected';
    expect((await call(provider)).body.error).toBe('provider_request_failed');
    const adminResult = await call(admin);
    expect(adminResult.body.error).toBe('unexpected_error');
    expect(JSON.stringify(adminResult.body)).not.toContain(DB_TOKEN);
    expect((await call(connected)).body.error).toBe('already_connected');
    expect(connected.fetches).toHaveLength(0);
    expect(provider.rpcs).toHaveLength(0);
  });

  it('recusa caminho de provedor inválido sem ler a credencial', async () => {
    const state = createState();
    state.instance.provider_instance_id = '../admin';
    const result = await call(state);
    expect(result.status).toBe(422);
    expect(state.tokenReads).toBe(0);
    expect(state.fetches).toHaveLength(0);
  });
});
