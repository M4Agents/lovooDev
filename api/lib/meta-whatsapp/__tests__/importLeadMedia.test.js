import { describe, it, expect, vi, beforeEach } from 'vitest'

const downloadAwsBytes = vi.fn()
const fileTypeFromBlob = vi.fn()

vi.mock('file-type', () => ({
  fileTypeFromBlob: (...args) => fileTypeFromBlob(...args),
}))
vi.mock('../awsDownload.js', () => ({
  downloadAwsBytes: (...args) => downloadAwsBytes(...args),
}))

import { importLeadMediaToLibrary } from '../importLeadMedia.js'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const LMU = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const WINNER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

function source(companyId = COMPANY) {
  return {
    id: LMU,
    s3_key: `clientes/${companyId}/arquivo.png`,
    file_size: 4,
    file_type: 'image',
    original_filename: 'arquivo.png',
  }
}

function client({ existing = null, sourceRow = source(), insertError = null, winner = null } = {}) {
  const uploads = []
  let libraryReads = 0
  const svc = {
    uploads,
    from(table) {
      const builder = {
        select: () => builder,
        eq: () => builder,
        insert: () => builder,
        maybeSingle: async () => {
          if (table === 'lead_media_unified') return { data: sourceRow, error: null }
          libraryReads += 1
          if (libraryReads === 1) return { data: existing, error: null }
          return { data: winner, error: null }
        },
        single: async () => ({ data: insertError ? null : { id: WINNER }, error: insertError }),
      }
      return builder
    },
    storage: {
      from: () => ({
        upload: async (_key) => { uploads.push(_key); return { error: null } },
        getPublicUrl: () => ({ data: { publicUrl: 'https://cdn.example.com/a.png' } }),
        remove: async () => ({ error: null }),
      }),
    },
  }
  return svc
}

beforeEach(() => {
  downloadAwsBytes.mockReset()
  fileTypeFromBlob.mockReset()
  downloadAwsBytes.mockResolvedValue(Buffer.from([1, 2, 3, 4]))
  fileTypeFromBlob.mockResolvedValue({ mime: 'image/png' })
})

describe('importação de mídia do lead', () => {
  it('não baixa de novo quando a referência já existe', async () => {
    const svc = client({ existing: { id: WINNER } })
    const imported = await importLeadMediaToLibrary({ svc, companyId: COMPANY, sourceId: LMU, createdBy: null })
    expect(imported).toEqual({ ok: true, id: WINNER })
    expect(downloadAwsBytes).not.toHaveBeenCalled()
    expect(svc.uploads).toHaveLength(0)
  })

  it('não importa mídia de outra empresa nem chave fora do tenant', async () => {
    const missing = await importLeadMediaToLibrary({
      svc: client({ sourceRow: null }),
      companyId: COMPANY,
      sourceId: LMU,
      createdBy: null,
    })
    expect(missing).toMatchObject({ ok: false, error: 'source_not_found' })
    const foreign = await importLeadMediaToLibrary({
      svc: client({ sourceRow: source(OTHER) }),
      companyId: COMPANY,
      sourceId: LMU,
      createdBy: null,
    })
    expect(foreign).toMatchObject({ ok: false, error: 'internal_error' })
    expect(downloadAwsBytes).not.toHaveBeenCalled()
  })

  it('concorrência devolve o vencedor e remove o upload duplicado', async () => {
    const svc = client({ insertError: { code: '23505' }, winner: { id: WINNER } })
    const imported = await importLeadMediaToLibrary({ svc, companyId: COMPANY, sourceId: LMU, createdBy: 'user-1' })
    expect(imported).toEqual({ ok: true, id: WINNER })
    expect(downloadAwsBytes).toHaveBeenCalledTimes(1)
    expect(svc.uploads).toHaveLength(1)
  })

  it('rejeita MIME incompatível com o tipo declarado', async () => {
    fileTypeFromBlob.mockResolvedValue({ mime: 'video/mp4' })
    const svc = client()
    const imported = await importLeadMediaToLibrary({
      svc,
      companyId: COMPANY,
      sourceId: LMU,
      createdBy: null,
    })
    expect(imported).toMatchObject({ ok: false, error: 'media_type_mismatch' })
    expect(svc.uploads).toHaveLength(0)
  })
})