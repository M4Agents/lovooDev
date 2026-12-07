import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSubscribe = vi.fn();
const mockList = vi.fn();
vi.mock('../graphClient.js', () => ({
  subscribeWabaApp: (...args) => mockSubscribe(...args),
  listWabaSubscribedAppIds: (...args) => mockList(...args),
}));
vi.mock('../config.js', () => ({
  getMetaServerConfig: () => ({ appId: 'app-lovoo' }),
}));

import { ensureWabaSubscribed } from '../ensureWabaSubscribed.js';

beforeEach(() => {
  vi.clearAllMocks();
  mockSubscribe.mockResolvedValue({ ok: true });
  mockList.mockResolvedValue(['app-lovoo']);
});

describe('ensureWabaSubscribed', () => {
  it('trata sucesso repetido como conclusão', async () => {

    await expect(ensureWabaSubscribed('token', '123')).resolves.toEqual({ ok: true });
    await expect(ensureWabaSubscribed('token', '123')).resolves.toEqual({ ok: true });
    expect(mockSubscribe).toHaveBeenCalledTimes(2);
    expect(mockList).toHaveBeenCalledTimes(2);
  });

  it('não conclui se o aplicativo não aparece na confirmação', async () => {
    mockList.mockResolvedValue(['outro-app']);

    await expect(ensureWabaSubscribed('token', '123')).resolves.toEqual({
      ok: false,
      status: 502,
      error: 'waba_subscribe_unconfirmed',
    });
  });

  it('timeout não é sucesso', async () => {
    const err = new Error('timeout');
    err.code = 'subscribe_timeout';
    mockSubscribe.mockRejectedValue(err);

    await expect(ensureWabaSubscribed('token', '123')).resolves.toEqual({
      ok: false,
      status: 503,
      error: 'provider_unavailable',
    });
  });
});
