// Upload de exemplo para aprovação de template. Independente de uploadMedia,
// que envia mídia de mensagem para /{phone-number-id}/media.
// O handle não é persistido e não volta ao cliente.

import { templateSampleFileError } from './templateCreate.js';

const GRAPH_BASE_URL = 'https://graph.facebook.com';
const APP_ID_RE = /^[0-9]{5,32}$/;
const VERSION_RE = /^v\d+\.\d+$/;
const SAMPLE_NAME = {
  'image/jpeg': 'sample.jpg',
  'image/png': 'sample.png',
  'video/mp4': 'sample.mp4',
  'application/pdf': 'sample.pdf',
};

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function safeProviderMessage(value, token) {
  if (typeof value !== 'string') return '';
  const message = value.trim().slice(0, 300);
  if (!message || message.includes(token) || /access_token|app_secret|bearer|oauth/i.test(message)) return '';
  return message;
}

async function failFromGraph(res, token, code) {
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const error = fail(code);
  const message = safeProviderMessage(body?.error?.message, token);
  if (message) error.publicMessage = message;
  return error;
}

async function postGraph(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw fail('sample_upload_timeout');
    throw fail('sample_upload_failed');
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
  if (!handle || handle.length > 2048 || /\s/.test(handle) || handle.includes('://')) return false;
  if (handle === token) return false;
  return true;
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
}) {
  if (typeof token !== 'string' || token.length === 0) throw fail('sample_upload_failed');
  if (!APP_ID_RE.test(appId) || !VERSION_RE.test(graphVersion)) throw fail('sample_upload_failed');
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) throw fail('sample_upload_failed');
  const fileError = templateSampleFileError(mediaType, mimeType, bytes.byteLength);
  if (fileError) throw fail(fileError);

  const sessionUrl = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${appId}/uploads`);
  sessionUrl.searchParams.set('file_name', SAMPLE_NAME[mimeType]);
  sessionUrl.searchParams.set('file_length', String(bytes.byteLength));
  sessionUrl.searchParams.set('file_type', mimeType);
  sessionUrl.searchParams.set('access_token', token);

  const sessionRes = await postGraph(fetchImpl, sessionUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  }, timeoutMs);
  if (!sessionRes.ok) throw await failFromGraph(sessionRes, token, 'sample_upload_session_failed');

  let sessionBody;
  try {
    sessionBody = await sessionRes.json();
  } catch {
    throw fail('sample_upload_session_failed');
  }
  const sessionId = typeof sessionBody?.id === 'string' ? sessionBody.id.trim() : '';
  if (!validSessionId(sessionId, token)) throw fail('sample_upload_session_failed');

  const uploadUrl = new URL(`${GRAPH_BASE_URL}/${graphVersion}/${sessionId}`);
  const uploadRes = await postGraph(fetchImpl, uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${token}`,
      file_offset: '0',
      'Content-Type': 'application/octet-stream',
    },
    body: bytes,
  }, timeoutMs);
  if (!uploadRes.ok) throw await failFromGraph(uploadRes, token, 'sample_upload_failed');

  let uploadBody;
  try {
    uploadBody = await uploadRes.json();
  } catch {
    throw fail('sample_upload_failed');
  }
  const handle = typeof uploadBody?.h === 'string' ? uploadBody.h.trim() : '';
  if (!assertHandle(handle, token)) throw fail('sample_upload_failed');
  return { handle };
}
