import { isUuid, parseOperationId } from './outboundAudioOperation.js';
import { isValidGraphWamid } from './graphAudioOutcome.js';

export const META_OUTBOUND_MEDIA_TABLE = 'meta_outbound_media_operations';
export const META_CHAT_MEDIA_BUCKET = 'meta-chat-media';
export const ABANDON_AFTER_MS = 2 * 60 * 60 * 1000;
export const SOURCE_PREFIX = 'meta-outbound-media:';

export const MEDIA_RULES = Object.freeze({
  'image/jpeg': { fileType: 'image', maxBytes: 5 * 1024 * 1024, filename: 'media.jpg' },
  'image/png': { fileType: 'image', maxBytes: 5 * 1024 * 1024, filename: 'media.png' },
  'video/mp4': { fileType: 'video', maxBytes: 16 * 1024 * 1024, filename: 'media.mp4' },
  'video/3gpp': { fileType: 'video', maxBytes: 16 * 1024 * 1024, filename: 'media.3gp' },
  'application/pdf': { fileType: 'document', maxBytes: 30 * 1024 * 1024, filename: 'media.pdf' },
});

const GRAPH_TYPES = Object.freeze({
  image: 'image',
  video: 'video',
  document: 'document',
});

export function directStorageWriteAllowed(bucketId) {
  return bucketId !== META_CHAT_MEDIA_BUCKET;
}

export function assertSignedUploadGrant(grant) {
  if (!grant || grant.upsert !== false) {
    throw Object.assign(new Error('signed upload rejected'), { code: 'signed_upload_rejected' });
  }
  if (typeof grant.signedUrl !== 'string' || grant.signedUrl.length === 0 || grant.signedUrl.includes('/object/public/')) {
    throw Object.assign(new Error('signed upload rejected'), { code: 'signed_upload_rejected' });
  }
  if (typeof grant.token !== 'string' || grant.token.length === 0) {
    throw Object.assign(new Error('signed upload rejected'), { code: 'signed_upload_rejected' });
  }
  return grant;
}

export function parseMediaRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const operation = parseOperationId(body.operation_id);
  if (!operation.ok || !isUuid(body.company_id) || !isUuid(body.instance_id) || !isUuid(body.conversation_id)) {
    return null;
  }
  const rule = MEDIA_RULES[body.mime_type];
  const size = body.size_bytes;
  if (!rule || typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > rule.maxBytes) return null;
  const filename = typeof body.filename === 'string' ? body.filename.trim() : '';
  if (filename.length < 1 || filename.length > 200 || filename.includes('/') || filename.includes('\\')) return null;
  const caption = body.caption == null ? null : body.caption;
  if (caption != null && (typeof caption !== 'string' || caption.length > 1024)) return null;
  return {
    companyId: body.company_id.toLowerCase(),
    instanceId: body.instance_id.toLowerCase(),
    conversationId: body.conversation_id.toLowerCase(),
    operationId: operation.operationId,
    mimeType: body.mime_type,
    fileType: rule.fileType,
    graphType: GRAPH_TYPES[rule.fileType],
    sizeBytes: size,
    safeFilename: rule.filename,
    originalFilename: filename,
    caption,
  };
}

export function buildObjectKey(request) {
  return `biblioteca/companies/${request.companyId}/meta-outbound/${request.operationId}/${request.safeFilename}`;
}

export function sameIdentity(row, request, userId) {
  if (!row || !request || !isUuid(userId)) return false;
  return row.company_id === request.companyId
    && row.operation_id === request.operationId
    && row.user_id === userId
    && row.instance_id === request.instanceId
    && row.conversation_id === request.conversationId
    && row.object_key === buildObjectKey(request)
    && row.mime_type === request.mimeType
    && row.file_type === request.fileType
    && Number(row.size_bytes) === request.sizeBytes
    && row.original_filename === request.originalFilename;
}

export function magicMatches(mimeType, prefix) {
  if (!prefix || prefix.length < 4) return false;
  const bytes = Uint8Array.from(prefix);
  if (mimeType === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === 'image/png') return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (mimeType === 'application/pdf') {
    return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
  }
  const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 32))).toString('latin1');
  if (mimeType === 'video/mp4' || mimeType === 'video/3gpp') return head.includes('ftyp');
  return false;
}

export function graphFailureIsAmbiguous(error) {
  const code = error?.code;
  return code == null
    || code === 'send_media_timeout'
    || code === 'send_media_network_error'
    || code === 'send_media_invalid_response'
    || code === 'send_media_failed'
    || code === 'upload_media_timeout'
    || code === 'upload_media_network_error'
    || code === 'upload_media_invalid_response'
    || code === 'upload_media_failed'
    || code === 'upload_media_invalid_input'
    || code === 'send_media_invalid_input';
}

export function canAbandonOperation(row, { hasReference, nowMs }) {
  if (!row || hasReference === true || row.wamid) return false;
  if (row.status !== 'upload_authorized' && row.status !== 'uploaded') return false;
  if (row.graph_started_at != null || row.completed_at != null) return false;
  const created = Date.parse(row.created_at);
  if (!Number.isFinite(created) || !Number.isFinite(nowMs)) return false;
  return nowMs - created >= ABANDON_AFTER_MS;
}

export function sourceRefFor(operationId) {
  const parsed = parseOperationId(operationId);
  if (!parsed.ok) return null;
  return `${SOURCE_PREFIX}${parsed.operationId}`;
}

export function isPersistableWamid(value) {
  return isValidGraphWamid(value);
}
