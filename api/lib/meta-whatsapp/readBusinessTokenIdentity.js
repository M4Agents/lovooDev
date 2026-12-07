import { getMetaServerConfig } from './config.js';

const GRAPH_BASE_URL = 'https://graph.facebook.com';
const WA_SCOPE = 'whatsapp_business_management';
const USER_ID_RE = /^[0-9]{1,32}$/;

export function classifyBusinessToken(data, appId) {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false };
  }
  const userId = typeof data.user_id === 'number' || typeof data.user_id === 'string'
    ? String(data.user_id)
    : '';
  const scopes = data.granular_scopes;
  const hasScope = Array.isArray(scopes)
    && scopes.some((entry) => entry?.scope === WA_SCOPE);
  if (
    data.is_valid !== true
    || String(data.app_id ?? '') !== String(appId)
    || !USER_ID_RE.test(userId)
    || !hasScope
  ) {
    return { ok: false };
  }
  const tokenType = typeof data.type === 'string' && data.type.length > 0
    ? data.type
    : 'unknown';
  return {
    ok: true,
    userId,
    tokenType,
    identityStatus: tokenType === 'USER' ? 'confirmed' : 'unconfirmed',
  };
}

export async function readBusinessTokenIdentity(accessToken) {
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    return { ok: false };
  }
  const { appId, appSecret, graphVersion } = getMetaServerConfig();
  const url = new URL(`${GRAPH_BASE_URL}/${graphVersion}/debug_token`);
  url.searchParams.set('input_token', accessToken);
  url.searchParams.set('access_token', `${appId}|${appSecret}`);

  let res;
  try {
    res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(10_000) });
  } catch (err) {
    const error = new Error('debug_token_failed');
    error.code = err?.name === 'TimeoutError' || err?.name === 'AbortError'
      ? 'graph_timeout'
      : 'graph_network_error';
    throw error;
  }
  if (!res.ok) {
    const error = new Error('debug_token_failed');
    error.code = 'graph_debug_token_failed';
    throw error;
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    const error = new Error('debug_token_failed');
    error.code = 'graph_invalid_response';
    throw error;
  }
  return classifyBusinessToken(payload?.data, appId);
}
