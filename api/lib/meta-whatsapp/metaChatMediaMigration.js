// Planejamento da cópia idempotente. Não abre cliente e não apaga objeto.

import { isAuthorizedMetaChatStorageKey } from './metaChatMediaStore.js';

const FILE_TYPES = new Set(['image', 'video', 'document']);

export function planMetaChatCopy(row) {
  if (!row || !FILE_TYPES.has(row.file_type)) return { action: 'ignore' };
  const source = typeof row.source_ref === 'string' ? row.source_ref : '';
  if (!source.startsWith('meta-inbound:')) return { action: 'ignore' };
  if (!isAuthorizedMetaChatStorageKey(row.company_id, row.s3_key)) {
    return { action: 'reject', reason: 'key' };
  }
  const declaredSize = typeof row.file_size === 'number' ? row.file_size : null;
  const base = { key: row.s3_key, declaredSize };
  const preview = typeof row.preview_url === 'string' ? row.preview_url.trim() : '';
  if (preview.length === 0) return { ...base, action: 'verify_private' };
  return { ...base, action: 'copy' };
}

const SHA256_RE = /^[a-f0-9]{64}$/;

export function sameContentSha256(left, right) {
  return SHA256_RE.test(left ?? '') && left === right;
}

export function reconcileMetaChatObject(plan, source, destination) {
  if (!plan || plan.action === 'ignore') return { ...plan, ok: true };
  if (plan.action === 'reject') return { ...plan, ok: false };
  if (plan.action === 'verify_private') {
    if (!destination?.exists || !SHA256_RE.test(destination.sha256 ?? '')) {
      return { ...plan, action: destination?.exists ? 'unverified' : 'missing_private', ok: false };
    }
    return { ...plan, action: 'already_private', ok: true };
  }
  if (destination?.exists) {
    if (sameContentSha256(source?.sha256, destination.sha256)) {
      return { ...plan, action: 'skip_existing', ok: true };
    }
    return { ...plan, action: 'conflict', ok: false };
  }
  if (!source?.exists || !SHA256_RE.test(source?.sha256 ?? '')) {
    return { ...plan, action: source?.exists ? 'unverified' : 'missing_source', ok: false };
  }
  return { ...plan, action: 'copy', ok: true };
}

export function planPostDeployReconcile(row) {
  return planMetaChatCopy(row);
}

export function planMetaChatRollback(row) {
  return {
    key: row?.s3_key ?? null,
    deletePrivate: false,
    republish: false,
    action: 'retain_private',
  };
}
