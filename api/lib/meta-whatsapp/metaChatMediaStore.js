// Bucket privado das imagens, vídeos e documentos de conversa Meta.
// Áudio permanece no S3. Biblioteca, templates e Uazapi usam outro bucket.

export const META_CHAT_MEDIA_BUCKET = 'meta-chat-media';
export const PUBLIC_MEDIA_BUCKET = 'aws-lovoocrm-media';
export const META_CHAT_SIGNED_URL_TTL_SECONDS = 300;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WAMID_RE = /^[A-Za-z0-9._=-]{1,200}$/;
const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,198}$/;

export function isAuthorizedMetaChatStorageKey(companyId, s3Key) {
  if (typeof companyId !== 'string' || typeof s3Key !== 'string') return false;
  if (!UUID_RE.test(companyId)) return false;
  const key = s3Key.trim();
  if (key.length === 0 || key.length > 2048) return false;
  if (
    key.startsWith('http://')
    || key.startsWith('https://')
    || key.includes('\\')
    || key.includes('\0')
    || key.includes('..')
    || key.includes('//')
    || /%2e/i.test(key)
  ) return false;
  const parts = key.split('/');
  if (parts.length !== 6) return false;
  if (parts[0] !== 'biblioteca' || parts[1] !== 'companies') return false;
  if (parts[3] !== 'meta-inbound' && parts[3] !== 'meta-outbound') return false;
  if (parts[2].toLowerCase() !== companyId.toLowerCase()) return false;
  if (!UUID_RE.test(parts[4]) || !SAFE_FILENAME.test(parts[5])) return false;
  return true;
}

export function isProtectedConversationAsset(asset, companyId) {
  if (!asset || asset.company_id !== companyId) return false;
  const source = typeof asset.source_ref === 'string' ? asset.source_ref : '';
  if (source.startsWith('meta-inbound:') || source.startsWith('meta-outbound:')) return true;
  if (isAuthorizedMetaChatStorageKey(companyId, asset.s3_key)) return true;
  if (asset.file_type !== 'audio' || typeof asset.s3_key !== 'string' || typeof companyId !== 'string') {
    return false;
  }
  const key = asset.s3_key.toLowerCase();
  const company = companyId.toLowerCase();
  return key.startsWith(`clientes/${company}/meta-inbound/`)
    || key.startsWith(`clientes/${company}/meta-outbound/`);
}

export function conversationPreviewUrl(asset, companyId) {
  if (isProtectedConversationAsset(asset, companyId)) return null;
  return typeof asset?.preview_url === 'string' && asset.preview_url.trim().length > 0
    ? asset.preview_url
    : null;
}

export function canSignMetaChatAsset({ companyId, conversationId, message, asset }) {
  if (!message || !asset) return false;
  if (!UUID_RE.test(conversationId) || message.conversation_id !== conversationId) return false;
  if (message.media_asset_id !== asset.id) return false;
  if (!['image', 'video', 'document'].includes(asset.file_type)) return false;
  if (typeof asset.source_ref !== 'string' || typeof asset.s3_key !== 'string') return false;
  if (!isAuthorizedMetaChatStorageKey(companyId, asset.s3_key)) return false;
  const kind = asset.s3_key.split('/')[3];
  if (asset.source_ref.startsWith('meta-inbound:')) {
    if (kind !== 'meta-inbound') return false;
    return WAMID_RE.test(asset.source_ref.slice('meta-inbound:'.length));
  }
  if (asset.source_ref.startsWith('meta-outbound-media:')) {
    if (kind !== 'meta-outbound') return false;
    return UUID_RE.test(asset.source_ref.slice('meta-outbound-media:'.length));
  }
  return false;
}

export async function signMetaChatObject({ svc, companyId, objectKey }) {
  if (!isAuthorizedMetaChatStorageKey(companyId, objectKey)) {
    throw Object.assign(new Error('meta chat key rejected'), { code: 'meta_chat_key_rejected' });
  }
  const signed = await svc.storage
    .from(META_CHAT_MEDIA_BUCKET)
    .createSignedUrl(objectKey, META_CHAT_SIGNED_URL_TTL_SECONDS);
  const url = signed?.data?.signedUrl;
  if (signed?.error || typeof url !== 'string' || url.length === 0 || url.includes('/object/public/')) {
    throw Object.assign(new Error('meta chat sign failed'), { code: 'meta_chat_sign_failed' });
  }
  return url;
}
