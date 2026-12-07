import { getSupabaseAdmin } from '../../../lib/automation/supabaseAdmin.js';
import { deletionStatusHtml, isConfirmationCode } from '../../../lib/meta-whatsapp/metaDeletionCallback.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });
  const code = req.query?.code ?? '';
  if (!isConfirmationCode(code)) return res.status(404).json({ error: 'not_found' });

  const svc = getSupabaseAdmin();
  const { data, error } = await svc
    .from('meta_whatsapp_data_deletion_requests')
    .select('confirmation_code, status, created_at')
    .eq('confirmation_code', code)
    .maybeSingle();
  if (error) return res.status(500).json({ error: 'internal_error' });
  if (!data) return res.status(404).json({ error: 'not_found' });

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  return res.status(200).send(deletionStatusHtml(data));
}
