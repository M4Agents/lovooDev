import { beforeEach, describe, expect, it, vi } from 'vitest'

const validateMediaAsset = vi.fn()
const importLeadMediaToLibrary = vi.fn()

vi.mock('../mediaAsset.js', () => ({
  validateMediaAsset: (...args) => validateMediaAsset(...args),
}))

vi.mock('../importLeadMedia.js', () => ({
  importLeadMediaToLibrary: (...args) => importLeadMediaToLibrary(...args),
}))

import { resolveTemplateSampleAsset } from '../templateSampleAsset.js'

const COMPANY = 'aaaa0000-0000-0000-0000-000000000001'
const OTHER = 'bbbb0000-0000-0000-0000-000000000002'
const ASSET = 'eeee0000-0000-0000-0000-000000000005'
const LIBRARY = 'ffff0000-0000-0000-0000-000000000006'
const OPERATION = 'aaaa1111-0000-0000-0000-000000000007'

function supabaseWith(row, error = null) {
  const maybeSingle = vi.fn().mockResolvedValue({ data: row, error })
  const eqCompany = vi.fn().mockReturnValue({ maybeSingle })
  const eqId = vi.fn().mockReturnValue({ eq: eqCompany })
  return {
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({ eq: eqId }),
    }),
  }
}

const ready = {
  blob: new Blob([Uint8Array.from([1])]),
  mimeType: 'image/png',
  size: 1,
  mediaType: 'IMAGE',
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('resolveTemplateSampleAsset', () => {
  it('usa a biblioteca quando o arquivo já está nela', async () => {
    validateMediaAsset.mockResolvedValueOnce(ready)
    const supabase = supabaseWith(null)
    const asset = await resolveTemplateSampleAsset({
      supabase,
      companyId: COMPANY,
      assetId: ASSET,
      expectedMediaType: 'IMAGE',
    })
    expect(asset).toBe(ready)
    expect(importLeadMediaToLibrary).not.toHaveBeenCalled()
    expect(supabase.from).not.toHaveBeenCalled()
  })

  it('importa o upload local e valida o id da biblioteca', async () => {
    validateMediaAsset
      .mockRejectedValueOnce(Object.assign(new Error('ausente'), { code: 'media_asset_not_found' }))
      .mockResolvedValueOnce(ready)
    importLeadMediaToLibrary.mockResolvedValueOnce({ ok: true, id: LIBRARY })
    const supabase = supabaseWith({
      id: ASSET,
      s3_key: `clientes/${COMPANY}/library/2026/12/12/${OPERATION}/foto.png`,
    })
    await resolveTemplateSampleAsset({
      supabase,
      companyId: COMPANY,
      assetId: ASSET,
      expectedMediaType: 'IMAGE',
      createdBy: 'user-1',
    })
    expect(importLeadMediaToLibrary).toHaveBeenCalledWith({
      svc: supabase,
      companyId: COMPANY,
      sourceId: ASSET,
      createdBy: 'user-1',
    })
    expect(validateMediaAsset).toHaveBeenLastCalledWith(expect.objectContaining({ assetId: LIBRARY }))
  })

  it('não importa arquivo de outra empresa nem mídia recebida', async () => {
    validateMediaAsset.mockRejectedValue(Object.assign(new Error('ausente'), { code: 'media_asset_not_found' }))
    const foreign = supabaseWith({
      id: ASSET,
      s3_key: `clientes/${OTHER}/library/2026/12/12/${OPERATION}/foto.png`,
    })
    await expect(resolveTemplateSampleAsset({
      supabase: foreign,
      companyId: COMPANY,
      assetId: ASSET,
      expectedMediaType: 'IMAGE',
    })).rejects.toMatchObject({ code: 'media_asset_not_found' })

    const inbound = supabaseWith({
      id: ASSET,
      s3_key: `clientes/${COMPANY}/meta-inbound/${OPERATION}/foto.png`,
    })
    await expect(resolveTemplateSampleAsset({
      supabase: inbound,
      companyId: COMPANY,
      assetId: ASSET,
      expectedMediaType: 'IMAGE',
    })).rejects.toMatchObject({ code: 'media_asset_not_found' })
    expect(importLeadMediaToLibrary).not.toHaveBeenCalled()
  })

  it('falha de leitura não escolhe outro arquivo', async () => {
    validateMediaAsset.mockRejectedValueOnce(Object.assign(new Error('ausente'), { code: 'media_asset_not_found' }))
    const supabase = supabaseWith(null, { message: 'db' })
    await expect(resolveTemplateSampleAsset({
      supabase,
      companyId: COMPANY,
      assetId: ASSET,
      expectedMediaType: 'IMAGE',
    })).rejects.toMatchObject({ code: 'internal_error' })
    expect(importLeadMediaToLibrary).not.toHaveBeenCalled()
  })
})
