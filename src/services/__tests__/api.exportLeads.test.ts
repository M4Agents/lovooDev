import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ExportCancelledError } from '../../lib/leads/exportErrors'
import { brMobilePhoneLookupValues } from '../../lib/phone/canonicalizeBrMobile'
import { supabase } from '../../lib/supabase'
import { api } from '../api'

vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: vi.fn(),
    from: vi.fn(),
  },
}))

const COMPANY = '11111111-1111-4111-8111-111111111111'
const STAMP = '2026-12-16T15:04:05.123456+00:00'

function variantsOf(value: string) {
  return brMobilePhoneLookupValues(value).filter((item) => /^\d{10,}$/.test(item))
}

function rpcResult(result: unknown, signal?: AbortSignal) {
  const builder = {
    abortSignal(next: AbortSignal) {
      signal = next
      return builder
    },
    then(onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) {
      if (signal?.aborted) {
        const abort = new Error('The operation was aborted')
        abort.name = 'AbortError'
        return Promise.reject(abort).then(onFulfilled, onRejected)
      }
      return Promise.resolve(result).then(onFulfilled, onRejected)
    },
  }
  return builder
}

describe('API da exportação de leads', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('não usa a consulta única sem paginação', async () => {
    vi.mocked(supabase.rpc).mockImplementation(() => rpcResult({
      data: [{
        id: 10,
        created_at: STAMP,
        updated_at: null,
        has_more: false,
        name: 'Ana',
        phone: null,
        email: null,
        interest: null,
        status: 'novo',
        origin: 'manual',
        responsible_user_id: null,
        tags: 'Cliente',
        company_name: 'M4',
        company_cnpj: null,
        company_razao_social: 'M4 Digital Ltda',
        company_telefone: '1133334444',
        company_email: null,
        company_site: 'https://m4.example',
        company_cep: '01310100',
        company_endereco: 'Rua A',
        company_cidade: 'São Paulo',
        company_estado: 'SP',
        utm_source: 'google',
        utm_medium: 'cpc',
        campanha: 'campanha-a',
        conjunto_anuncio: 'conteudo-a',
        anuncio: 'termo-a',
        is_over_plan: false,
        custom_values: { 'field-1': 'valor' },
      }],
      error: null,
    }) as never)

    const rows = await api.exportLeadsPage(COMPANY, {
      search: '11999998888',
      status: 'novo',
      origin: 'manual',
      responsibleUserId: 'unassigned',
      dateRange: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-31T23:59:59.000Z' },
      tagIds: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
      tagMode: 'or',
    }, STAMP, { createdAt: STAMP, id: 20 })

    expect(supabase.from).not.toHaveBeenCalled()
    expect(supabase.rpc).toHaveBeenCalledWith('export_leads_page_v2', expect.objectContaining({
      p_company_id: COMPANY,
      p_search: '11999998888',
      p_search_phone_variants: variantsOf('11999998888'),
      p_status: 'novo',
      p_origin: 'manual',
      p_responsible_user_id: 'unassigned',
      p_start: '2026-01-01T00:00:00.000Z',
      p_end: '2026-01-31T23:59:59.000Z',
      p_tag_ids: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
      p_tag_mode: 'or',
      p_as_of: STAMP,
      p_cursor_created_at: STAMP,
      p_cursor_id: 20,
      p_limit: 500,
    }))
    const args = vi.mocked(supabase.rpc).mock.calls[0]?.[1] as Record<string, unknown>
    expect(args).not.toHaveProperty('p_offset')
    expect(args).not.toHaveProperty('page')
    expect(args.p_include_tags).toBe(true)
    expect(args.p_include_custom).toBe(true)
    expect(rows[0]?.created_at).toBe(STAMP)
    expect(rows[0]?.company_razao_social).toBe('M4 Digital Ltda')
    expect(rows[0]?.custom_values['field-1']).toBe('valor')
    expect(api).not.toHaveProperty('exportLeads')
  })

  it('preserva o instante devolvido pela contagem', async () => {
    vi.mocked(supabase.rpc).mockImplementation(() => rpcResult({
      data: [{ total_count: '1001', as_of: STAMP }],
      error: null,
    }) as never)
    const counted = await api.exportLeadsCount(COMPANY, null)
    expect(counted).toEqual({ total: 1001, asOf: STAMP })
    expect(vi.mocked(supabase.rpc).mock.calls[0]?.[0]).toBe('export_leads_count_v2')
    const args = vi.mocked(supabase.rpc).mock.calls[0]?.[1] as Record<string, unknown>
    expect(args.p_tag_ids).toBeNull()
    expect(args.p_search).toBeNull()
  })

  it('cancela a requisição HTTP e descarta o resultado', async () => {
    const controller = new AbortController()
    vi.mocked(supabase.rpc).mockImplementation(() => rpcResult({
      data: [{ total_count: 1, as_of: STAMP }],
      error: null,
    }) as never)
    const pending = api.exportLeadsCount(COMPANY, null, controller.signal)
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(ExportCancelledError)
  })
})
