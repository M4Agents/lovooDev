import { getSupabaseAdmin } from '../../lib/automation/supabaseAdmin.js';
import { readMetaSignedUser } from '../../lib/meta-whatsapp/metaDeletionCallback.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const parsed = readMetaSignedUser(req);
  if (!parsed.ok) return res.status(parsed.status).json({ error: parsed.error });
  if (!parsed.fresh) return res.status(400).json({ error: 'invalid_signed_request' });

  const svc = getSupabaseAdmin();
  const { data: credentials, error } = await svc
    .from('meta_whatsapp_credentials')
    .select('instance_id, access_token_enc, meta_user_bound_at')
    .eq('meta_user_id', parsed.hash);
  if (error) return res.status(500).json({ error: 'internal_error' });

  for (const credential of credentials ?? []) {
    if (typeof credential.access_token_enc !== 'string' || credential.access_token_enc.length === 0) {
      continue;
    }
    const boundAt = Date.parse(credential.meta_user_bound_at);
    if (!Number.isFinite(boundAt) || boundAt > Date.parse(parsed.issuedAt)) {
      continue;
    }
    const { data: instance, error: instanceError } = await svc
      .from('meta_whatsapp_instances')
      .select('id, company_id')
      .eq('id', credential.instance_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (instanceError) return res.status(500).json({ error: 'internal_error' });
    if (!instance) continue;
    const revoked = await svc.rpc('rpc_revoke_meta_credential_if_current', {
      p_instance_id: instance.id,
      p_company_id: instance.company_id,
      p_access_token_enc: credential.access_token_enc,
    });
    if (revoked?.error) return res.status(500).json({ error: 'internal_error' });
  }

  return res.status(200).json({ success: true });
}
