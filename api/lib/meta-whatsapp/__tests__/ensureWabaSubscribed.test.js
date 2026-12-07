import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSubscribe = vi.fn();
vi.mock('../graphClient.js', () => ({
  subscribeWabaApp: (...args) => mockSubscribe(...args),
}));

import { ensureWabaSubscribed } from '../ensureWabaSubscribed.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ensureWabaSubscribed', () => {
  it('trata sucesso repetido como conclusão', async () => {
    mockSubscribe.mockResolvedValue({ ok: true });

    await expect(ensureWabaSubscribed('token', '123')).resolves.toEqual({ ok: true });
    await expect(ensureWabaSubscribed('token', '123')).resolves.toEqual({ ok: true });
    expect(mockSubscribe).toHaveBeenCalledTimes(2);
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
