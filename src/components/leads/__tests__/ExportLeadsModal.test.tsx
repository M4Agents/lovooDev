// @vitest-environment jsdom
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExportLeadPageRow } from '../../../lib/leads/exportColumns'
import { ExportLeadsModal } from '../ExportLeadsModal'

const apiMocks = vi.hoisted(() => ({
  countVisibleLeads: vi.fn(),
  exportLeadsCount: vi.fn(),
  exportLeadsPage: vi.fn(),
}))

vi.mock('../../../services/api', () => ({ api: apiMocks }))

const criteria = {
  search: 'ana',
  status: 'novo',
  origin: undefined,
  responsibleUserId: undefined,
  dateRange: undefined,
  tagIds: [] as string[],
  tagMode: 'and' as const,
}

function row(): ExportLeadPageRow {
  return {
    id: 1,
    created_at: '2026-12-16T15:04:05.123456+00:00',
    updated_at: null,
    has_more: false,
    name: 'Ana',
    phone: null,
    email: null,
    interest: null,
    status: 'novo',
    origin: 'manual',
    responsible_user_id: null,
    tags: '',
    company_name: 'M4',
    company_cnpj: null,
    company_razao_social: null,
    company_telefone: null,
    company_email: null,
    company_site: null,
    company_cep: null,
    company_endereco: null,
    company_cidade: null,
    company_estado: null,
    utm_source: null,
    utm_medium: null,
    campanha: null,
    conjunto_anuncio: null,
    anuncio: null,
    is_over_plan: false,
    custom_values: {},
  }
}

function renderModal(overrides: Partial<ComponentProps<typeof ExportLeadsModal>> = {}) {
  return render(
    <ExportLeadsModal
      companyId="company-1"
      companyName="M4 Digital"
      criteria={null}
      filteredCount={0}
      listLoading={false}
      listFailed={false}
      filtersActive={false}
      customFields={[]}
      responsibleNames={{}}
      onClose={vi.fn()}
      {...overrides}
    />,
  )
}

describe('modal de exportação', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('mostra só todos os leads quando não há filtro aplicado', async () => {
    apiMocks.countVisibleLeads.mockResolvedValue(15482)
    renderModal()
    expect(await screen.findByText(/Todos os leads disponíveis \(15\.482\)/)).toBeTruthy()
    expect(screen.queryByText(/Somente resultados filtrados/)).toBeNull()
    expect((screen.getByRole('radio', { name: /Excel/ }) as HTMLInputElement).checked).toBe(true)
  })

  it('pré-seleciona o resultado filtrado e não troca para todos quando a filtragem está vazia', async () => {
    apiMocks.countVisibleLeads.mockResolvedValue(10)
    const { rerender } = renderModal({
      criteria,
      filteredCount: 3274,
      filtersActive: true,
    })
    const filtered = await screen.findByRole('radio', { name: /Somente resultados filtrados \(3\.274\)/ })
    expect((filtered as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('radio', { name: /Todos os leads disponíveis/ }) as HTMLInputElement).checked).toBe(false)

    rerender(
      <ExportLeadsModal
        companyId="company-1"
        companyName="M4 Digital"
        criteria={criteria}
        filteredCount={0}
        listLoading={false}
        listFailed={false}
        filtersActive
        customFields={[]}
        responsibleNames={{}}
        onClose={vi.fn()}
      />,
    )
    const empty = screen.getByRole('radio', { name: /Somente resultados filtrados \(0\)/ }) as HTMLInputElement
    expect(empty.disabled).toBe(true)
    expect((screen.getByRole('radio', { name: /Todos os leads disponíveis/ }) as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText('Não há resultados para os filtros aplicados.')).toBeTruthy()
  })

  it('impede a exportação filtrada enquanto a lista falha e não exporta sem coluna', async () => {
    apiMocks.countVisibleLeads.mockResolvedValue(10)
    renderModal({ criteria, filteredCount: 4, filtersActive: true, listFailed: true })
    const filtered = screen.getByRole('radio', { name: /Somente resultados filtrados/ }) as HTMLInputElement
    expect(filtered.disabled).toBe(true)
    expect(screen.getByText(/última filtragem não foi concluída/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Limpar seleção' }))
    expect((screen.getByRole('button', { name: 'Exportar' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('ignora um segundo clique e cancela sem oferecer download', async () => {
    apiMocks.countVisibleLeads.mockResolvedValue(2)
    let releaseCount: (value: { total: number; asOf: string }) => void = () => {}
    apiMocks.exportLeadsCount.mockImplementation(() => new Promise((resolve) => { releaseCount = resolve }))
    apiMocks.exportLeadsPage.mockResolvedValue([row()])
    renderModal()
    const button = await screen.findByRole('button', { name: 'Exportar' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(apiMocks.exportLeadsCount).toHaveBeenCalledTimes(1)
    releaseCount({ total: 1, asOf: '2026-12-16T15:04:05.123456+00:00' })
    expect(await screen.findByRole('button', { name: /Baixar Lovoo_Leads_M4-Digital/ })).toBeTruthy()

    cleanup()
    let releasePage: (value: ExportLeadPageRow[]) => void = () => {}
    apiMocks.exportLeadsCount.mockResolvedValue({ total: 2, asOf: '2026-12-16T15:04:05.123456+00:00' })
    apiMocks.exportLeadsPage.mockImplementation(() => new Promise((resolve) => { releasePage = resolve }))
    renderModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Exportar' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar exportação' }))
    expect(await screen.findByText(/Exportação cancelada/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Baixar/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Nova exportação' }))
    expect(await screen.findByRole('button', { name: 'Exportar' })).toBeTruthy()
    releasePage([row()])
  })
})
