// Inscrição idempotente da WABA no webhook já configurado no app.
// Não envia override_callback_uri e não altera a URL do webhook.

import { subscribeWabaApp } from './graphClient.js';

function fail(status, error) {
  return { ok: false, status, error };
}

export async function ensureWabaSubscribed(accessToken, wabaId) {
  try {
    await subscribeWabaApp(accessToken, wabaId);
  } catch (err) {
    const code = err?.code;
    if (code === 'subscribe_timeout' || code === 'subscribe_network_error') {
      return fail(503, 'provider_unavailable');
    }
    if (code === 'subscribe_invalid_input') return fail(500, 'internal_error');
    return fail(502, 'waba_subscribe_failed');
  }
  return { ok: true };
}
