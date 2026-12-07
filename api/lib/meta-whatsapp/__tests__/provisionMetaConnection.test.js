import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockRegister = vi.fn();
const mockSubscribe = vi.fn();
const mockSync = vi.fn();

vi.mock('../registerStoredMetaPhone.js', () => ({
  registerStoredMetaPhone: (...args) => mockRegister(...args),
}));
vi.mock('../ensureWabaSubscribed.js', () => ({
  ensureWabaSubscribed: (...args) => mockSubscribe(...args),
}));
vi.mock('../syncInitialCatalog.js', () => ({
  syncInitialCatalog: (...args) => mockSync(...args),
}));

import { provisionMetaConnection } from '../provisionMetaConnection.js';

const svc = { from: vi.fn() };
const input = {
  companyId: 'company-1',
  instanceId: 'instance-1',
  accessToken: 'token-nao-logar',
  wabaId: '123',
  phoneNumberId: '456',
  knownPhoneIds: ['456'],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRegister.mockResolvedValue({ ok: true });
  mockSubscribe.mockResolvedValue({ ok: true });
  mockSync.mockResolvedValue({ ok: true });
});

describe('provisionMetaConnection', () => {
  it('retoma inscrição e catálogo quando o número já tem PIN', async () => {
    mockRegister.mockResolvedValue({ ok: false, status: 409, error: 'already_registered' });

    const result = await provisionMetaConnection(svc, input);

    expect(result).toEqual({ ok: true });
    expect(mockRegister).toHaveBeenCalledWith(svc, {
      companyId: 'company-1',
      instanceId: 'instance-1',
    });
    expect(mockSubscribe).toHaveBeenCalledWith('token-nao-logar', '123');
    expect(mockSync).toHaveBeenCalledWith('token-nao-logar', '123', '456', ['456']);
    expect(svc.from).not.toHaveBeenCalled();
  });

  it('não inscreve nem sincroniza se o registro falha', async () => {
    mockRegister.mockResolvedValue({ ok: false, status: 502, error: 'registration_failed' });

    const result = await provisionMetaConnection(svc, input);

    expect(result).toEqual({ ok: false, status: 502, error: 'registration_failed' });
    expect(mockSubscribe).not.toHaveBeenCalled();
    expect(mockSync).not.toHaveBeenCalled();
  });

  it('não sincroniza se a inscrição falha e não apaga a instância', async () => {
    mockSubscribe.mockResolvedValue({ ok: false, status: 503, error: 'provider_unavailable' });

    const result = await provisionMetaConnection(svc, input);

    expect(result.error).toBe('provider_unavailable');
    expect(mockSync).not.toHaveBeenCalled();
    expect(svc.from).not.toHaveBeenCalled();
  });

  it('segunda chamada usa a mesma instância', async () => {
    await provisionMetaConnection(svc, input);
    await provisionMetaConnection(svc, input);

    expect(mockRegister).toHaveBeenNthCalledWith(2, svc, {
      companyId: 'company-1',
      instanceId: 'instance-1',
    });
  });
});
