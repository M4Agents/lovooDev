import { describe, expect, it, vi } from 'vitest';
import { graphSampleHandleError } from '../templateSampleHandle.js';
import { uploadTemplateSample } from '../templateSampleUpload.js';
import { openSampleDiagnostic } from '../templateSampleDiagnostics.js';

const TOKEN = 'EAA-system-user-token';
const APP_ID = '1234567890';

function jsonResponse(body, ok = true) {
  return { ok, status: ok ? 200 : 400, json: async () => body };
}

async function acceptUpload(handle, mediaType, mimeType) {
  const fetchImpl = vi.fn()
    .mockResolvedValueOnce(jsonResponse({ id: 'upload:sessao123' }))
    .mockResolvedValueOnce(jsonResponse({ h: handle }));
  const write = vi.fn();
  const result = await uploadTemplateSample({
    token: TOKEN,
    appId: APP_ID,
    graphVersion: 'v26.0',
    mediaType,
    mimeType,
    bytes: Uint8Array.from([1, 2, 3]),
    fetchImpl,
    diagnostic: openSampleDiagnostic([TOKEN], write),
  });
  expect(write).not.toHaveBeenCalled();
  expect(fetchImpl.mock.calls[1][1].headers.Authorization).toBe(`Bearer ${TOKEN}`);
  expect(fetchImpl.mock.calls[1][1].headers['Content-Type']).toBe(mimeType);
  expect(fetchImpl.mock.calls[1][1].headers.file_offset).toBe('0');
  expect(fetchImpl.mock.calls[1][1].body).toEqual(Uint8Array.from([1, 2, 3]));
  return result.handle;
}

describe('graphSampleHandleError', () => {
  const handle623 = `4::${'a'.repeat(620)}`;
  const handleMax = `4::${'b'.repeat(16381)}`;
  const handleOver = `4::${'c'.repeat(16382)}`;

  it('aceita o handle opaco e preserva o valor', () => {
    expect(handle623).toHaveLength(623);
    expect(handleMax).toHaveLength(16384);
    expect(handleOver).toHaveLength(16385);
    const accepted = [
      handle623,
      '4::ab cd',
      '4::https://cdn.meta.test/arquivo',
      handleMax,
    ];
    for (const handle of accepted) {
      expect(graphSampleHandleError(handle, [TOKEN])).toBeNull();
    }
    expect(graphSampleHandleError(handleOver, [TOKEN])).toBe('exceeds_max_length');
    expect(graphSampleHandleError('   ', [TOKEN])).toBe('empty');
    expect(graphSampleHandleError('', [TOKEN])).toBe('empty');
    expect(graphSampleHandleError(12, [TOKEN])).toBe('invalid_type');
    expect(graphSampleHandleError(`4::${TOKEN}`, [TOKEN])).toBe('credential_detected');
  });

  it('imagem, vídeo e documento devolvem o mesmo h da Graph', async () => {
    const cases = [
      ['IMAGE', 'image/png', handle623],
      ['VIDEO', 'video/mp4', '4::ab cd'],
      ['DOCUMENT', 'application/pdf', '4::https://cdn.meta.test/arquivo'],
    ];
    for (const [mediaType, mimeType, handle] of cases) {
      expect(await acceptUpload(handle, mediaType, mimeType)).toBe(handle);
    }
    expect(await acceptUpload(handleMax, 'IMAGE', 'image/jpeg')).toBe(handleMax);
  });
});
