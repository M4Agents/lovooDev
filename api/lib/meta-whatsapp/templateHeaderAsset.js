// Normaliza a referência de cabeçalho gravada pelo seletor do chat.
// cml e UUID puro seguem para a biblioteca. lmu passa pela importação idempotente.

import { UUID_RE } from './mediaConstants.js'
import { importLeadMediaToLibrary } from './importLeadMedia.js'
import { validateMediaAsset } from './mediaAsset.js'

const PICKER_RE = /^(cml|lmu):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

const IMPORT_CODES = {
  source_not_found: 'media_asset_not_found',
  source_file_not_found: 'media_asset_not_found',
  invalid_request: 'media_asset_invalid',
  media_type_unsupported: 'media_asset_type_unsupported',
  media_type_unknown: 'media_asset_type_unknown',
  media_type_mismatch: 'media_asset_type_mismatch',
  media_too_large: 'media_asset_too_large',
  source_unavailable: 'media_asset_download_failed',
  internal_error: 'media_asset_download_failed',
  conflict_error: 'media_asset_not_found',
}

function fail(code) {
  const error = new Error(code)
  error.code = code
  return error
}

export function parseHeaderAssetRef(value) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (UUID_RE.test(raw)) return { source: 'cml', uuid: raw.toLowerCase() }
  const match = PICKER_RE.exec(raw)
  if (!match) return null
  return { source: match[1].toLowerCase(), uuid: match[2].toLowerCase() }
}

export async function resolveTemplateHeaderAsset({ supabase, companyId, headerMediaAssetId, expectedMediaType }) {
  const parsed = parseHeaderAssetRef(headerMediaAssetId)
  if (!parsed) throw fail('media_asset_invalid')

  let assetId = parsed.uuid
  if (parsed.source === 'lmu') {
    const imported = await importLeadMediaToLibrary({
      svc: supabase,
      companyId,
      sourceId: parsed.uuid,
      createdBy: null,
    })
    if (!imported.ok) throw fail(IMPORT_CODES[imported.error] || 'media_asset_not_found')
    assetId = imported.id
  }

  return validateMediaAsset({ supabase, companyId, assetId, expectedMediaType })
}
