// =============================================================================
// POST /api/whatsapp/meta/instances/register
//
// Registra um phone_number_id existente na Meta WhatsApp Cloud API.
// Uso principal: recuperar instâncias já persistidas com status pendente
// no WhatsApp Manager sem refazer o Embedded Signup.
//
// Fluxo:
//   1. Method guard
//   2. Extração de company_id e instance_id
//   3. getSupabaseAdmin()
//   4. validateMetaCaller()
//   5. Validação de instance_id
//   6. registerStoredMetaPhone()
//   7. Resposta sanitizada
//
// PIN já persistido permanece 409. Número operacional não recebe /register.
// =============================================================================

import { getSupabaseAdmin }                     from '../../../lib/automation/supabaseAdmin.js';
import { validateMetaCaller, META_CONNECT_ROLES } from '../../../lib/meta-whatsapp/validateMetaCaller.js';
import { registerStoredMetaPhone }              from '../../../lib/meta-whatsapp/registerStoredMetaPhone.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const {
    company_id:  companyId,
    instance_id: instanceId,
  } = req.body ?? {};

  let svc;
  try {
    svc = getSupabaseAdmin();
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }

  try {
    const auth = await validateMetaCaller(req, svc, companyId, { roles: META_CONNECT_ROLES });
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }

    if (!instanceId || !UUID_RE.test(instanceId)) {
      return res.status(400).json({ error: 'invalid_request' });
    }

    const registration = await registerStoredMetaPhone(svc, {
      companyId: auth.companyId,
      instanceId,
    });
    if (!registration.ok) {
      return res.status(registration.status).json({ error: registration.error });
    }

    return res.status(200).json({ ok: true });
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }
}
