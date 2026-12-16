// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Leads } from '../../pages/Leads'
import {
  getAppliedLeadListCriteria,
  rememberAppliedLeadListCriteria,
} from '../../lib/leads/appliedLeadFilters'

const TAG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const TAG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const labels: Record<string, string> = {
  'periods.all': 'Todo período',
  'periods.custom': 'Período personalizado',
  'custom.startDate': 'Data de início',
  'custom.endDate': 'Data de término',
  'custom.apply': 'Aplicar período',
}

const apiMocks = vi.hoisted(() => ({
  getLeads: vi.fn(),
  getLeadStats: vi.fn(),
  getLeadReentriesList: vi.fn(),
  getCustomFields: vi.fn(),
}))

const screenState = vi.hoisted(() => ({
  companyId: 'company-1',
  restricted: false,
  bulk: false,
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => labels[key] ?? key }),
}))

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    company: { id: screenState.companyId, name: 'Empresa' },
    user: { id: 'user-1' },
    isImpersonating: false,
    isLoadingCompany: false,
    refreshCompany: vi.fn(),
    companyTimezone: 'America/Sao_Paulo',
  }),
}))

vi.mock('../../hooks/useAccessControl', () => ({
  useAccessControl: () => ({
    canImportLeads: false,
    canBulkAssignLeads: screenState.bulk,
    canBulkTagLeads: false,
    canSeeBulkBar: screenState.bulk,
  }),
}))

vi.mock('../../hooks/useLeadPermissions', () => ({
  useLeadPermissions: () => ({
    canViewLead: () => true,
    canEditLead: () => false,
    canDeleteLead: () => false,
    canAssignLead: () => false,
    canReassignOwnLeads: () => false,
    isRestrictedToOwnLeads: () => screenState.restricted,
    currentUserId: 'user-1',
  }),
}))

vi.mock('../../hooks/usePlanLeadStats', () => ({
  usePlanLeadStats: () => ({ leadStats: null, loading: false }),
}))

vi.mock('../../hooks/useCompanyIntegration', () => ({
  useCompanyIntegration: () => ({ hasNuvemshopEver: false }),
}))

vi.mock('../../hooks/useAvailableTags', () => ({
  useAvailableTags: () => ({
    tags: [
      { id: TAG_A, name: 'Cliente', color: '#2563eb' },
      { id: TAG_B, name: 'Interessado', color: '#16a34a' },
    ],
    loading: false,
  }),
}))

vi.mock('../../hooks/useLeadTablePreferences', () => ({
  useLeadTablePreferences: () => ({
    allColumns: [],
    visibleColumns: [],
    toggleColumn: vi.fn(),
    resetToDefault: vi.fn(),
    isAtLimit: false,
  }),
  MAX_VISIBLE_COLUMNS: 6,
}))

vi.mock('../../services/api', () => ({ api: apiMocks }))

vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
    from: vi.fn(() => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        is: () => chain,
        order: () => chain,
        then: (resolve: (value: { data: never[]; error: null }) => void) => resolve({ data: [], error: null }),
      }
      return chain
    }),
    auth: { getSession: vi.fn().mockResolvedValue({ data: { session: null } }) },
  },
}))

vi.mock('../../components/DuplicateNotifications', () => ({ DuplicateNotifications: () => null }))
vi.mock('../../components/PlanLeadLimitBanner', () => ({ PlanLeadLimitBanner: () => null }))
vi.mock('../../components/LeadModal', () => ({ LeadModal: () => null }))
vi.mock('../../components/LeadViewModal', () => ({ LeadViewModal: () => null }))
vi.mock('../../components/CustomFieldsModal', () => ({ CustomFieldsModal: () => null }))
vi.mock('../../components/TagsManagementModal', () => ({ TagsManagementModal: () => null }))
vi.mock('../../components/ImportLeadsModal', () => ({ ImportLeadsModal: () => null }))
vi.mock('../../components/BulkAssignModal', () => ({ BulkAssignModal: () => null }))
vi.mock('../../components/BulkTagModal', () => ({ BulkTagModal: () => null }))
vi.mock('../../components/BulkMergeModal', () => ({ BulkMergeModal: () => null }))
vi.mock('../../components/LeadTableColumnCustomizer', () => ({ LeadTableColumnCustomizer: () => null }))
vi.mock('../../components/SalesFunnel/ChatModalSimple', () => ({ default: () => null }))

function renderLeads() {
  return render(
    <MemoryRouter>
      <Leads />
    </MemoryRouter>,
  )
}

async function ready() {
  await screen.findByText('Filtros de Pesquisa')
  await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalled())
  return apiMocks.getLeads.mock.calls.length
}

function openTags() {
  fireEvent.click(screen.getByRole('button', { name: 'Filtrar por tag' }))
}

describe('filtro de tags da listagem de Leads', () => {
  beforeEach(() => {
    cleanup()
    window.scrollTo = vi.fn()
    screenState.companyId = 'company-1'
    screenState.restricted = false
    screenState.bulk = false
    rememberAppliedLeadListCriteria(null)
    apiMocks.getLeads.mockReset()
    apiMocks.getLeadStats.mockReset()
    apiMocks.getLeadReentriesList.mockReset()
    apiMocks.getCustomFields.mockReset()
    apiMocks.getLeadReentriesList.mockResolvedValue([])
    apiMocks.getLeads.mockResolvedValue({
      data: [{ id: 7, name: 'Ana', created_at: '2026-01-01T00:00:00.000Z' }],
      total: 250,
    })
    apiMocks.getLeadStats.mockResolvedValue({
      totalLeads: 4,
      totalEntries: 5,
      newLeads: 2,
      reentryLeads: 1,
    })
    apiMocks.getCustomFields.mockResolvedValue([])
  })

  it('edita tags e operador sem consultar e aplica os dois no Filtrar', async () => {
    renderLeads()
    const before = await ready()
    openTags()
    fireEvent.click(screen.getByRole('button', { name: 'Cliente' }))
    expect(screen.getByRole('button', { name: 'Interessado' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Interessado' }))
    fireEvent.click(screen.getByRole('button', { name: 'Qualquer uma das tags (OU)' }))
    expect(screen.getByText('Clique em Filtrar para aplicar as tags')).toBeTruthy()
    expect(screen.getByText('Tags · OU')).toBeTruthy()
    expect(apiMocks.getLeads).toHaveBeenCalledTimes(before)
    expect(apiMocks.getLeadStats).toHaveBeenCalledTimes(before)

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'novo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }))

    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 1))
    expect(apiMocks.getLeadStats).toHaveBeenCalledTimes(before + 1)
    const filters = apiMocks.getLeads.mock.calls[before][1]
    expect(filters.tag_ids).toEqual([TAG_A, TAG_B])
    expect(filters.tag_mode).toBe('or')
    expect(filters.status).toBe('novo')
    expect(apiMocks.getLeadStats.mock.calls[before][2]).toEqual([TAG_A, TAG_B])
    expect(apiMocks.getLeadStats.mock.calls[before][3].tagMode).toBe('or')
    expect(apiMocks.getLeadStats.mock.calls[before][3].status).toBe('novo')
    expect(screen.queryByText('Clique em Filtrar para aplicar as tags')).toBeNull()
  })

  it('preserva as tags ao alternar o operador e na remoção individual', async () => {
    renderLeads()
    const before = await ready()
    openTags()
    fireEvent.click(screen.getByRole('button', { name: 'Cliente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Interessado' }))
    fireEvent.click(screen.getByRole('button', { name: 'Qualquer uma das tags (OU)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Todas as tags (E)' }))
    expect(screen.getByRole('button', { name: 'Remover tag Cliente' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remover tag Interessado' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remover tag Cliente' }))
    expect(screen.queryByRole('button', { name: 'Remover tag Cliente' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Remover tag Interessado' })).toBeTruthy()
    expect(apiMocks.getLeads).toHaveBeenCalledTimes(before)
  })

  it('não aplica o rascunho na paginação nem na troca de período', async () => {
    renderLeads()
    const before = await ready()
    openTags()
    fireEvent.click(screen.getByRole('button', { name: 'Cliente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Interessado' }))
    fireEvent.click(screen.getByRole('button', { name: '2' }))

    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 1))
    expect(apiMocks.getLeads.mock.calls[before][1].tag_ids).toBeUndefined()
    expect(apiMocks.getLeads.mock.calls[before][1].offset).toBe(100)

    fireEvent.click(screen.getByRole('button', { name: 'Todo período' }))
    fireEvent.change(screen.getByLabelText('Data de início'), { target: { value: '2026-02-01' } })
    fireEvent.change(screen.getByLabelText('Data de término'), { target: { value: '2026-02-10' } })
    const duringDraft = apiMocks.getLeads.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }))
    await waitFor(() => expect(apiMocks.getLeads.mock.calls.length).toBe(duringDraft + 1))
    const periodCall = apiMocks.getLeads.mock.calls[duringDraft][1]
    expect(periodCall.tag_ids).toBeUndefined()
    expect(periodCall.dateRange.start).toContain('2026-02-01')
  })

  it('limpa tags e restaura o operador E', async () => {
    renderLeads()
    const before = await ready()
    openTags()
    fireEvent.click(screen.getByRole('button', { name: 'Cliente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Interessado' }))
    fireEvent.click(screen.getByRole('button', { name: 'Qualquer uma das tags (OU)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }))
    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 1))

    fireEvent.click(screen.getByRole('button', { name: 'Limpar Filtros' }))
    await waitFor(() => expect(apiMocks.getLeads.mock.calls.length).toBeGreaterThan(before + 1))
    const cleared = apiMocks.getLeads.mock.calls.at(-1)?.[1]
    expect(cleared.tag_ids).toBeUndefined()
    expect(cleared.tag_mode).toBeUndefined()
    expect(screen.queryByRole('button', { name: 'Remover tag Cliente' })).toBeNull()
    expect(screen.queryByText('Tags · OU')).toBeNull()
  })

  it('não limpa a seleção em massa enquanto as tags estão em edição', async () => {
    screenState.bulk = true
    renderLeads()
    await ready()
    await screen.findByText('Ana')
    const boxes = () => screen.getAllByRole('checkbox') as HTMLInputElement[]
    fireEvent.click(boxes()[1])
    expect(boxes().some((box) => box.checked)).toBe(true)
    openTags()
    fireEvent.click(screen.getByRole('button', { name: 'Cliente' }))
    expect(boxes().some((box) => box.checked)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }))
    await waitFor(() => expect(boxes().every((box) => !box.checked)).toBe(true))
  })

  it('oculta o responsável para o vendedor restrito e não amplia a consulta', async () => {
    screenState.restricted = true
    renderLeads()
    const before = await ready()
    expect(screen.queryByText('Todos os Responsáveis')).toBeNull()
    expect(screen.getByText('Visualizando apenas leads atribuídos a você')).toBeTruthy()
    openTags()
    fireEvent.click(screen.getByRole('button', { name: 'Cliente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }))
    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 1))
    const filters = apiMocks.getLeads.mock.calls[before][1]
    expect(filters.tag_ids).toEqual([TAG_A])
    expect(filters.tag_mode).toBe('and')
    expect(filters.responsible_user_id).toBeUndefined()
    expect(apiMocks.getLeads.mock.calls[before][0]).toBe('company-1')
  })

  it('descarta tags da empresa anterior ao trocar de empresa', async () => {
    const view = renderLeads()
    const before = await ready()
    openTags()
    fireEvent.click(screen.getByRole('button', { name: 'Cliente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }))
    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 1))

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'novo' } })
    fireEvent.change(screen.getByPlaceholderText('Buscar por nome, email ou telefone...'), {
      target: { value: 'ana' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }))
    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 2))
    expect(apiMocks.getLeads.mock.calls[before + 1][1].status).toBe('novo')
    expect(apiMocks.getLeads.mock.calls[before + 1][1].search).toBe('ana')
    expect(apiMocks.getLeads.mock.calls[before + 1][1].tag_ids).toEqual([TAG_A])

    screenState.companyId = 'company-2'
    view.rerender(
      <MemoryRouter>
        <Leads />
      </MemoryRouter>,
    )
    await waitFor(() => {
      const calls = apiMocks.getLeads.mock.calls.filter((call) => call[0] === 'company-2')
      expect(calls.length).toBeGreaterThan(0)
    })
    const calls = apiMocks.getLeads.mock.calls.filter((call) => call[0] === 'company-2')
    expect(calls.every((call) => call[1].tag_ids === undefined)).toBe(true)
    expect(calls.every((call) => call[1].status === undefined)).toBe(true)
    expect(calls.every((call) => call[1].search === '')).toBe(true)
    expect(calls.every((call) => call[1].origin === undefined)).toBe(true)
    expect(calls.every((call) => call[1].responsible_user_id === undefined)).toBe(true)
  })

  it('não pagina com status ainda não confirmado', async () => {
    renderLeads()
    const before = await ready()
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'novo' } })
    expect(apiMocks.getLeads).toHaveBeenCalledTimes(before)

    await screen.findByRole('button', { name: '2' })
    fireEvent.click(screen.getByRole('button', { name: '2' }))
    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 1))
    const page = apiMocks.getLeads.mock.calls[before][1]
    expect(page.status).toBeUndefined()
    expect(page.offset).toBe(100)
    expect(apiMocks.getLeadStats.mock.calls[before][3].status).toBeUndefined()
    expect(getAppliedLeadListCriteria()?.status).toBeUndefined()
  })

  it('não troca o período com o responsável ainda não confirmado', async () => {
    renderLeads()
    const before = await ready()
    fireEvent.change(screen.getAllByRole('combobox')[2], { target: { value: 'unassigned' } })
    expect(apiMocks.getLeads).toHaveBeenCalledTimes(before)

    fireEvent.click(screen.getByRole('button', { name: 'Todo período' }))
    fireEvent.change(screen.getByLabelText('Data de início'), { target: { value: '2026-03-01' } })
    fireEvent.change(screen.getByLabelText('Data de término'), { target: { value: '2026-03-05' } })
    const duringDraft = apiMocks.getLeads.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }))
    await waitFor(() => expect(apiMocks.getLeads.mock.calls.length).toBe(duringDraft + 1))
    const periodCall = apiMocks.getLeads.mock.calls[duringDraft][1]
    expect(periodCall.responsible_user_id).toBeUndefined()
    expect(periodCall.dateRange.start).toContain('2026-03-01')
    expect(apiMocks.getLeadStats.mock.calls[duringDraft][3].responsibleUserId).toBeUndefined()
  })

  it('não consulta ao alterar a origem e a lista de reentradas ignora o rascunho', async () => {
    renderLeads()
    const before = await ready()
    await screen.findByRole('button', { name: 'Ver lista →' })
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'manual' } })
    expect(apiMocks.getLeads).toHaveBeenCalledTimes(before)
    expect(apiMocks.getLeadStats).toHaveBeenCalledTimes(before)

    fireEvent.click(screen.getByRole('button', { name: 'Ver lista →' }))
    await waitFor(() => expect(apiMocks.getLeadReentriesList).toHaveBeenCalled())
    expect(apiMocks.getLeadReentriesList.mock.calls[0][3].origin).toBeUndefined()
    expect(apiMocks.getLeads).toHaveBeenCalledTimes(before)
  })

  it('mantém vários filtros temporários fora da paginação e aplica todos no Filtrar', async () => {
    renderLeads()
    const before = await ready()
    fireEvent.change(screen.getByPlaceholderText('Buscar por nome, email ou telefone...'), {
      target: { value: 'ana' },
    })
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'novo' } })
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'manual' } })
    fireEvent.change(screen.getAllByRole('combobox')[2], { target: { value: 'unassigned' } })
    openTags()
    fireEvent.click(screen.getByRole('button', { name: 'Cliente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Interessado' }))
    fireEvent.click(screen.getByRole('button', { name: 'Qualquer uma das tags (OU)' }))
    expect(apiMocks.getLeads).toHaveBeenCalledTimes(before)

    fireEvent.click(screen.getByRole('button', { name: '2' }))
    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 1))
    const paged = apiMocks.getLeads.mock.calls[before][1]
    expect(paged.search).toBe('')
    expect(paged.status).toBeUndefined()
    expect(paged.origin).toBeUndefined()
    expect(paged.responsible_user_id).toBeUndefined()
    expect(paged.tag_ids).toBeUndefined()
    expect(paged.offset).toBe(100)

    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }))
    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 2))
    const applied = apiMocks.getLeads.mock.calls[before + 1][1]
    expect(applied.search).toBe('ana')
    expect(applied.status).toBe('novo')
    expect(applied.origin).toBe('manual')
    expect(applied.responsible_user_id).toBe('unassigned')
    expect(applied.tag_ids).toEqual([TAG_A, TAG_B])
    expect(applied.tag_mode).toBe('or')
    expect(applied.offset).toBeUndefined()
    expect(applied).not.toHaveProperty('page')
    expect(getAppliedLeadListCriteria()).toEqual({
      search: 'ana',
      status: 'novo',
      origin: 'manual',
      responsibleUserId: 'unassigned',
      dateRange: undefined,
      tagIds: [TAG_A, TAG_B],
      tagMode: 'or',
    })
  })

  it('Enter confirma a busca junto com os demais campos em edição', async () => {
    renderLeads()
    const before = await ready()
    const search = screen.getByPlaceholderText('Buscar por nome, email ou telefone...')
    fireEvent.change(search, { target: { value: 'ana' } })
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'perdido' } })
    expect(apiMocks.getLeads).toHaveBeenCalledTimes(before)

    fireEvent.keyPress(search, { key: 'Enter', code: 'Enter', charCode: 13 })
    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 1))
    const applied = apiMocks.getLeads.mock.calls[before][1]
    expect(applied.search).toBe('ana')
    expect(applied.status).toBe('perdido')
  })

  it('limpa os filtros confirmados e o período', async () => {
    renderLeads()
    const before = await ready()
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'novo' } })
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'whatsapp' } })
    fireEvent.change(screen.getAllByRole('combobox')[2], { target: { value: 'unassigned' } })
    fireEvent.change(screen.getByPlaceholderText('Buscar por nome, email ou telefone...'), {
      target: { value: 'ana' },
    })
    openTags()
    fireEvent.click(screen.getByRole('button', { name: 'Cliente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }))
    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 1))

    fireEvent.click(screen.getByRole('button', { name: 'Todo período' }))
    fireEvent.change(screen.getByLabelText('Data de início'), { target: { value: '2026-04-01' } })
    fireEvent.change(screen.getByLabelText('Data de término'), { target: { value: '2026-04-02' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }))
    await waitFor(() => expect(apiMocks.getLeads.mock.calls.at(-1)?.[1].dateRange?.start).toContain('2026-04-01'))

    fireEvent.click(screen.getByRole('button', { name: 'Limpar Filtros' }))
    await waitFor(() => {
      const last = apiMocks.getLeads.mock.calls.at(-1)?.[1]
      expect(last.search).toBe('')
      expect(last.status).toBeUndefined()
      expect(last.origin).toBeUndefined()
      expect(last.responsible_user_id).toBeUndefined()
      expect(last.tag_ids).toBeUndefined()
      expect(last.dateRange).toBeUndefined()
    })
    expect(screen.queryByRole('button', { name: 'Remover tag Cliente' })).toBeNull()
    expect((screen.getAllByRole('combobox')[0] as HTMLSelectElement).value).toBe('')
    expect((screen.getByPlaceholderText('Buscar por nome, email ou telefone...') as HTMLInputElement).value).toBe('')
  })

  it('preserva o período personalizado quando os outros filtros ainda são rascunho', async () => {
    renderLeads()
    const before = await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Todo período' }))
    fireEvent.change(screen.getByLabelText('Data de início'), { target: { value: '2026-05-01' } })
    fireEvent.change(screen.getByLabelText('Data de término'), { target: { value: '2026-05-09' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }))
    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 1))

    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'convertido' } })
    openTags()
    fireEvent.click(screen.getByRole('button', { name: 'Cliente' }))
    fireEvent.click(screen.getByRole('button', { name: '2' }))
    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 2))
    const page = apiMocks.getLeads.mock.calls[before + 1][1]
    expect(page.status).toBeUndefined()
    expect(page.tag_ids).toBeUndefined()
    expect(page.dateRange.start).toContain('2026-05-01')
    expect(page.offset).toBe(100)
    expect(getAppliedLeadListCriteria()?.dateRange?.start).toContain('2026-05-01')
    expect(getAppliedLeadListCriteria()?.status).toBeUndefined()
    expect(getAppliedLeadListCriteria()?.tagIds).toEqual([])
  })

  it('preserva o período personalizado ao trocar de empresa e descarta o status confirmado', async () => {
    const view = renderLeads()
    const before = await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Todo período' }))
    fireEvent.change(screen.getByLabelText('Data de início'), { target: { value: '2026-06-01' } })
    fireEvent.change(screen.getByLabelText('Data de término'), { target: { value: '2026-06-03' } })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }))
    await waitFor(() => expect(apiMocks.getLeads).toHaveBeenCalledTimes(before + 1))
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'novo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }))
    await waitFor(() => expect(apiMocks.getLeads.mock.calls.at(-1)?.[1].status).toBe('novo'))

    screenState.companyId = 'company-2'
    view.rerender(
      <MemoryRouter>
        <Leads />
      </MemoryRouter>,
    )
    await waitFor(() => {
      const calls = apiMocks.getLeads.mock.calls.filter((call) => call[0] === 'company-2')
      expect(calls.length).toBeGreaterThan(0)
      expect(calls.every((call) => call[1].status === undefined)).toBe(true)
      expect(calls.every((call) => String(call[1].dateRange?.start).includes('2026-06-01'))).toBe(true)
      expect(getAppliedLeadListCriteria()?.dateRange?.start).toContain('2026-06-01')
    })
    const criteria = getAppliedLeadListCriteria()
    expect(criteria?.status).toBeUndefined()
    expect(criteria?.tagIds).toEqual([])
    expect(criteria).not.toHaveProperty('page')
    expect(criteria).not.toHaveProperty('limit')
    expect(criteria).not.toHaveProperty('offset')
  })
})
