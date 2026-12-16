// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useSearchParams } from 'react-router-dom'
import { Leads } from '../../pages/Leads'
import SalesFunnel from '../../pages/SalesFunnel'
import Reports from '../../pages/Reports'
import { NewDashboard } from '../../pages/NewDashboard'
import { ModernDashboard } from '../../pages/ModernDashboard'
import { TasklessConfigPanel } from '../Dashboard/tasks/TasklessConfigPanel'

const labels: Record<string, string> = {
  'periods.all': 'Todo período',
  'periods.7days': 'Últimos 7 dias',
  'periods.30days': 'Últimos 30 dias',
  'periods.this_month': 'Este mês',
  'periods.custom': 'Período personalizado',
  'custom.startDate': 'Data de início',
  'custom.endDate': 'Data de término',
  'custom.apply': 'Aplicar período',
  'validation.startBeforeEnd': 'A data de início deve ser anterior à data de término.',
}

const apiMocks = vi.hoisted(() => ({
  getLeads: vi.fn(),
  getLeadStats: vi.fn(),
  getCustomFields: vi.fn(),
  getDashboardStats: vi.fn(),
  getAnalyticsData: vi.fn(),
}))

const reportsMocks = vi.hoisted(() => ({
  getFunnelOverview: vi.fn(),
  getStageTimeMetrics: vi.fn(),
  getSellerPerformance: vi.fn(),
  getCycleTimeMetrics: vi.fn(),
}))

const tasklessMocks = vi.hoisted(() => ({
  fetchTasklessConfig: vi.fn(),
  saveTasklessConfig: vi.fn(),
}))

const dashboardState = vi.hoisted(() => {
  const call = vi.fn(async () => ({ data: null, meta: { user_scoped: false }, users: [] }))
  return { call, dashboardApi: new Proxy({}, { get: () => call }) }
})

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => labels[key] ?? key,
  }),
}))

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    company: { id: 'company-1', name: 'Empresa' },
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
    canBulkAssignLeads: false,
    canBulkTagLeads: false,
    canSeeBulkBar: false,
    canViewContactCycles: false,
    canViewAgentReport: false,
    isSaaSAdmin: false,
    canAccessSaaSAnalytics: true,
    canViewTeamDashboard: false,
    canViewPipelineDashboard: false,
    canViewFunnelExecutive: false,
    canViewFunnelFlow: false,
    canViewLeadOrigins: false,
    canViewDashboardSettings: false,
  }),
}))

vi.mock('../../hooks/useLeadPermissions', () => ({
  useLeadPermissions: () => ({
    canViewLead: () => true,
    canEditLead: () => false,
    canDeleteLead: () => false,
    canAssignLead: () => false,
    canReassignOwnLeads: () => false,
    isRestrictedToOwnLeads: () => false,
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
  useAvailableTags: () => ({ tags: [], loading: false }),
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

vi.mock('../../hooks/useContactCycleConfig', () => ({
  useContactCycleConfig: () => ({ config: null, loading: false }),
}))

vi.mock('../../hooks/useFunnels', () => ({
  useFunnels: () => ({
    funnels: [{ id: 'funnel-1', name: 'Funil', require_won_items: false, require_won_sale_type: false, require_lost_loss_type: false }],
    loading: false,
    error: undefined,
    selectedFunnel: { id: 'funnel-1', name: 'Funil', require_won_items: false, require_won_sale_type: false, require_lost_loss_type: false },
    setSelectedFunnel: vi.fn(),
    createFunnel: vi.fn(),
    deleteFunnel: vi.fn(),
    reorderFunnels: vi.fn(),
    refreshFunnels: vi.fn(),
    isAtFunnelLimit: false,
  }),
}))

vi.mock('../../services/api', () => ({ api: apiMocks }))
vi.mock('../../services/reportsApi', () => ({ reportsApi: reportsMocks }))
vi.mock('../../services/tasklessLeadsApi', () => tasklessMocks)
vi.mock('../../services/dashboardApi', () => ({ dashboardApi: dashboardState.dashboardApi }))

vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
    from: vi.fn(() => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        is: () => chain,
        order: () => chain,
        single: () => Promise.resolve({ data: null, error: null }),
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
vi.mock('../../components/SalesFunnel/FunnelBoard', () => ({
  FunnelBoard: ({ selectedPeriod }: { selectedPeriod: { type: string } | null }) => (
    <div data-testid="funnel-period">{selectedPeriod?.type ?? 'none'}</div>
  ),
}))
vi.mock('../../components/SalesFunnel/FunnelListView', () => ({ FunnelListView: () => null }))
vi.mock('../../components/SalesFunnel/ChatModalSimple', () => ({ default: () => null }))

vi.mock('../../components/Dashboard/filters/FunnelSelector', () => ({ FunnelSelector: () => null }))
vi.mock('../../components/Dashboard/filters/UserSelector', () => ({ UserSelector: () => null }))
vi.mock('../../components/Dashboard/settings/AlertSettingsModal', () => ({ AlertSettingsModal: () => null }))
vi.mock('../../components/Dashboard/sections/ExecutiveSummary', () => ({ ExecutiveSummary: () => null }))
vi.mock('../../components/Dashboard/sections/IntelligenceCentral', () => ({ IntelligenceCentral: () => null }))
vi.mock('../../components/Dashboard/sections/TrendsSection', () => ({ TrendsSection: () => null }))
vi.mock('../../components/Dashboard/sections/SellerRankingSection', () => ({ SellerRankingSection: () => null }))
vi.mock('../../components/Dashboard/sections/SlaAlertsPanel', () => ({ SlaAlertsPanel: () => null }))
vi.mock('../../components/Dashboard/sections/AwaitingLeadReplyPanel', () => ({ AwaitingLeadReplyPanel: () => null }))
vi.mock('../../components/Dashboard/sections/LeadOriginsSection', () => ({ LeadOriginsSection: () => null }))
vi.mock('../../components/Dashboard/sections/TagGroupsSection', () => ({ TagGroupsSection: () => null }))
vi.mock('../../components/Dashboard/sections/ActivationSection', () => ({ ActivationSection: () => null }))
vi.mock('../../components/Dashboard/sections/ForecastSection', () => ({ ForecastSection: () => null }))
vi.mock('../../components/Dashboard/sections/PriorityAlertsSection', () => ({ PriorityAlertsSection: () => null }))
vi.mock('../../components/Dashboard/sections/FunnelExecutiveSection', () => ({ FunnelExecutiveSection: () => null }))
vi.mock('../../components/Dashboard/sections/PipelineCurrentSection', () => ({ PipelineCurrentSection: () => null }))
vi.mock('../../components/Dashboard/sections/FunnelFlowSection', () => ({ FunnelFlowSection: () => null }))
vi.mock('../../components/Dashboard/navigation/DashboardTabs', () => ({ DashboardTabs: () => null }))
vi.mock('../../components/Dashboard/tasks/TaskBoard', () => ({ TaskBoard: () => null }))
vi.mock('../../components/Dashboard/historical/HistoricalGapNotice', () => ({ HistoricalGapNotice: () => null }))
vi.mock('../../components/Dashboard/historical/PeriodComparisonPanel', () => ({ PeriodComparisonPanel: () => null }))

function SearchProbe() {
  const [params] = useSearchParams()
  return <div data-testid="search">{params.toString()}</div>
}

function fillCustomRange() {
  fireEvent.change(screen.getByLabelText('Data de início'), { target: { value: '2026-01-10' } })
  fireEvent.change(screen.getByLabelText('Data de término'), { target: { value: '2026-01-20' } })
}

describe('PeriodFilter nos módulos consumidores', () => {
  beforeEach(() => {
    cleanup()
    localStorage.clear()
    apiMocks.getLeads.mockReset()
    apiMocks.getLeadStats.mockReset()
    apiMocks.getCustomFields.mockReset()
    apiMocks.getDashboardStats.mockReset()
    apiMocks.getAnalyticsData.mockReset()
    apiMocks.getLeads.mockResolvedValue({ data: [], total: 0 })
    apiMocks.getLeadStats.mockResolvedValue({ totalLeads: 3, totalEntries: 3, newLeads: 1, reentryLeads: 0 })
    apiMocks.getCustomFields.mockResolvedValue([])
    apiMocks.getDashboardStats.mockResolvedValue({
      totalPages: 0,
      totalVisitors: 0,
      totalConversions: 0,
      avgEngagementScore: 0,
    })
    apiMocks.getAnalyticsData.mockResolvedValue(null)
    reportsMocks.getFunnelOverview.mockReset()
    reportsMocks.getStageTimeMetrics.mockReset()
    reportsMocks.getSellerPerformance.mockReset()
    reportsMocks.getCycleTimeMetrics.mockReset()
    reportsMocks.getFunnelOverview.mockResolvedValue(null)
    reportsMocks.getStageTimeMetrics.mockResolvedValue([])
    reportsMocks.getSellerPerformance.mockResolvedValue([])
    reportsMocks.getCycleTimeMetrics.mockResolvedValue([])
    tasklessMocks.fetchTasklessConfig.mockReset()
    tasklessMocks.saveTasklessConfig.mockReset()
    tasklessMocks.fetchTasklessConfig.mockResolvedValue({
      funnels: [],
      stage_ids: [],
      period_type: '30days',
      custom_start: null,
      custom_end: null,
      saved: true,
    })
    tasklessMocks.saveTasklessConfig.mockResolvedValue(undefined)
    dashboardState.call.mockClear()
  })

  it('Leads consulta somente depois de Aplicar período', async () => {
    render(
      <MemoryRouter>
        <Leads />
      </MemoryRouter>
    )
    await screen.findByText('Filtros de Pesquisa')
    const before = apiMocks.getLeads.mock.calls.length
    expect(before).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Todo período' }))
    fillCustomRange()
    expect(apiMocks.getLeads.mock.calls.length).toBe(before)
    expect(apiMocks.getLeadStats.mock.calls.length).toBe(before)
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }))
    await waitFor(() => expect(apiMocks.getLeads.mock.calls.length).toBe(before + 1))
    const filters = apiMocks.getLeads.mock.calls[before][1] as { dateRange?: { start: string; end: string } }
    const start = new Date(filters.dateRange?.start ?? '')
    const end = new Date(filters.dateRange?.end ?? '')
    expect(start.getFullYear()).toBe(2026)
    expect(start.getMonth()).toBe(0)
    expect(start.getDate()).toBe(10)
    expect(start.getHours()).toBe(0)
    expect(end.getDate()).toBe(20)
    expect(end.getHours()).toBe(23)
    expect(end.getMinutes()).toBe(59)
  })

  it('Funil mantém o período do quadro até a confirmação', async () => {
    render(
      <MemoryRouter>
        <SalesFunnel />
      </MemoryRouter>
    )
    expect((await screen.findByTestId('funnel-period')).textContent).toBe('none')
    fireEvent.click(screen.getByRole('button', { name: 'actions.filters' }))
    fireEvent.click(screen.getByRole('button', { name: 'Todo período' }))
    fillCustomRange()
    expect(screen.getByTestId('funnel-period').textContent).toBe('none')
    expect(localStorage.getItem('funnel_filters_company-1_user-1_funnel-1')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }))
    expect(screen.getByTestId('funnel-period').textContent).toBe('custom')
    expect(localStorage.getItem('funnel_filters_company-1_user-1_funnel-1')).toBeNull()
  })

  it('Relatórios preservam a URL até a confirmação', async () => {
    render(
      <MemoryRouter initialEntries={['/reports']}>
        <Routes>
          <Route path="*" element={<><Reports /><SearchProbe /></>} />
        </Routes>
      </MemoryRouter>
    )
    await screen.findByRole('button', { name: 'Este mês' })
    await waitFor(() => expect(reportsMocks.getFunnelOverview.mock.calls.length).toBeGreaterThan(0))
    const before = reportsMocks.getFunnelOverview.mock.calls.length
    const searchBefore = screen.getByTestId('search').textContent
    fireEvent.click(screen.getByRole('button', { name: 'Este mês' }))
    fillCustomRange()
    expect(reportsMocks.getFunnelOverview.mock.calls.length).toBe(before)
    expect(screen.getByTestId('search').textContent).toBe(searchBefore)
    expect(screen.getByTestId('search').textContent ?? '').not.toContain('period=custom')
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }))
    await waitFor(() => expect(reportsMocks.getFunnelOverview.mock.calls.length).toBe(before + 1))
    expect(screen.getByTestId('search').textContent).toContain('period=custom')
  })

  it('Painel Comercial grava o localStorage só depois da confirmação', async () => {
    render(<NewDashboard />)
    const storageKey = 'lovoo_dashboard_filters_company-1'
    await screen.findByRole('button', { name: 'Últimos 7 dias' })
    await waitFor(() => expect(localStorage.getItem(storageKey)).toContain('7days'))
    const beforeStorage = localStorage.getItem(storageKey)
    const beforeCalls = dashboardState.call.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Últimos 7 dias' }))
    fillCustomRange()
    expect(localStorage.getItem(storageKey)).toBe(beforeStorage)
    expect(dashboardState.call.mock.calls.length).toBe(beforeCalls)
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }))
    await waitFor(() => expect(localStorage.getItem(storageKey)).toContain('"periodType":"custom"'))
    expect(dashboardState.call.mock.calls.length).toBeGreaterThan(beforeCalls)
  })

  it('Dashboard antigo consulta analytics só depois da confirmação', async () => {
    render(<ModernDashboard />)
    await screen.findByRole('button', { name: 'Últimos 30 dias' })
    await waitFor(() => expect(apiMocks.getAnalyticsData.mock.calls.length).toBeGreaterThan(0))
    const before = apiMocks.getAnalyticsData.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Últimos 30 dias' }))
    fillCustomRange()
    expect(apiMocks.getAnalyticsData.mock.calls.length).toBe(before)
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }))
    await waitFor(() => expect(apiMocks.getAnalyticsData.mock.calls.length).toBe(before + 1))
    const period = apiMocks.getAnalyticsData.mock.calls[before][0] as { type: string }
    expect(period.type).toBe('custom')
  })

  it('leads sem tarefa separam a escolha do período do salvamento', async () => {
    render(<TasklessConfigPanel companyId="company-1" onClose={vi.fn()} onSaved={vi.fn()} />)
    await screen.findByRole('button', { name: 'Últimos 30 dias' })
    fireEvent.click(screen.getByRole('button', { name: 'Últimos 30 dias' }))
    fillCustomRange()
    expect(tasklessMocks.saveTasklessConfig).not.toHaveBeenCalled()
    expect(screen.getAllByRole('button', { name: 'Últimos 30 dias' })).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar período' }))
    expect(tasklessMocks.saveTasklessConfig).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(tasklessMocks.saveTasklessConfig).toHaveBeenCalledTimes(1))
    expect(tasklessMocks.saveTasklessConfig.mock.calls[0][2]).toMatchObject({
      periodType: 'custom',
      customStart: '2026-01-10',
      customEnd: '2026-01-20',
    })
  })
})
