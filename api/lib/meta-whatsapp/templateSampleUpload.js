// Upload de exemplo para aprovação de template. Independente de uploadMedia,
// que envia mídia de mensagem para /{phone-number-id}/media.
// O handle não é persistido e não volta ao cliente.
// O diagnóstico não muda autorização, URL, corpo nem a validação do handle.

import { templateSampleFileError } from './templateCreate.js';
import {
  graphErrorFields,
  openSampleDiagnostic,
  reportSampleFailure,
} from './templateSampleDiagnostics.js';

const GRAPH_BASE_URL = 'https://graph.facebook.com';
const APP_ID_RE = /^[0-9]{5,32}$/;
const VERSION_RE = /^v\d+\.\d+$/;
const SAMPLE_NAME = {
  'image/jpeg': 'sample.jpg',
  'image/png': 'sample.png',
  'video/mp4': 'sample.mp4',
  'application/pdf': 'sample.pdf',
};

function fail(code, trace, event) {
  const error = new Error(code);
  error.code = code;
  if (typeof trace?.correlationId === 'string') error.diagnosticId = trace.correlationId;
  if (event) reportSampleFailure(trace, event);
  return error;
}

function sampleContext(mimeType, bytes, extra = {}) {
  return {
    mime_type: mimeType,
    ...(bytes instanceof Uint8Array ? { byte_length: bytes.byteLength } : {}),
    session_id_present: false,
    handle_present: false,
    ...extra,
  };
}

function safeProviderMessage(value, token) {
  if (typeof value !== 'string') return '';
  const message = value.trim().slice(0, 300);
  if (!message || message.includes(token) || /access_token|app_secret/i.test(message)) return '';
  return message;
}

async function failFromGraph(res, token, code, trace, eventBase) {
  let body = null;
  let parsed = false;
  try {
    body = await res.json();
    parsed = true;
  } catch {
    body = null;
  }
  const error = fail(code, trace, null);
  const rawMessage = parsed && typeof body?.error?.message === 'string' ? body.error.message : '';
  const message = safeProviderMessage(rawMessage, token);
  if (message) error.publicMessage = message;
  reportSampleFailure(trace, {
    ...eventBase,
    internal_code: code,
    failure_class: parsed ? 'http_refusal' : 'non_json',
    graph_status: res?.status,
    safe_message: rawMessage,
    ...(parsed ? graphErrorFields(body) : {}),
  });
  return error;
}

async function postGraph(fetchImpl, url, options, timeoutMs, trace, eventBase) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } catch (err) {
    const aborted = err?.name === 'AbortError';
    throw fail(aborted ? 'sample_upload_timeout' : 'sample_upload_failed', trace, {
      ...eventBase,
      internal_code: aborted ? 'sample_upload_timeout' : 'sample_upload_failed',
      failure_class: aborted ? 'timeout' : 'transport',
      network_error_name: aborted ? 'AbortError' : err?.name,
    });
  } finally {
    clearTimeout(timer);
  }
}

function validSessionId(value, token) {
  if (typeof value !== 'string') return false;
  const id = value.trim();
  if (!id.startsWith('upload:') || id.length < 8 || id.length > 2048) return false;
  if (/[\s\\#]/.test(id) || id.includes('://') || id.includes('..') || id.includes('@')) return false;
  if (token && id.includes(token)) return false;
  return true;
}

function assertHandle(value, token) {
  if (typeof value !== 'string') return false;
  const handle = value.trim();
  if (!handle || handle.length > 16384 || /\s/.test(handle) || handle.includes('://')) return false;
  if (handle === token) return false;
  return true;
}

function beginTrace(diagnostic, token) {
  let trace = diagnostic ?? null;
  if (!trace) {
    try {
      trace = openSampleDiagnostic([]);
    } catch {
      trace = null;
    }
  }
  try {
    trace?.sealSecrets([token]);
  } catch {
    // Ignora falha ao memorizar o segredo para o filtro do log.
  }
  return trace;
}

export async function uploadTemplateSample({
  token,
  appId,
  graphVersion,
  mediaType,
  mimeType,
  bytes,
  fetchImpl = fetch,
  timeoutMs = 60_000,
  diagnostic = null,
}) {
  const trace = beginTrace(diagnostic, token);
  if (typeof token !== 'string' || token.length === 0) {
    throw fail('sample_upload_failed', trace, sampleContext(mimeType, bytes, {
      stage: 'sample_validation',
      internal_code: 'sample_upload_failed',
      failure_class: 'internal_validation',
    }));
  }
  if (!APP_ID_RE.test(appId) || !VERSION_RE.test(graphVersion)) {
    throw fail('sample_upload_failed', trace, sampleContext(mimeType, bytes, {
      stage: 'sample_validation',
      internal_code: 'sample_upload_failed',
      failure_class: 'internal_validation',
    }));
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw fail('sample_upload_failed', trace, sampleContext(mimeType, bytes, {
      stage: 'sample_validation',
      internal_code: 'sample_upload_failed',
      failure_class: 'internal_validation',
    }));
  }
  const fileError = templateSampleFileError(mediaType, mimeType, bytes.byteLength);
  if (fileError) {
    throw fail(fileError, trace, sampleContext(mimeType, bytes, {
      stage: 'sample_validation',
      internal_code: fileError,
      failure_class: 'internal_validation',
    }));
  }

  const sessionUrl = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${appId}/uploads`);
  sessionUrl.searchParams.set('file_name', SAMPLE_NAME[mimeType]);
  sessionUrl.searchParams.set('file_length', String(bytes.byteLength));
  sessionUrl.searchParams.set('file_type', mimeType);
  sessionUrl.searchParams.set('access_token', token);

  const sessionRes = await postGraph(fetchImpl, sessionUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  }, timeoutMs, trace, sampleContext(mimeType, bytes, { stage: 'session_creation' }));
  if (!sessionRes.ok) {
    throw await failFromGraph(sessionRes, token, 'sample_upload_session_failed', trace, sampleContext(mimeType, bytes, {
      stage: 'session_response',
    }));
  }

  let sessionBody;
  try {
    sessionBody = await sessionRes.json();
  } catch {
    throw fail('sample_upload_session_failed', trace, sampleContext(mimeType, bytes, {
      stage: 'session_response',
      internal_code: 'sample_upload_session_failed',
      failure_class: 'non_json',
      graph_status: sessionRes.status,
    }));
  }
  const sessionId = typeof sessionBody?.id === 'string' ? sessionBody.id.trim() : '';
  if (!validSessionId(sessionId, token)) {
    throw fail('sample_upload_session_failed', trace, sampleContext(mimeType, bytes, {
      stage: 'session_response',
      internal_code: 'sample_upload_session_failed',
      failure_class: 'unexpected_response',
      session_id_present: sessionId.length > 0,
    }));
  }

  const uploadUrl = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${sessionId}`);
  const uploadRes = await postGraph(fetchImpl, uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      file_offset: '0',
      'Content-Type': mimeType,
    },
    body: bytes,
  }, timeoutMs, trace, sampleContext(mimeType, bytes, {
    stage: 'binary_upload',
    session_id_present: true,
  }));
  if (!uploadRes.ok) {
    throw await failFromGraph(uploadRes, token, 'sample_upload_failed', trace, sampleContext(mimeType, bytes, {
      stage: 'binary_response',
      session_id_present: true,
    }));
  }

  let uploadBody;
  try {
    uploadBody = await uploadRes.json();
  } catch {
    throw fail('sample_upload_failed', trace, sampleContext(mimeType, bytes, {
      stage: 'binary_response',
      internal_code: 'sample_upload_failed',
      failure_class: 'non_json',
      graph_status: uploadRes.status,
      session_id_present: true,
    }));
  }
  const rawHandle = uploadBody?.h;
  if (typeof rawHandle !== 'string' || rawHandle.trim() === '') {
    throw fail('sample_upload_failed', trace, sampleContext(mimeType, bytes, {
      stage: 'handle_validation',
      internal_code: 'sample_upload_failed',
      failure_class: 'handle_missing',
      session_id_present: true,
    }));
  }
  if (!assertHandle(rawHandle, token)) {
    throw fail('sample_upload_failed', trace, sampleContext(mimeType, bytes, {
      stage: 'handle_validation',
      internal_code: 'sample_upload_failed',
      failure_class: 'handle_rejected',
      session_id_present: true,
      handle_present: true,
      handle_length: rawHandle.trim().length,
    }));
  }
  return { handle: rawHandle.trim() };
}
