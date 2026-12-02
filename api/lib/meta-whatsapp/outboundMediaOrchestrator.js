import {
  assertSignedUploadGrant,
  buildObjectKey,
  canAbandonOperation,
  graphFailureIsAmbiguous,
  magicMatches,
  sameIdentity,
  sourceRefFor,
} from './outboundMediaContract.js';
import { authorizeOutboundMedia, resolveAccessToken } from './outboundMediaAccess.js';
import {
  claimGraphSend,
  insertUploadAuthorized,
  markAbandoned,
  markCompleted,
  markGraphAccepted,
  markUnknown,
  markUploaded,
  selectMediaOperation,
} from './outboundMediaOperationStore.js';
import { persistAcceptedMedia } from './outboundMediaPersistence.js';

function http(status, body) {
  return { status, body };
}

async function loadBound(svc, request, userId) {
  const selected = await selectMediaOperation(svc, request.companyId, request.operationId);
  if (!selected.ok && selected.reason === 'not_found') return { ok: true, row: null };
  if (!selected.ok) return { ok: false, result: http(503, { error: 'operation_unavailable' }) };
  if (!sameIdentity(selected.row, request, userId)) {
    return { ok: false, result: http(409, { error: 'operation_conflict' }) };
  }
  return { ok: true, row: selected.row };
}

function objectMatches(info, prefix, request) {
  if (!info || Number(info.size) !== request.sizeBytes || info.contentType !== request.mimeType) return false;
  return magicMatches(request.mimeType, prefix);
}

export async function prepareOutboundMediaUpload({ req, svc, request, storage }) {
  const access = await authorizeOutboundMedia(req, svc, request, { requireWindow: true });
  if (!access.ok) return http(access.status, { error: access.error });
  let bound = await loadBound(svc, request, access.auth.userId);
  if (!bound.ok) return bound.result;
  if (!bound.row) {
    const inserted = await insertUploadAuthorized(svc, request, access.auth.userId);
    if (!inserted.ok && inserted.reason === 'unique_violation') {
      bound = await loadBound(svc, request, access.auth.userId);
      if (!bound.ok) return bound.result;
    } else if (!inserted.ok) {
      return http(503, { error: 'operation_unavailable' });
    } else {
      bound = { ok: true, row: inserted.row };
    }
  }
  const row = bound.row;
  if (!row) return http(503, { error: 'operation_unavailable' });
  if (row.status !== 'upload_authorized') {
    if (row.status === 'uploaded' || row.status === 'graph_accepted' || row.status === 'completed') {
      return http(200, { ok: true, operationId: row.operation_id, alreadyStored: true });
    }
    return http(409, { error: row.status === 'unknown' ? 'operation_unknown' : 'operation_conflict' });
  }

  const info = await storage.info(buildObjectKey(request));
  if (info) {
    const prefix = await storage.readPrefix(buildObjectKey(request));
    if (!objectMatches(info, prefix, request)) return http(409, { error: 'object_mismatch' });
    const marked = await markUploaded(svc, request.companyId, request.operationId);
    if (!marked.ok) return http(409, { error: 'operation_conflict' });
    return http(200, { ok: true, operationId: request.operationId, alreadyStored: true });
  }

  const signed = await storage.createSignedUploadUrl(buildObjectKey(request));
  const grant = assertSignedUploadGrant({ ...signed, upsert: false });
  return http(200, {
    ok: true,
    operationId: request.operationId,
    alreadyStored: false,
    upload: { signedUrl: grant.signedUrl, token: grant.token },
  });
}

async function finishPersistence(svc, row) {
  const persisted = await persistAcceptedMedia(svc, row);
  if (!persisted.ok) return http(503, { error: 'persistence_pending' });
  const completed = await markCompleted(svc, row.company_id, row.operation_id);
  if (completed.ok) return http(200, { ok: true, idempotent: true });
  if (completed.reason !== 'not_claimed') return http(503, { error: 'persistence_pending' });
  const again = await selectMediaOperation(svc, row.company_id, row.operation_id);
  if (again.ok && again.row.status === 'completed' && again.row.wamid === row.wamid) {
    return http(200, { ok: true, idempotent: true });
  }
  return http(503, { error: 'persistence_pending' });
}

export async function sendOutboundMedia({ req, svc, request, storage, graph }) {
  const access = await authorizeOutboundMedia(req, svc, request, { requireWindow: false, requireConnected: false });
  if (!access.ok) return http(access.status, { error: access.error });
  const bound = await loadBound(svc, request, access.auth.userId);
  if (!bound.ok) return bound.result;
  const row = bound.row;
  if (!row) return http(404, { error: 'operation_not_found' });
  if (row.status === 'completed') return http(200, { ok: true, idempotent: true });
  if (row.status === 'graph_accepted') return finishPersistence(svc, row);
  if (row.status === 'graph_in_flight') return http(409, { error: 'operation_in_progress' });
  if (row.status === 'unknown' || row.status === 'abandoned') return http(409, { error: 'operation_unknown' });

  const windowed = await authorizeOutboundMedia(req, svc, request, { requireWindow: true });
  if (!windowed.ok) return http(windowed.status, { error: windowed.error });

  const objectKey = buildObjectKey(request);
  const info = await storage.info(objectKey);
  const prefix = info ? await storage.readPrefix(objectKey) : null;
  if (!objectMatches(info, prefix, request)) return http(409, { error: 'object_mismatch' });
  if (row.status === 'upload_authorized') {
    const uploaded = await markUploaded(svc, request.companyId, request.operationId);
    if (!uploaded.ok) return http(409, { error: 'operation_conflict' });
  }

  const claimed = await claimGraphSend(svc, request.companyId, request.operationId, request.caption);
  if (!claimed.ok) {
    const again = await selectMediaOperation(svc, request.companyId, request.operationId);
    if (again.ok && again.row.status === 'graph_accepted') return finishPersistence(svc, again.row);
    if (again.ok && again.row.status === 'completed') return http(200, { ok: true, idempotent: true });
    if (again.ok && again.row.status === 'graph_in_flight') return http(409, { error: 'operation_in_progress' });
    return http(409, { error: 'operation_unknown' });
  }

  try {
    const bytes = await storage.readObject(objectKey);
    if (!bytes || bytes.length !== request.sizeBytes) throw Object.assign(new Error('size'), { code: 'upload_media_invalid_input' });
    const token = await resolveAccessToken(svc, request.instanceId);
    if (!token) throw Object.assign(new Error('credential'), { code: 'send_media_failed' });
    const uploaded = await graph.uploadMedia(token, access.phoneNumberId, bytes, request.mimeType, request.safeFilename);
    const sent = await graph.sendSessionMediaMessage(token, access.phoneNumberId, access.waId, uploaded.id ?? uploaded.mediaId, request.graphType, {
      caption: request.caption,
      filename: request.originalFilename,
    });
    const accepted = await markGraphAccepted(svc, request.companyId, request.operationId, sent.messageId, uploaded.id ?? uploaded.mediaId);
    if (!accepted.ok) return http(503, { error: 'persistence_pending' });
    return finishPersistence(svc, accepted.row);
  } catch (error) {
    if (graphFailureIsAmbiguous(error)) {
      await markUnknown(svc, request.companyId, request.operationId, error.code);
      return http(409, { error: 'operation_unknown' });
    }
    await markUnknown(svc, request.companyId, request.operationId, 'graph_ambiguous');
    return http(409, { error: 'operation_unknown' });
  }
}

export async function abandonOutboundMedia({ svc, storage, row, hasReference, nowMs }) {
  if (!canAbandonOperation(row, { hasReference, nowMs })) return { ok: false, reason: 'not_abandoned' };
  const sourceRef = sourceRefFor(row.operation_id);
  const byKey = await svc.from('company_media_library').select('id').eq('company_id', row.company_id).eq('s3_key', row.object_key).limit(1);
  const bySource = await svc.from('company_media_library').select('id').eq('company_id', row.company_id).eq('source_ref', sourceRef).limit(1);
  if (byKey.error || bySource.error) return { ok: false, reason: 'reference_unknown' };
  if ((byKey.data ?? []).length > 0 || (bySource.data ?? []).length > 0) return { ok: false, reason: 'referenced' };
  const abandoned = await markAbandoned(svc, row.company_id, row.operation_id, row.status);
  if (!abandoned.ok) return { ok: false, reason: 'not_claimed' };
  await storage.remove(row.object_key);
  return { ok: true };
}
