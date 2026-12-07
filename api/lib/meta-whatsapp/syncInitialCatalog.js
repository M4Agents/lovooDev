// Confirma o número já listado nesta conexão e a leitura de templates.
// Não grava template, não cria instância e não chama /register.

import { listMessageTemplates } from './graphClient.js';

function fail(status, error) {
  return { ok: false, status, error };
}

export async function syncInitialCatalog(accessToken, wabaId, phoneNumberId, knownPhoneIds) {
  if (!Array.isArray(knownPhoneIds) || !knownPhoneIds.includes(phoneNumberId)) {
    return fail(409, 'phone_not_in_waba');
  }

  try {
    const page = await listMessageTemplates(accessToken, wabaId, { status: null, limit: 1 });
    if (!page || !Array.isArray(page.templates)) {
      return fail(502, 'template_sync_failed');
    }
  } catch (err) {
    const code = err?.code;
    if (code === 'graph_timeout' || code === 'graph_network_error') {
      return fail(503, 'provider_unavailable');
    }
    return fail(502, 'template_sync_failed');
  }

  return { ok: true };
}
