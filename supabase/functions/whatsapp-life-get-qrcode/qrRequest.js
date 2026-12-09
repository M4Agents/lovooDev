import { authorizeQrSession, isUuid } from '../../../api/lib/uazapi/qrAuthorization.js';

const PROVIDER_BASE = 'https://lovoo.uazapi.com';
const INSTANCE_PATH = /^[A-Za-z0-9_-]{1,128}$/;
const QR_MAX = 8000;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

function bearer(req) {
  const header = req.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) return '';
  return header.slice(7).trim();
}

async function activeMembership(service, userId, companyId) {
  const { data, error } = await service
    .from('company_users')
    .select('role')
    .eq('user_id', userId)
    .eq('company_id', companyId)
    .eq('is_active', true);
  if (error || !Array.isArray(data)) return { ok: false };
  return { ok: true, count: data.length };
}

function cachedQr(instance, now) {
  if (typeof instance.qr_code !== 'string' || instance.qr_code.length < 1) return null;
  const expires = instance.qr_expires_at ? new Date(instance.qr_expires_at) : null;
  if (!expires || Number.isNaN(expires.getTime()) || expires <= now) return null;
  return { qrcode: instance.qr_code, expires_at: instance.qr_expires_at };
}

function providerQr(payload) {
  const qrcode = payload?.data?.qrcode;
  if (typeof qrcode !== 'string') return null;
  const trimmed = qrcode.trim();
  if (trimmed.length < 1 || trimmed.length > QR_MAX) return null;
  const paircode = payload?.data?.paircode;
  const safePair = typeof paircode === 'string' && paircode.trim().length > 0 && paircode.trim().length <= 64
    ? paircode.trim()
    : null;
  return { qrcode: trimmed, paircode: safePair };
}

export async function handleQrCodeRequest(req, deps) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { success: false, error: 'method_not_allowed' });

  const accessToken = bearer(req);
  if (!accessToken) return json(401, { success: false, error: 'unauthenticated' });

  let userClient;
  try {
    userClient = deps.createUserClient(accessToken);
  } catch {
    return json(503, { success: false, error: 'admin_unavailable' });
  }

  let userResult;
  try {
    userResult = await userClient.auth.getUser();
  } catch {
    return json(401, { success: false, error: 'unauthenticated' });
  }
  const userId = userResult?.data?.user?.id;
  if (userResult?.error || !isUuid(userId)) return json(401, { success: false, error: 'unauthenticated' });

  let body;
  try {
    body = await req.json();
  } catch {
    return json(400, { success: false, error: 'invalid_request' });
  }
  if (!isUuid(body?.instance_id)) return json(400, { success: false, error: 'invalid_request' });

  const loaded = await userClient
    .from('whatsapp_life_instances')
    .select('id, company_id, status, deleted_at, provider_instance_id, qr_code, qr_expires_at')
    .eq('id', body.instance_id)
    .maybeSingle();
  if (loaded.error) return json(503, { success: false, error: 'admin_unavailable' });
  const instance = loaded.data;
  if (!instance || instance.deleted_at || !isUuid(instance.company_id) || instance.id !== body.instance_id) {
    return json(404, { success: false, error: 'not_found' });
  }

  let service;
  try {
    service = deps.createServiceClient();
  } catch {
    return json(503, { success: false, error: 'admin_unavailable' });
  }

  const decision = await authorizeQrSession(service, userId, instance.company_id);
  if (!decision.ok) {
    if (decision.status === 503) return json(503, { success: false, error: 'admin_unavailable' });
    if (decision.status === 404) return json(404, { success: false, error: 'not_found' });
    const membership = await activeMembership(service, userId, instance.company_id);
    if (!membership.ok) return json(503, { success: false, error: 'admin_unavailable' });
    if (membership.count === 0) return json(404, { success: false, error: 'not_found' });
    return json(403, { success: false, error: 'forbidden' });
  }

  if (instance.status === 'connected') return json(400, { success: false, error: 'already_connected' });

  const now = deps.now();
  const cached = cachedQr(instance, now);
  if (cached) return json(200, { success: true, data: cached });

  if (!INSTANCE_PATH.test(instance.provider_instance_id || '')) {
    return json(422, { success: false, error: 'instance_unavailable' });
  }

  const credential = await service
    .from('whatsapp_life_instances')
    .select('provider_token')
    .eq('id', instance.id)
    .eq('company_id', instance.company_id)
    .is('deleted_at', null)
    .maybeSingle();
  if (credential.error) return json(503, { success: false, error: 'admin_unavailable' });
  const providerToken = credential.data?.provider_token;
  if (typeof providerToken !== 'string' || providerToken.length < 1) {
    return json(422, { success: false, error: 'instance_unavailable' });
  }

  let response;
  try {
    response = await deps.fetch(`${PROVIDER_BASE}/instance/${instance.provider_instance_id}/qrcode`, {
      method: 'GET',
      headers: { token: providerToken },
      redirect: 'manual',
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    return json(502, { success: false, error: 'provider_request_failed' });
  }
  if (response.status >= 300 && response.status < 400) {
    return json(502, { success: false, error: 'provider_request_failed' });
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    return json(502, { success: false, error: 'provider_request_failed' });
  }
  const qr = providerQr(payload);
  if (!response.ok || payload?.success !== true || !qr) {
    return json(502, { success: false, error: 'provider_request_failed' });
  }

  const expiresAt = new Date(now.getTime() + 5 * 60 * 1000).toISOString();
  const updated = await service.rpc('update_whatsapp_life_instance_status', {
    p_instance_id: instance.id,
    p_status: 'qr_pending',
    p_qr_code: qr.qrcode,
  });
  if (updated.error) return json(500, { success: false, error: 'unexpected_error' });

  const data = { qrcode: qr.qrcode, expires_at: expiresAt };
  if (qr.paircode) data.paircode = qr.paircode;
  return json(200, { success: true, data });
}
