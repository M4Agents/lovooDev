import { getSupabaseAdmin } from '../../../lib/automation/supabaseAdmin.js';
import { validateMetaCaller, META_SEND_ROLES } from '../../../lib/meta-whatsapp/validateMetaCaller.js';
import { decryptMetaToken } from '../../../lib/meta-whatsapp/tokenCrypto.js';
import { reauthBody, revokeIfMetaAuthError } from '../../../lib/meta-whatsapp/revokeIfMetaAuthError.js';
import { sendReactionMessage } from '../../../lib/meta-whatsapp/graphClient.js';
import {
  UUID_RE,
  normalizeWaId,
  resolveSendScope,
  loadAuthorizedConversation,
  revalidateAuthorizedConversation,
} from './send.js';

const REACTION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const {
    company_id: companyId,
    instance_id: instanceId,
    conversation_id: conversationId,
    message_id: messageId,
    emoji,
  } = req.body ?? {};

  let svc;
  try {
    svc = getSupabaseAdmin();
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }

  try {
    const auth = await validateMetaCaller(req, svc, companyId, { roles: META_SEND_ROLES });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    if (!instanceId || !UUID_RE.test(instanceId) || !conversationId || !UUID_RE.test(conversationId)) {
      return res.status(400).json({ error: 'invalid_request' });
    }
    if (!messageId || !UUID_RE.test(messageId)) {
      return res.status(400).json({ error: 'invalid_request' });
    }
    if (emoji !== null && typeof emoji !== 'string') {
      return res.status(400).json({ error: 'invalid_request' });
    }
    const storedEmoji = typeof emoji === 'string' ? emoji.trim() : '';
    if (storedEmoji.length > 32) {
      return res.status(400).json({ error: 'invalid_request' });
    }

    const scope = await resolveSendScope(svc, auth);
    if (!scope.ok) return res.status(scope.status).json({ error: scope.error });

    const { data: instance, error: instErr } = await svc
      .from('meta_whatsapp_instances')
      .select('id, company_id, phone_number_id, status')
      .eq('id', instanceId)
      .eq('company_id', auth.companyId)
      .is('deleted_at', null)
      .maybeSingle();
    if (instErr) return res.status(500).json({ error: 'internal_error' });
    if (!instance) return res.status(404).json({ error: 'instance_not_found' });
    if (instance.status !== 'connected') {
      return res.status(409).json(
        instance.status === 'token_revoked'
          ? { error: 'instance_not_connected', reconnect: 'embedded_signup' }
          : { error: 'instance_not_connected' },
      );
    }

    const loaded = await loadAuthorizedConversation(
      svc, auth, scope.scope, conversationId, instance.id,
    );
    if (!loaded.ok) return res.status(loaded.status).json({ error: loaded.error });

    const refreshed = await revalidateAuthorizedConversation(
      req, svc, auth.companyId, loaded.conversation.id, instance.id,
    );
    if (!refreshed.ok) return res.status(refreshed.status).json({ error: refreshed.error });
    const conversation = refreshed.conversation;
    const toNormalized = normalizeWaId(conversation.wa_id);
    if (!toNormalized) return res.status(500).json({ error: 'internal_error' });

    const { data: target, error: targetErr } = await svc
      .from('meta_messages')
      .select('id, meta_message_id, direction, provider_timestamp')
      .eq('id', messageId)
      .eq('company_id', auth.companyId)
      .eq('instance_id', instance.id)
      .eq('conversation_id', conversation.id)
      .maybeSingle();
    if (targetErr) return res.status(500).json({ error: 'internal_error' });
    if (!target || target.direction !== 'inbound' || typeof target.meta_message_id !== 'string') {
      return res.status(400).json({ error: 'invalid_request' });
    }
    if (typeof target.provider_timestamp === 'string') {
      const age = Date.now() - Date.parse(target.provider_timestamp);
      if (Number.isFinite(age) && age > REACTION_MAX_AGE_MS) {
        return res.status(409).json({ error: 'reaction_expired' });
      }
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

    const reactionEmoji = storedEmoji.length > 0 ? storedEmoji : null;
    let sent;
    try {
      sent = await sendReactionMessage(
        plainToken,
        instance.phone_number_id,
        toNormalized,
        target.meta_message_id,
        reactionEmoji,
      );
    } catch (err) {
      if (err?.code === 'send_invalid_input') return res.status(400).json({ error: 'invalid_message' });
      if (err?.code === 'send_timeout' || err?.code === 'send_network_error') {
        return res.status(503).json({ error: 'provider_unavailable' });
      }
      if (err?.metaErrorCode === 131009) return res.status(409).json({ error: 'reaction_not_delivered' });
      if (err?.code === 'send_failed' && err?.metaErrorCode === 190) {
        await revokeIfMetaAuthError(svc, {
          companyId: auth.companyId,
          instanceId: instance.id,
          accessTokenEnc: credential.access_token_enc,
          error: err,
        });
        return res.status(409).json(reauthBody());
      }
      if (err?.code === 'send_failed' || err?.code === 'send_invalid_response') {
        return res.status(502).json({ error: 'provider_error' });
      }
      return res.status(500).json({ error: 'internal_error' });
    }

    const { data: outcome, error: applyErr } = await svc.rpc('apply_meta_message_reaction', {
      p_company_id: auth.companyId,
      p_instance_id: instance.id,
      p_conversation_id: conversation.id,
      p_target_wamid: target.meta_message_id,
      p_actor: 'business',
      p_emoji: reactionEmoji,
      p_event_at: new Date().toISOString(),
      p_source_wamid: sent.messageId,
    });
    if (applyErr || outcome === 'rejected') {
      return res.status(500).json({ error: 'send_persistence_failed' });
    }

    return res.status(200).json({ ok: true, result: outcome });
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }
}
