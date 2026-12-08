// POST /api/whatsapp/meta/instances/diagnose
//
// Leitura da LovooCRM.Demo. Reutiliza a credencial armazenada.
// Não grava Graph, banco, webhook, Valleron ou Uazapi.

import { getSupabaseAdmin } from '../../../lib/automation/supabaseAdmin.js';
import { validateMetaCaller, META_CONNECT_ROLES } from '../../../lib/meta-whatsapp/validateMetaCaller.js';
import { decryptMetaToken } from '../../../lib/meta-whatsapp/tokenCrypto.js';
import {
  DEMO_COMPANY_ID,
  DEMO_INSTANCE_ID,
  diagnoseDemoMeta,
} from '../../../lib/meta-whatsapp/demoMetaDiagnostics.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const {
    company_id: companyId,
    instance_id: instanceId,
  } = req.body ?? {};

  let svc;
  try {
    svc = getSupabaseAdmin();
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }

  const auth = await validateMetaCaller(req, svc, companyId, { roles: META_CONNECT_ROLES });
  if (!auth.ok) {
    return res.status(auth.status).json({ error: auth.error });
  }

  if (!instanceId || !UUID_RE.test(instanceId)) {
    return res.status(400).json({ error: 'invalid_request' });
  }

  if (auth.companyId !== DEMO_COMPANY_ID || instanceId !== DEMO_INSTANCE_ID) {
    return res.status(404).json({ error: 'instance_not_found' });
  }

  const { data: instance, error: instErr } = await svc
    .from('meta_whatsapp_instances')
    .select('id, phone_number_id, waba_id')
    .eq('id', DEMO_INSTANCE_ID)
    .eq('company_id', DEMO_COMPANY_ID)
    .is('deleted_at', null)
    .maybeSingle();

  if (instErr) return res.status(500).json({ error: 'internal_error' });
  if (!instance?.phone_number_id || !instance?.waba_id) {
    return res.status(404).json({ error: 'instance_not_found' });
  }

  const { data: credential, error: credErr } = await svc
    .from('meta_whatsapp_credentials')
    .select('access_token_enc')
    .eq('instance_id', instance.id)
    .maybeSingle();

  if (credErr || !credential?.access_token_enc) {
    return res.status(500).json({ error: 'credential_unavailable' });
  }

  let plainToken;
  try {
    plainToken = decryptMetaToken(credential.access_token_enc);
  } catch {
    return res.status(500).json({ error: 'credential_unavailable' });
  }

  try {
    const report = await diagnoseDemoMeta(plainToken, {
      wabaId: instance.waba_id,
      phoneNumberId: instance.phone_number_id,
    });
    return res.status(200).json(report);
  } catch {
    return res.status(502).json({ error: 'provider_error' });
  }
}
