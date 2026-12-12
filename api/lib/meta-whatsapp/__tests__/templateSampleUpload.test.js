import { describe, expect, it, vi } from 'vitest';
import { uploadTemplateSample } from '../templateSampleUpload.js';

const TOKEN = 'EAA-system-user-token';
const APP_ID = '1234567890';

function jsonResponse(body, ok = true) {
  return { ok, json: async () => body };
}

describe('uploadTemplateSample', () => {
  it('abre a sessão com o token só na query e envia os bytes pelo header', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: 'upload:sessao123' }))
      .mockResolvedValueOnce(jsonResponse({ h: '4::handle' }));
    const bytes = Uint8Array.from([1, 2, 3, 4]);
    const result = await uploadTemplateSample({
      token: TOKEN,
      appId: APP_ID,
      graphVersion: 'v26.0',
      mediaType: 'IMAGE',
      mimeType: 'image/jpeg',
      bytes,
      fetchImpl,
    });
    expect(result).toEqual({ handle: '4::handle' });
    const sessionUrl = fetchImpl.mock.calls[0][0];
    expect(String(sessionUrl)).toBe(
      `https://graph.facebook.com/v26.0/${APP_ID}/uploads?file_name=sample.jpg&file_length=4&file_type=image%2Fjpeg&access_token=${TOKEN}`,
    );
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(fetchImpl.mock.calls[1][1].headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(fetchImpl.mock.calls[1][1].headers['Content-Type']).toBe('image/jpeg');
    expect(result.handle).not.toContain(TOKEN);
    expect(String(fetchImpl.mock.calls[1][0])).toBe('https://graph.facebook.com/v26.0/upload:sessao123');
    expect(fetchImpl.mock.calls[1][1].headers.file_offset).toBe('0');
    expect(fetchImpl.mock.calls[1][1].body).toBe(bytes);
  });

  it('falha de sessão, falha de envio e timeout não devolvem o token', async () => {
    const session = vi.fn().mockResolvedValue(jsonResponse({
      error: { message: `(#200) The user must be an administrator of the app. ${TOKEN}` },
    }, false));
    await expect(uploadTemplateSample({
      token: TOKEN, appId: APP_ID, graphVersion: 'v26.0', mediaType: 'DOCUMENT',
      mimeType: 'application/pdf', bytes: Uint8Array.from([1]), fetchImpl: session,
    })).rejects.toMatchObject({ code: 'sample_upload_session_failed' });
    await uploadTemplateSample({
      token: TOKEN, appId: APP_ID, graphVersion: 'v26.0', mediaType: 'DOCUMENT',
      mimeType: 'application/pdf', bytes: Uint8Array.from([1]), fetchImpl: session,
    }).catch((err) => {
      expect(err.publicMessage).toBeUndefined();
      expect(JSON.stringify(err)).not.toContain(TOKEN);
    });

    const explained = vi.fn().mockResolvedValue(jsonResponse({
      error: { message: '(#200) O usuário precisa ser administrador do aplicativo.' },
    }, false));
    await expect(uploadTemplateSample({
      token: TOKEN, appId: APP_ID, graphVersion: 'v26.0', mediaType: 'IMAGE',
      mimeType: 'image/png', bytes: Uint8Array.from([1]), fetchImpl: explained,
    })).rejects.toMatchObject({
      code: 'sample_upload_session_failed',
      publicMessage: '(#200) O usuário precisa ser administrador do aplicativo.',
    });

    const upload = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: 'upload:abc' }))
      .mockResolvedValueOnce(jsonResponse({}, false));
    await expect(uploadTemplateSample({
      token: TOKEN, appId: APP_ID, graphVersion: 'v26.0', mediaType: 'VIDEO',
      mimeType: 'video/mp4', bytes: Uint8Array.from([1]), fetchImpl: upload,
    })).rejects.toMatchObject({ code: 'sample_upload_failed' });

    const timeout = vi.fn().mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    await expect(uploadTemplateSample({
      token: TOKEN, appId: APP_ID, graphVersion: 'v26.0', mediaType: 'IMAGE',
      mimeType: 'image/png', bytes: Uint8Array.from([1]), fetchImpl: timeout,
    })).rejects.toMatchObject({ code: 'sample_upload_timeout' });
  });

  it('recusa MIME incompatível antes da rede e ignora sessão que não é da Graph', async () => {
    const fetchImpl = vi.fn();
    await expect(uploadTemplateSample({
      token: TOKEN, appId: APP_ID, graphVersion: 'v26.0', mediaType: 'VIDEO',
      mimeType: 'video/3gpp', bytes: Uint8Array.from([1]), fetchImpl,
    })).rejects.toMatchObject({ code: 'media_asset_type_unsupported' });
    expect(fetchImpl).not.toHaveBeenCalled();

    const redirected = vi.fn().mockResolvedValue(jsonResponse({ id: 'https://evil.test/upload' }));
    await expect(uploadTemplateSample({
      token: TOKEN, appId: APP_ID, graphVersion: 'v26.0', mediaType: 'IMAGE',
      mimeType: 'image/png', bytes: Uint8Array.from([1]), fetchImpl: redirected,
    })).rejects.toMatchObject({ code: 'sample_upload_session_failed' });
    expect(redirected).toHaveBeenCalledTimes(1);

    const signed = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: 'upload:abc=?sig=ARZqk' }))
      .mockResolvedValueOnce(jsonResponse({ h: '4::signed' }));
    const signedResult = await uploadTemplateSample({
      token: TOKEN, appId: APP_ID, graphVersion: 'v26.0', mediaType: 'IMAGE',
      mimeType: 'image/png', bytes: Uint8Array.from([1]), fetchImpl: signed,
    });
    expect(signedResult).toEqual({ handle: '4::signed' });
    expect(String(signed.mock.calls[1][0])).toBe('https://graph.facebook.com/v26.0/upload:abc=?sig=ARZqk');
    expect(String(signed.mock.calls[1][0])).not.toContain(TOKEN);
    expect(signed.mock.calls[1][1].headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(signed.mock.calls[1][1].headers['Content-Type']).toBe('image/png');

    const longHandle = `4::${'a'.repeat(3000)}`;
    const longUpload = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: 'upload:longo123' }))
      .mockResolvedValueOnce(jsonResponse({ h: longHandle }));
    const longResult = await uploadTemplateSample({
      token: TOKEN, appId: APP_ID, graphVersion: 'v26.0', mediaType: 'IMAGE',
      mimeType: 'image/jpeg', bytes: Uint8Array.from([1]), fetchImpl: longUpload,
    });
    expect(longResult.handle).toBe(longHandle);
  });
});
