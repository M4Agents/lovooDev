// Importação idempotente de lead_media_unified para company_media_library.
// A autorização da mídia acontece antes do download e do upload.

import { fileTypeFromBlob } from 'file-type'
import { downloadAwsBytes } from './awsDownload.js'
import {
  UUID_RE,
  MEDIA_SIZE_LIMITS,
  MIME_TO_MEDIA_TYPE,
  sanitizeFilename,
} from './mediaConstants.js'

const STORAGE_BUCKET = 'aws-lovoocrm-media'
const STORAGE_IMPORT_BASE = 'biblioteca/companies'
const DB_FILE_TYPE_TO_MEDIA = { image: 'IMAGE', video: 'VIDEO', document: 'DOCUMENT' }
const MIME_TO_EXT = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['video/mp4', 'mp4'],
  ['video/3gpp', '3gp'],
  ['application/pdf', 'pdf'],
])

function result(error, status) {
  return { ok: false, error, status }
}

async function cleanupDestination(svc, destinationKey) {
  try {
    await svc.storage.from(STORAGE_BUCKET).remove([destinationKey])
  } catch {
    console.error('[meta/media/import] cleanup-destination-failed — orphan possible')
  }
}

export async function importLeadMediaToLibrary({ svc, companyId, sourceId, createdBy }) {
  if (!sourceId || !UUID_RE.test(sourceId) || !companyId) return result('invalid_request', 400)

  const sourceRef = `lmu:${sourceId.toLowerCase()}`
  const { data: existing } = await svc
    .from('company_media_library')
    .select('id')
    .eq('company_id', companyId)
    .eq('source_ref', sourceRef)
    .maybeSingle()
  if (existing?.id) return { ok: true, id: existing.id }

  const { data: source, error: sourceErr } = await svc
    .from('lead_media_unified')
    .select('id, s3_key, file_size, mime_type, original_filename, file_type')
    .eq('id', sourceId.toLowerCase())
    .eq('company_id', companyId)
    .maybeSingle()
  if (sourceErr || !source) return result('source_not_found', 404)
  if (!source.s3_key?.startsWith(`clientes/${companyId}/`)) {
    console.error('[meta/media/import] prefix-violation detected', { companyId })
    return result('internal_error', 500)
  }

  const expectedMediaType = DB_FILE_TYPE_TO_MEDIA[source.file_type]
  if (!expectedMediaType) return result('media_type_unsupported', 422)
  const sizeLimit = MEDIA_SIZE_LIMITS[expectedMediaType]
  if (typeof source.file_size === 'number' && source.file_size > sizeLimit) {
    return result('media_too_large', 422)
  }

  let buffer
  try {
    buffer = await downloadAwsBytes({ svc, companyId, key: source.s3_key })
  } catch (err) {
    if (err.code === 'aws_object_not_found') return result('source_file_not_found', 404)
    if (err.code === 'aws_credentials_unavailable') return result('internal_error', 500)
    return result('source_unavailable', 502)
  }
  if (buffer.length > sizeLimit) return result('media_too_large', 422)

  const detected = await fileTypeFromBlob(new Blob([buffer]))
  if (!detected) return result('media_type_unknown', 422)
  const detectedMediaType = MIME_TO_MEDIA_TYPE.get(detected.mime)
  if (!detectedMediaType) return result('media_type_unsupported', 422)
  if (detectedMediaType !== expectedMediaType) return result('media_type_mismatch', 422)

  const importId = crypto.randomUUID()
  const ext = MIME_TO_EXT.get(detected.mime) ?? 'bin'
  const displayFilename = expectedMediaType === 'DOCUMENT'
    ? sanitizeFilename(source.original_filename)
    : `${importId}.${ext}`
  const destinationKey = `${STORAGE_IMPORT_BASE}/${companyId}/meta-imports/${importId}/${displayFilename}`
  const { error: uploadErr } = await svc.storage.from(STORAGE_BUCKET).upload(destinationKey, buffer, {
    contentType: detected.mime,
    upsert: false,
  })
  if (uploadErr) return result('internal_error', 500)

  const { data: urlData } = svc.storage.from(STORAGE_BUCKET).getPublicUrl(destinationKey)
  const { data: inserted, error: insertErr } = await svc
    .from('company_media_library')
    .insert({
      company_id: companyId,
      folder_path: '/',
      original_filename: sanitizeFilename(source.original_filename),
      s3_key: destinationKey,
      file_type: source.file_type,
      mime_type: detected.mime,
      file_size: buffer.length,
      preview_url: urlData?.publicUrl ?? null,
      created_by: createdBy,
      source_ref: sourceRef,
    })
    .select('id')
    .single()

  if (insertErr) {
    await cleanupDestination(svc, destinationKey)
    if (insertErr.code !== '23505') return result('internal_error', 500)
    const { data: raceWinner } = await svc
      .from('company_media_library')
      .select('id')
      .eq('company_id', companyId)
      .eq('source_ref', sourceRef)
      .maybeSingle()
    if (raceWinner?.id) return { ok: true, id: raceWinner.id }
    return result('conflict_error', 409)
  }

  return { ok: true, id: inserted.id }
}
