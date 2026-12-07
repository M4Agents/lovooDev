import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../config.js', () => ({
  getMetaServerConfig: () => ({
    appId: '111',
    appSecret: 'secret',
    configId: '222',
    graphVersion: 'v26.0',
  }),
}));

import { readPhoneNumberStatus, subscribeWabaApp } from '../graphClient.js';

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

describe('inscrição da WABA', () => {
  it('envia POST sem override do webhook e aceita repetição', async () => {
    fetch.mockResolvedValue(jsonResponse({ success: true }));

    await subscribeWabaApp('token-falso', '123456');
    await subscribeWabaApp('token-falso', '123456');

    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetch.mock.calls) {
      expect(String(url)).toBe('https://graph.facebook.com/v26.0/123456/subscribed_apps');
      expect(options.method).toBe('POST');
      expect(options.body).toBeUndefined();
      expect(JSON.stringify(options)).not.toContain('override_callback');
      expect(options.headers.Authorization).toBe('Bearer token-falso');
    }
  });

  it('falha sem sucesso explícito e sem repetir dentro da mesma chamada', async () => {
    fetch.mockResolvedValue(jsonResponse({ success: false }));

    await expect(subscribeWabaApp('token-falso', '123456'))
      .rejects.toMatchObject({ code: 'subscribe_invalid_response' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('leitura de status do número', () => {
  it('consulta somente o status', async () => {
    fetch.mockResolvedValue(jsonResponse({ status: 'CONNECTED' }));

    const result = await readPhoneNumberStatus('token-falso', '987654');

    expect(result).toEqual({ status: 'CONNECTED' });
    const [url, options] = fetch.mock.calls[0];
    expect(String(url)).toBe('https://graph.facebook.com/v26.0/987654?fields=status');
    expect(options.method).toBe('GET');
    expect(options.body).toBeUndefined();
  });

  it('não transforma erro da Graph em status operacional', async () => {
    fetch.mockResolvedValue(jsonResponse({ error: { code: 190, message: 'segredo' } }, 401));

    await expect(readPhoneNumberStatus('token-falso', '987654'))
      .rejects.toMatchObject({ code: 'phone_status_failed', metaErrorCode: 190 });
  });
});
