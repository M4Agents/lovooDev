// Exemplo de cabeçalho na criação de template.
// A biblioteca continua em company_media_library.
// O envio local grava o arquivo em lead_media_unified, com chave de biblioteca.
// Esse caso é importado para a biblioteca e só então validado.
// Mídia recebida de conversa não entra por este caminho.

import { parseLibraryObjectKey } from '../media/libraryUpload/objectKey.js';
import { importLeadMediaToLibrary } from './importLeadMedia.js';
import { validateMediaAsset } from './mediaAsset.js';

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
};

function fail(code) {
  return Object.assign(new Error(code), { code });
}

function sameCompany(left, right) {
  return typeof left === 'string'
    && typeof right === 'string'
    && left.toLowerCase() === right.toLowerCase();
}

async function libraryUploadKey(supabase, companyId, assetId) {
  const { data, error } = await supabase
    .from('lead_media_unified')
    .select('id, s3_key')
    .eq('id', assetId)
    .eq('company_id', companyId)
    .maybeSingle();
  if (error) throw fail('internal_error');
  if (!data?.s3_key) return null;
  const parsed = parseLibraryObjectKey(data.s3_key);
  if (!parsed || !sameCompany(parsed.companyId, companyId)) return null;
  return data.s3_key;
}

export async function resolveTemplateSampleAsset({
  supabase,
  companyId,
  assetId,
  expectedMediaType,
  createdBy = null,
}) {
  try {
    return await validateMediaAsset({
      supabase,
      companyId,
      assetId,
      expectedMediaType,
    });
  } catch (err) {
    if (err?.code !== 'media_asset_not_found') throw err;
  }

  const libraryKey = await libraryUploadKey(supabase, companyId, assetId);
  if (!libraryKey) throw fail('media_asset_not_found');

  const imported = await importLeadMediaToLibrary({
    svc: supabase,
    companyId,
    sourceId: assetId,
    createdBy,
  });
  if (!imported.ok) throw fail(IMPORT_CODES[imported.error] || 'media_asset_not_found');

  return validateMediaAsset({
    supabase,
    companyId,
    assetId: imported.id,
    expectedMediaType,
  });
}
