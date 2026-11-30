import { getSupabaseAdmin } from '../../../../lib/automation/supabaseAdmin.js';
import { validateMetaCaller, META_VIEW_ROLES } from '../../../../lib/meta-whatsapp/validateMetaCaller.js';
import {
  applyMetaConversationFilters,
  resolveMetaConversationVisibility,
} from '../../../../lib/meta-whatsapp/metaConversationAccess.js';
import { signedAudioUrlsForRows } from './messages.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IDS = 100;
const ASSET_FIELDS = 'id, company_id, preview_url, original_filename, mime_type, file_type, file_size, s3_key, source_ref';

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const companyId = req.query?.company_id;
  const conversationId = req.query?.conversationId;
  const idsParam = req.query?.ids;
  if (!companyId) return res.status(400).json({ error: 'company_id é obrigatório' });
  if (!conversationId || !UUID_RE.test(conversationId)) {
    return res.status(400).json({ error: 'conversationId inválido' });
  }
  const ids = typeof idsParam === 'string'
    ? [...new Set(idsParam.split(',').map((id) => id.trim()).filter(Boolean))]
    : [];
  if (ids.length === 0 || ids.length > MAX_IDS || ids.some((id) => !UUID_RE.test(id))) {
    return res.status(400).json({ error: 'ids inválido' });
  }

  let svc;
  try {
    svc = getSupabaseAdmin();
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }

  try {
    const auth = await validateMetaCaller(req, svc, companyId, { roles: META_VIEW_ROLES });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const scope = await resolveMetaConversationVisibility(svc, auth);
    if (!scope.ok) {
      const status = scope.status === 503 ? 503 : scope.status;
      return res.status(status).json({ error: status === 503 ? 'internal_error' : scope.error });
    }
    const filtered = applyMetaConversationFilters(
      svc.from('meta_conversations').select('id, instance_id, company_id, assigned_to'),
      scope,
      { conversationId },
    );
    if (!filtered.ok) return res.status(403).json({ error: 'Acesso negado' });
    const { data: conversation, error: convErr } = await filtered.query.eq('status', 'active').maybeSingle();
    if (convErr) return res.status(500).json({ error: 'internal_error' });
    const allowed = conversation
      && conversation.id === conversationId
      && conversation.company_id === auth.companyId
      && (scope.visibility !== 'assigned' || conversation.assigned_to === auth.userId);
    if (!allowed) return res.status(404).json({ error: 'Conversa não encontrada' });

    const { data: rows, error: msgErr } = await svc
      .from('meta_messages')
      .select('id, direction, message_type, media_asset_id, conversation_id')
      .eq('company_id', auth.companyId)
      .eq('conversation_id', conversation.id)
      .eq('instance_id', conversation.instance_id)
      .in('id', ids);
    if (msgErr) return res.status(500).json({ error: 'internal_error' });

    const mediaIds = [...new Set((rows ?? []).flatMap((row) => (row.media_asset_id ? [row.media_asset_id] : [])))];
    const assetMap = new Map();
    if (mediaIds.length > 0) {
      const { data: assets, error: assetErr } = await svc
        .from('company_media_library')
        .select(ASSET_FIELDS)
        .eq('company_id', auth.companyId)
        .in('id', mediaIds);
      if (assetErr) return res.status(500).json({ error: 'internal_error' });
      for (const asset of assets ?? []) assetMap.set(asset.id, asset);
    }

    const signed = await signedAudioUrlsForRows(
      svc,
      auth.companyId,
      rows ?? [],
      assetMap,
      conversation.id,
    );
    const urls = {};
    for (const row of rows ?? []) {
      const url = signed.get(row.media_asset_id);
      if (typeof url === 'string' && url.length > 0) urls[row.id] = url;
    }
    return res.status(200).json({ urls });
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }
}
