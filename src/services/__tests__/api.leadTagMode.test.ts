import { beforeEach, describe, expect, it, vi } from 'vitest'
import { supabase } from '../../lib/supabase'
import { api } from '../api'

vi.mock('../../lib/supabase', () => ({
  supabase: { rpc: vi.fn() },
}))

const COMPANY = '11111111-1111-4111-8111-111111111111'
const TAG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const TAG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const USER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

beforeEach(() => {
  vi.mocked(supabase.rpc).mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('contadores e reentradas com operador de tags', () => {
  it('mantém as funções atuais quando não há tags', async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({
      data: { total_leads: 4, total_entries: 5, new_leads: 2, reentry_leads: 1 },
      error: null,
    } as never)

    await api.getLeadStats(COMPANY, undefined, [], { status: 'novo', tagMode: 'or' })
    await api.getLeadReentriesList(COMPANY, undefined, undefined, { tagMode: 'or' })

    expect(supabase.rpc).toHaveBeenNthCalledWith(1, 'get_lead_dashboard_stats', expect.not.objectContaining({
      p_tag_mode: expect.anything(),
    }))
    expect(supabase.rpc).toHaveBeenNthCalledWith(2, 'get_lead_reentries_list', expect.not.objectContaining({
      p_tag_mode: expect.anything(),
    }))
  })

  it('envia o mesmo operador para contadores e reentradas', async () => {
    vi.mocked(supabase.rpc)
      .mockResolvedValueOnce({
        data: { total_leads: 2, total_entries: 3, new_leads: 1, reentry_leads: 1 },
        error: null,
      } as never)
      .mockResolvedValueOnce({ data: [], error: null } as never)

    const stats = await api.getLeadStats(
      COMPANY,
      { start: '2026-01-01', end: '2026-01-31' },
      [TAG_A, TAG_B],
      { status: 'novo', origin: 'manual', responsibleUserId: USER, tagMode: 'or' },
    )
    await api.getLeadReentriesList(
      COMPANY,
      { start: '2026-01-01', end: '2026-01-31' },
      [TAG_A, TAG_B],
      { status: 'novo', origin: 'manual', responsibleUserId: USER, tagMode: 'or' },
    )

    expect(stats.totalLeads).toBe(2)
    const shared = {
      p_company_id: COMPANY,
      p_tag_ids: [TAG_A, TAG_B],
      p_tag_mode: 'or',
      p_status: 'novo',
      p_origin: 'manual',
      p_responsible_user_id: USER,
    }
    expect(supabase.rpc).toHaveBeenNthCalledWith(1, 'get_lead_dashboard_stats_v2', expect.objectContaining(shared))
    expect(supabase.rpc).toHaveBeenNthCalledWith(2, 'get_lead_reentries_list_v2', expect.objectContaining(shared))
  })

  it('assume E quando o operador não é informado', async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({
      data: { total_leads: 1, total_entries: 1, new_leads: 1, reentry_leads: 0 },
      error: null,
    } as never)

    await api.getLeadStats(COMPANY, undefined, [TAG_A])

    expect(supabase.rpc).toHaveBeenCalledWith('get_lead_dashboard_stats_v2', expect.objectContaining({
      p_tag_ids: [TAG_A],
      p_tag_mode: 'and',
    }))
  })
})
