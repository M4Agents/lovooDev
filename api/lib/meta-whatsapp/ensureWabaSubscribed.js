// Inscrição idempotente da WABA no webhook já configurado no app.
// Não envia override_callback_uri e não altera a URL do webhook.

import { getMetaServerConfig } from './config.js';
import { listWabaSubscribedAppIds, subscribeWabaApp } from './graphClient.js';

function fail(status, error) {
  return { ok: false, status, error };
}

function mapSubscribeError(err) {
  const code = err?.code;
  if (code === 'subscribe_timeout' || code === 'subscribe_network_error') {
    return fail(503, 'provider_unavailable');
  }
  if (code === 'subscribe_invalid_input') return fail(500, 'internal_error');
  return fail(502, 'waba_subscribe_failed');
}

export async function ensureWabaSubscribed(accessToken, wabaId) {
  try {
    await subscribeWabaApp(accessToken, wabaId);
  } catch (err) {
    return mapSubscribeError(err);
  }

  let appIds;
  try {
    appIds = await listWabaSubscribedAppIds(accessToken, wabaId);
  } catch (err) {
    const mapped = mapSubscribeError(err);
    if (mapped.error === 'waba_subscribe_failed') {
      return fail(502, 'waba_subscribe_unconfirmed');
    }
    return mapped;
  }

  let appId;
  try {
    appId = String(getMetaServerConfig().appId);
  } catch {
    return fail(500, 'internal_error');
  }
  if (!appIds.includes(appId)) return fail(502, 'waba_subscribe_unconfirmed');
  return { ok: true };
}
