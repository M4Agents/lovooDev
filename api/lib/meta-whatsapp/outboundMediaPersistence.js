import { isUuid } from './outboundAudioOperation.js';
import { isValidGraphWamid } from './graphAudioOutcome.js';
import { sourceRefFor } from './outboundMediaContract.js';

async function insertOrRecover(svc, table, row, match) {
  const inserted = await svc.from(table).insert(row).select('id').maybeSingle();
  if (!inserted.error && isUuid(inserted.data?.id)) return { ok: true, id: inserted.data.id };
  if (inserted.error?.code !== '23505') return { ok: false, error: 'insert_failed' };
  const existing = await svc.from(table).select('id, company_id, instance_id, conversation_id, meta_message_id, media_asset_id, source_ref, s3_key').match(match).maybeSingle();
  if (existing.error || !existing.data) return { ok: false, error: 'insert_failed' };
  const same = Object.entries(match).every(([key, value]) => existing.data[key] === value);
  if (!same || !isUuid(existing.data.id)) return { ok: false, error: 'conflict' };
  return { ok: true, id: existing.data.id, existing: true };
}

export async function persistAcceptedMedia(svc, row) {
  if (!row || !isValidGraphWamid(row.wamid)) return { ok: false, error: 'invalid_wamid' };
  const sourceRef = sourceRefFor(row.operation_id);
  if (!sourceRef) return { ok: false, error: 'invalid_operation' };
  const library = await insertOrRecover(svc, 'company_media_library', {
    company_id: row.company_id,
    folder_path: '/',
    original_filename: row.original_filename,
    s3_key: row.object_key,
    file_type: row.file_type,
    mime_type: row.mime_type,
    file_size: Number(row.size_bytes),
    preview_url: null,
    created_by: null,
    source_ref: sourceRef,
  }, {
    company_id: row.company_id,
    source_ref: sourceRef,
    s3_key: row.object_key,
  });
  if (!library.ok) return library;

  const tracking = await insertOrRecover(svc, 'meta_whatsapp_messages', {
    company_id: row.company_id,
    instance_id: row.instance_id,
    meta_message_id: row.wamid,
    status: 'accepted',
  }, {
    company_id: row.company_id,
    instance_id: row.instance_id,
    meta_message_id: row.wamid,
  });
  if (!tracking.ok) return tracking;

  const chat = await insertOrRecover(svc, 'meta_messages', {
    company_id: row.company_id,
    instance_id: row.instance_id,
    conversation_id: row.conversation_id,
    meta_message_id: row.wamid,
    direction: 'outbound',
    message_type: row.file_type,
    body: row.caption ?? null,
    media_asset_id: library.id,
    provider_timestamp: new Date().toISOString(),
  }, {
    company_id: row.company_id,
    instance_id: row.instance_id,
    conversation_id: row.conversation_id,
    meta_message_id: row.wamid,
    media_asset_id: library.id,
  });
  if (!chat.ok) return chat;
  return { ok: true, mediaAssetId: library.id, chatMessageId: chat.id };
}
