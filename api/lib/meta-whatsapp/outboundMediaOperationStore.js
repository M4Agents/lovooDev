import { isUuid } from './outboundAudioOperation.js';
import {
  META_OUTBOUND_MEDIA_TABLE,
  buildObjectKey,
  sameIdentity,
} from './outboundMediaContract.js';

const COLUMNS = [
  'company_id', 'operation_id', 'user_id', 'instance_id', 'conversation_id',
  'object_key', 'original_filename', 'mime_type', 'file_type', 'size_bytes',
  'caption', 'status', 'graph_media_id', 'wamid', 'error_code', 'created_at',
  'graph_started_at', 'completed_at',
].join(', ');

function pair(companyId, operationId) {
  if (!isUuid(companyId) || !isUuid(operationId)) return null;
  return { companyId: companyId.toLowerCase(), operationId: operationId.toLowerCase() };
}

export async function selectMediaOperation(svc, companyId, operationId) {
  const ids = pair(companyId, operationId);
  if (!ids || !svc) return { ok: false, reason: 'invalid_identity' };
  const { data, error } = await svc
    .from(META_OUTBOUND_MEDIA_TABLE)
    .select(COLUMNS)
    .eq('company_id', ids.companyId)
    .eq('operation_id', ids.operationId)
    .maybeSingle();
  if (error) return { ok: false, reason: 'db_error' };
  if (!data) return { ok: false, reason: 'not_found' };
  return { ok: true, row: data };
}

export async function insertUploadAuthorized(svc, request, userId) {
  if (!sameIdentity({
    company_id: request.companyId,
    operation_id: request.operationId,
    user_id: userId,
    instance_id: request.instanceId,
    conversation_id: request.conversationId,
    object_key: buildObjectKey(request),
    mime_type: request.mimeType,
    file_type: request.fileType,
    size_bytes: request.sizeBytes,
    original_filename: request.originalFilename,
  }, request, userId)) {
    return { ok: false, reason: 'invalid_identity' };
  }
  const { data, error } = await svc
    .from(META_OUTBOUND_MEDIA_TABLE)
    .insert({
      company_id: request.companyId,
      operation_id: request.operationId,
      user_id: userId,
      instance_id: request.instanceId,
      conversation_id: request.conversationId,
      object_key: buildObjectKey(request),
      original_filename: request.originalFilename,
      mime_type: request.mimeType,
      file_type: request.fileType,
      size_bytes: request.sizeBytes,
      status: 'upload_authorized',
    })
    .select(COLUMNS)
    .maybeSingle();
  if (error) return { ok: false, reason: error.code === '23505' ? 'unique_violation' : 'db_error' };
  return { ok: true, row: data };
}

async function transition(svc, ids, from, patch) {
  const { data, error } = await svc
    .from(META_OUTBOUND_MEDIA_TABLE)
    .update(patch)
    .eq('company_id', ids.companyId)
    .eq('operation_id', ids.operationId)
    .eq('status', from)
    .select(COLUMNS)
    .maybeSingle();
  if (error) return { ok: false, reason: 'db_error' };
  if (!data) return { ok: false, reason: 'not_claimed' };
  return { ok: true, row: data };
}

export async function markUploaded(svc, companyId, operationId) {
  const ids = pair(companyId, operationId);
  if (!ids) return { ok: false, reason: 'invalid_identity' };
  return transition(svc, ids, 'upload_authorized', { status: 'uploaded' });
}

export async function claimGraphSend(svc, companyId, operationId, caption) {
  const ids = pair(companyId, operationId);
  if (!ids) return { ok: false, reason: 'invalid_identity' };
  return transition(svc, ids, 'uploaded', {
    status: 'graph_in_flight',
    graph_started_at: new Date().toISOString(),
    caption: caption ?? null,
  });
}

export async function markGraphAccepted(svc, companyId, operationId, wamid, graphMediaId) {
  const ids = pair(companyId, operationId);
  if (!ids || typeof wamid !== 'string' || wamid.length === 0) return { ok: false, reason: 'invalid_identity' };
  return transition(svc, ids, 'graph_in_flight', {
    status: 'graph_accepted',
    wamid,
    graph_media_id: graphMediaId ?? null,
  });
}

export async function markUnknown(svc, companyId, operationId, errorCode) {
  const ids = pair(companyId, operationId);
  if (!ids) return { ok: false, reason: 'invalid_identity' };
  return transition(svc, ids, 'graph_in_flight', {
    status: 'unknown',
    error_code: String(errorCode || 'graph_ambiguous').slice(0, 100),
  });
}

export async function markCompleted(svc, companyId, operationId) {
  const ids = pair(companyId, operationId);
  if (!ids) return { ok: false, reason: 'invalid_identity' };
  return transition(svc, ids, 'graph_accepted', {
    status: 'completed',
    completed_at: new Date().toISOString(),
  });
}

export async function markAbandoned(svc, companyId, operationId, fromStatus) {
  const ids = pair(companyId, operationId);
  if (!ids || (fromStatus !== 'upload_authorized' && fromStatus !== 'uploaded')) {
    return { ok: false, reason: 'invalid_identity' };
  }
  return transition(svc, ids, fromStatus, { status: 'abandoned', error_code: 'abandoned' });
}
