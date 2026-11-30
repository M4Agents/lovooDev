import { beforeEach, describe, expect, it, vi } from 'vitest'

const query = {
  select: vi.fn(),
  eq: vi.fn(),
  is: vi.fn(),
}
query.select.mockReturnValue(query)
query.eq.mockReturnValue(query)

vi.mock('../../../lib/supabase', () => ({
  supabase: { from: vi.fn(() => query) },
}))

import { chatApi } from '../chatApi'

describe('chatApi.listInstanceNames', () => {
  beforeEach(() => {
    query.is.mockReset()
    query.eq.mockClear()
    query.select.mockClear()
  })

  it('lê só id e nome da empresa, inclusive instância desconectada', async () => {
    query.is.mockResolvedValue({
      data: [
        { id: 'off', instance_name: 'Antiga', status: 'disconnected', phone_number: '5511', provider_token: 'segredo' },
      ],
      error: null,
    })
    const rows = await chatApi.listInstanceNames('empresa-a')
    expect(query.select).toHaveBeenCalledWith('id, instance_name')
    expect(query.eq).toHaveBeenCalledWith('company_id', 'empresa-a')
    expect(query.is).toHaveBeenCalledWith('deleted_at', null)
    expect(rows).toEqual([{ id: 'off', instance_name: 'Antiga' }])
    expect(JSON.stringify(rows)).not.toContain('segredo')
    expect(JSON.stringify(rows)).not.toContain('5511')
  })

  it('isola a consulta pela empresa solicitada', async () => {
    query.is.mockResolvedValue({ data: [], error: null })
    await chatApi.listInstanceNames('empresa-b')
    expect(query.eq).toHaveBeenCalledWith('company_id', 'empresa-b')
    expect(query.eq).not.toHaveBeenCalledWith('company_id', 'empresa-a')
  })
})
