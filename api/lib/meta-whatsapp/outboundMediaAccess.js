import { validateMetaCaller, META_SEND_ROLES } from './validateMetaCaller.js';
import {
  authorizeMetaConversation,
  resolveMetaConversationVisibility,
} from './metaConversationAccess.js';
import * as customerServiceWindow from './customerServiceWindow.js';
import { decryptMetaToken } from './tokenCrypto.js';

export async function authorizeOutboundMedia(req, svc, request, { requireWindow, requireConnected = true }) {
  const auth = await validateMetaCaller(req, svc, request.companyId, { roles: META_SEND_ROLES });
  if (!auth.ok) return auth;
  const scope = await resolveMetaConversationVisibility(svc, auth);
  if (!scope.ok) return { ok: false, status: scope.status, error: scope.error };
  const conversation = await authorizeMetaConversation(svc, scope, {
    conversationId: request.conversationId,
    instanceId: request.instanceId,
  });
  if (!conversation.ok) return { ok: false, status: conversation.status, error: conversation.error };

  const instance = await svc
    .from('meta_whatsapp_instances')
    .select('id, company_id, phone_number_id, status, deleted_at')
    .eq('company_id', auth.companyId)
    .eq('id', request.instanceId)
    .is('deleted_at', null)
    .maybeSingle();
  if (instance.error) return { ok: false, status: 503, error: 'instance_unavailable' };
  if (!instance.data || typeof instance.data.phone_number_id !== 'string') {
    return { ok: false, status: 409, error: 'instance_not_connected' };
  }
  if (requireConnected && instance.data.status !== 'connected') {
    return { ok: false, status: 409, error: 'instance_not_connected' };
  }

  const destination = await svc
    .from('meta_conversations')
    .select('id, wa_id')
    .eq('company_id', auth.companyId)
    .eq('instance_id', request.instanceId)
    .eq('id', request.conversationId)
    .maybeSingle();
  if (destination.error || !destination.data) return { ok: false, status: 404, error: 'conversation_not_found' };
  const waId = String(destination.data.wa_id || '').replace(/\D/g, '');
  if (waId.length < 8) return { ok: false, status: 409, error: 'conversation_not_found' };

  if (requireWindow) {
    const loaded = await customerServiceWindow.loadLastInboundTimestamp(svc, {
      companyId: auth.companyId,
      instanceId: request.instanceId,
      conversationId: request.conversationId,
    });
    if (!loaded.ok) return { ok: false, status: 409, error: 'customer_service_window_unproven' };
    const window = customerServiceWindow.resolveCustomerServiceWindow({ lastInboundAt: loaded.lastInboundAt });
    if (window.state !== 'open') {
      return { ok: false, status: 409, error: window.state === 'closed' ? 'customer_service_window_closed' : 'customer_service_window_unproven' };
    }
  }

  return {
    ok: true,
    auth,
    phoneNumberId: instance.data.phone_number_id,
    waId,
  };
}

export async function resolveAccessToken(svc, instanceId) {
  const { data, error } = await svc
    .from('meta_whatsapp_credentials')
    .select('access_token_enc')
    .eq('instance_id', instanceId)
    .maybeSingle();
  if (error || typeof data?.access_token_enc !== 'string') return null;
  try {
    const token = decryptMetaToken(data.access_token_enc);
    return typeof token === 'string' && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}
