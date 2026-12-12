import { describe, expect, it, vi } from 'vitest';
import { uploadTemplateSample } from '../templateSampleUpload.js';
import {
  DIAGNOSTIC_FIELDS,
  DIAGNOSTIC_LOG_PREFIX,
  formatSampleDiagnostic,
  openSampleDiagnostic,
} from '../templateSampleDiagnostics.js';

const TOKEN = 'EAA-system-user-token';
const APP_SECRET = 'app-secret-value-not-real';
const APP_ID = '1234567890';
const SESSION = 'upload:sessao-secreta';
const HANDLE = `4::${'a'.repeat(80)}`;

function jsonResponse(body, ok = true, status = ok ? 200 : 400) {
  return { ok, status, json: async () => body };
}

function harness(secrets = [TOKEN, APP_SECRET]) {
  const write = vi.fn();
  const diagnostic = openSampleDiagnostic(secrets, write);
  return { write, diagnostic };
}

function records(write) {
  return write.mock.calls.map((call) => {
    const line = String(call[0]);
    expect(line.startsWith(`${DIAGNOSTIC_LOG_PREFIX} `)).toBe(true);
    const record = JSON.parse(line.slice(DIAGNOSTIC_LOG_PREFIX.length + 1));
    expect(Object.keys(record).every((key) => DIAGNOSTIC_FIELDS.includes(key))).toBe(true);
    return { line, record };
  });
}

function expectNoSecrets(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  expect(text).not.toContain(TOKEN);
  expect(text).not.toContain(APP_SECRET);
  expect(text).not.toContain('access_token');
  expect(text).not.toContain('app_secret');
  expect(text).not.toContain('Bearer');
  expect(text).not.toContain('Authorization');
  expect(text).not.toContain(SESSION);
  expect(text).not.toContain(HANDLE);
  expect(text).not.toContain('https://');
  expect(text).not.toContain('upload:');
}

async function capture(upload) {
  try {
    return { result: await upload };
  } catch (error) {
    return { error };
  }
}

function baseInput(fetchImpl, diagnostic, overrides = {}) {
  return {
    token: TOKEN,
    appId: APP_ID,
    graphVersion: 'v26.0',
    mediaType: 'IMAGE',
    mimeType: 'image/jpeg',
    bytes: Uint8Array.from([1, 2, 3, 4]),
    fetchImpl,
    diagnostic,
    ...overrides,
  };
}

describe('diagnóstico do upload de exemplo', () => {
  it('sucesso preserva a chamada e não escreve log', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: SESSION }))
      .mockResolvedValueOnce(jsonResponse({ h: '4::handle' }));
    const { write, diagnostic } = harness();
    const bytes = Uint8Array.from([9, 8, 7]);
    const result = await uploadTemplateSample(baseInput(fetchImpl, diagnostic, { bytes }));
    expect(result).toEqual({ handle: '4::handle' });
    expect(write).not.toHaveBeenCalled();
    expect(String(fetchImpl.mock.calls[0][0])).toBe(
      `https://graph.facebook.com/v26.0/${APP_ID}/uploads?file_name=sample.jpg&file_length=3&file_type=image%2Fjpeg&access_token=${TOKEN}`,
    );
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(fetchImpl.mock.calls[1][1].headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(fetchImpl.mock.calls[1][1].headers['Content-Type']).toBe('image/jpeg');
    expect(fetchImpl.mock.calls[1][1].headers.file_offset).toBe('0');
    expect(fetchImpl.mock.calls[1][1].body).toBe(bytes);
    expect(String(fetchImpl.mock.calls[1][0])).toBe(`https://graph.facebook.com/v26.0/${SESSION}`);
  });

  it('validação interna não chama a Graph', async () => {
    const fetchImpl = vi.fn();
    const { write, diagnostic } = harness();
    const outcome = await capture(uploadTemplateSample(baseInput(fetchImpl, diagnostic, {
      mediaType: 'VIDEO',
      mimeType: 'video/3gpp',
    })));
    expect(outcome.error.code).toBe('media_asset_type_unsupported');
    expect(fetchImpl).not.toHaveBeenCalled();
    const { record, line } = records(write)[0];
    expect(record.stage).toBe('sample_validation');
    expect(record.failure_class).toBe('internal_validation');
    expect(record.internal_code).toBe('media_asset_type_unsupported');
    expect(record.mime_type).toBe('video/3gpp');
    expect(record.byte_length).toBe(4);
    expectNoSecrets(line);
  });

  it('recusa HTTP da sessão, envio, corpo não JSON, rede e timeout', async () => {
    const session = vi.fn().mockResolvedValue(jsonResponse({
      error: {
        message: `(#200) administrador ${TOKEN} Bearer ${TOKEN} access_token=${TOKEN}`,
        code: 200,
        error_subcode: 2388001,
        type: 'OAuthException',
        fbtrace_id: 'AbCdEf1234',
      },
    }, false, 400));
    const sessionTrace = harness();
    const sessionOutcome = await capture(uploadTemplateSample(baseInput(session, sessionTrace.diagnostic, {
      mediaType: 'DOCUMENT',
      mimeType: 'application/pdf',
      bytes: Uint8Array.from([1]),
    })));
    expect(sessionOutcome.error.code).toBe('sample_upload_session_failed');
    expect(sessionOutcome.error.publicMessage).toBeUndefined();
    const sessionLog = records(sessionTrace.write)[0];
    expect(sessionLog.record).toMatchObject({
      stage: 'session_response',
      failure_class: 'http_refusal',
      internal_code: 'sample_upload_session_failed',
      graph_status: 400,
      graph_error_code: 200,
      graph_error_subcode: 2388001,
      graph_error_type: 'OAuthException',
      fbtrace_id: 'AbCdEf1234',
      session_id_present: false,
      byte_length: 1,
      mime_type: 'application/pdf',
    });
    expect(sessionLog.record.safe_message).toBeUndefined();
    expectNoSecrets(sessionLog.line);
    expectNoSecrets(sessionOutcome.error);

    const explained = vi.fn().mockResolvedValue(jsonResponse({
      error: { message: '(#190) Invalid OAuth access token.', code: 190, type: 'OAuthException' },
    }, false, 401));
    const explainedTrace = harness();
    const explainedOutcome = await capture(uploadTemplateSample(baseInput(explained, explainedTrace.diagnostic)));
    expect(explainedOutcome.error.publicMessage).toBe('(#190) Invalid OAuth access token.');
    const explainedLog = records(explainedTrace.write)[0].record;
    expect(explainedLog.safe_message).toBe('(#190) Invalid OAuth access token.');
    expect(explainedLog.graph_error_code).toBe(190);
    expectNoSecrets(records(explainedTrace.write)[0].line);

    const upload = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: SESSION }))
      .mockResolvedValueOnce(jsonResponse({
        error: { message: 'bytes rejected', code: 100, error_subcode: 33, type: 'GraphMethodException' },
      }, false, 400));
    const uploadTrace = harness();
    const uploadOutcome = await capture(uploadTemplateSample(baseInput(upload, uploadTrace.diagnostic)));
    expect(uploadOutcome.error.code).toBe('sample_upload_failed');
    expect(uploadOutcome.error.publicMessage).toBe('bytes rejected');
    const uploadLog = records(uploadTrace.write)[0].record;
    expect(uploadLog).toMatchObject({
      stage: 'binary_response',
      failure_class: 'http_refusal',
      graph_status: 400,
      graph_error_code: 100,
      graph_error_subcode: 33,
      safe_message: 'bytes rejected',
      session_id_present: true,
      handle_present: false,
    });
    expectNoSecrets(records(uploadTrace.write)[0].line);

    const broken = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: SESSION }))
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new Error('not json'); } });
    const brokenTrace = harness();
    const brokenOutcome = await capture(uploadTemplateSample(baseInput(broken, brokenTrace.diagnostic)));
    expect(brokenOutcome.error.code).toBe('sample_upload_failed');
    expect(records(brokenTrace.write)[0].record).toMatchObject({
      stage: 'binary_response',
      failure_class: 'non_json',
      graph_status: 200,
      session_id_present: true,
    });

    const offline = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: SESSION }))
      .mockRejectedValueOnce(Object.assign(
        new Error(`connect ${TOKEN} https://graph.facebook.com/v26.0/${SESSION}?access_token=${TOKEN}`),
        { name: 'TypeError' },
      ));
    const offlineTrace = harness();
    const offlineOutcome = await capture(uploadTemplateSample(baseInput(offline, offlineTrace.diagnostic)));
    expect(offlineOutcome.error.code).toBe('sample_upload_failed');
    expect(records(offlineTrace.write)[0].record).toMatchObject({
      stage: 'binary_upload',
      failure_class: 'transport',
      network_error_name: 'TypeError',
      session_id_present: true,
    });
    expectNoSecrets(records(offlineTrace.write)[0].line);
    expectNoSecrets(offlineOutcome.error);

    const timeout = vi.fn().mockRejectedValue(Object.assign(new Error(`aborted ${TOKEN}`), { name: 'AbortError' }));
    const timeoutTrace = harness();
    const timeoutOutcome = await capture(uploadTemplateSample(baseInput(timeout, timeoutTrace.diagnostic)));
    expect(timeoutOutcome.error.code).toBe('sample_upload_timeout');
    expect(records(timeoutTrace.write)[0].record).toMatchObject({
      stage: 'session_creation',
      failure_class: 'timeout',
      network_error_name: 'AbortError',
      internal_code: 'sample_upload_timeout',
    });
    expectNoSecrets(records(timeoutTrace.write)[0].line);
  });

  it('handle ausente ou rejeitado não sai no log', async () => {
    const missing = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: SESSION }))
      .mockResolvedValueOnce(jsonResponse({ h: '   ' }));
    const missingTrace = harness();
    const missingOutcome = await capture(uploadTemplateSample(baseInput(missing, missingTrace.diagnostic)));
    expect(missingOutcome.error.code).toBe('sample_upload_failed');
    expect(records(missingTrace.write)[0].record).toMatchObject({
      stage: 'handle_validation',
      failure_class: 'handle_missing',
      handle_reject_reason: 'empty',
      handle_present: false,
      session_id_present: true,
    });

    const spaced = `4::ab cd ${'a'.repeat(80)}`;
    const spacedFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: SESSION }))
      .mockResolvedValueOnce(jsonResponse({ h: spaced }));
    const spacedTrace = harness();
    const spacedOutcome = await capture(uploadTemplateSample(baseInput(spacedFetch, spacedTrace.diagnostic)));
    expect(spacedOutcome.result).toEqual({ handle: spaced });
    expect(spacedTrace.write).not.toHaveBeenCalled();

    const credentialHandle = `4::${TOKEN}`;
    const credentialFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: SESSION }))
      .mockResolvedValueOnce(jsonResponse({ h: credentialHandle }));
    const credentialTrace = harness();
    const credentialOutcome = await capture(uploadTemplateSample(baseInput(credentialFetch, credentialTrace.diagnostic)));
    expect(credentialOutcome.error.code).toBe('sample_upload_failed');
    const credentialLog = records(credentialTrace.write)[0];
    expect(credentialLog.record).toMatchObject({
      stage: 'handle_validation',
      failure_class: 'handle_rejected',
      handle_reject_reason: 'credential_detected',
      handle_present: true,
      handle_length: credentialHandle.length,
    });
    expectNoSecrets(credentialLog.line);
    expect(credentialLog.line).not.toContain(credentialHandle);
    expectNoSecrets(credentialOutcome.error);
  });

  it('descarta campos fora da lista e credenciais no fbtrace', () => {
    const diagnostic = openSampleDiagnostic([TOKEN, APP_SECRET], () => {});
    const line = formatSampleDiagnostic({
      correlation_id: diagnostic.correlationId,
      stage: 'binary_response',
      internal_code: 'sample_upload_failed',
      failure_class: 'http_refusal',
      token: TOKEN,
      authorization: `Bearer ${TOKEN}`,
      session_id: SESSION,
      handle: HANDLE,
      stack: `Error\n${TOKEN}`,
      url: `https://graph.facebook.com/path?access_token=${TOKEN}`,
      safe_message: `falhou ${TOKEN}`,
      fbtrace_id: TOKEN,
      graph_error_code: 100,
      mime_type: 'image/jpeg',
      byte_length: 4,
    }, [TOKEN, APP_SECRET]);
    expect(line.startsWith(DIAGNOSTIC_LOG_PREFIX)).toBe(true);
    const record = JSON.parse(line.slice(DIAGNOSTIC_LOG_PREFIX.length + 1));
    expect(record.safe_message).toBeUndefined();
    expect(record.fbtrace_id).toBeUndefined();
    expect(record.graph_error_code).toBe(100);
    expect(record.token).toBeUndefined();
    expect(record.stack).toBeUndefined();
    expectNoSecrets(line);
  });
});
