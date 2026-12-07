import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockListTemplates = vi.fn();
vi.mock('../graphClient.js', () => ({
  listMessageTemplates: (...args) => mockListTemplates(...args),
}));

import { syncInitialCatalog } from '../syncInitialCatalog.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('syncInitialCatalog', () => {
  it('aceita lista vazia de templates', async () => {
    mockListTemplates.mockResolvedValue({ templates: [], nextCursor: null });

    const result = await syncInitialCatalog('token', '123', '456', ['456', '789']);

    expect(result).toEqual({ ok: true });
    expect(mockListTemplates).toHaveBeenCalledWith('token', '123', { status: null, limit: 1 });
  });

  it('não consulta templates se o número não está na lista da WABA', async () => {
    const result = await syncInitialCatalog('token', '123', '456', ['789']);

    expect(result).toEqual({ ok: false, status: 409, error: 'phone_not_in_waba' });
    expect(mockListTemplates).not.toHaveBeenCalled();
  });

  it('timeout não é tratado como catálogo vazio', async () => {
    const err = new Error('timeout');
    err.code = 'graph_timeout';
    mockListTemplates.mockRejectedValue(err);

    const result = await syncInitialCatalog('token', '123', '456', ['456']);

    expect(result).toEqual({ ok: false, status: 503, error: 'provider_unavailable' });
  });
});
