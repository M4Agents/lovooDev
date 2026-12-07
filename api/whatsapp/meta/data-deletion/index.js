import { getSupabaseAdmin } from '../../../lib/automation/supabaseAdmin.js';
import { deletionStatusUrl, readMetaSignedUser } from '../../../lib/meta-whatsapp/metaDeletionCallback.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const parsed = readMetaSignedUser(req);
  if (!parsed.ok) return res.status(parsed.status).json({ error: parsed.error });

  const svc = getSupabaseAdmin();
  if (!parsed.fresh) {
    const { data, error } = await svc
      .from('meta_whatsapp_data_deletion_requests')
      .select('confirmation_code')
      .eq('meta_user_hash', parsed.hash)
      .eq('source_issued_at', parsed.issuedAt)
      .maybeSingle();
    if (error) return res.status(500).json({ error: 'internal_error' });
    if (!data) return res.status(400).json({ error: 'invalid_signed_request' });
    return res.status(200).json({
      url: deletionStatusUrl(req, data.confirmation_code),
      confirmation_code: data.confirmation_code,
    });
  }

  const result = await svc.rpc('rpc_apply_meta_data_deletion', {
    p_meta_user_hash: parsed.hash,
    p_issued_at: parsed.issuedAt,
  });
  const row = Array.isArray(result?.data) ? result.data[0] : null;
  if (result?.error || !row?.confirmation_code) {
    return res.status(500).json({ error: 'internal_error' });
  }
  return res.status(200).json({
    url: deletionStatusUrl(req, row.confirmation_code),
    confirmation_code: row.confirmation_code,
  });
}
