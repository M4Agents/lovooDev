import { createHmac } from 'crypto';

const USER_ID_RE = /^[0-9]{1,32}$/;

export function hashMetaUserId(userId) {
  const key = process.env.META_USER_HASH_KEY_V1;
  if (typeof key !== 'string' || Buffer.byteLength(key) < 32) return null;
  if (typeof userId !== 'string' || !USER_ID_RE.test(userId)) return null;
  return createHmac('sha256', key).update(userId, 'utf8').digest('hex');
}
