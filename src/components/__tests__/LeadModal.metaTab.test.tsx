// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LeadModal } from '../LeadModal'

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    company: { id: 'company-1' },
    user: { id: 'user-1' },
    currentRole: 'seller',
  }),
}))

vi.mock('../../hooks/useLeadPermissions', () => ({
  useLeadPermissions: () => ({
    canAssignLead: () => true,
    canReassignOwnLeads: () => false,
    canEditLead: () => true,
    currentUserId: 'user-1',
  }),
}))

vi.mock('../../hooks/useAccessControl', () => ({
  useAccessControl: () => ({ canViewNuvemshopData: false }),
}))

vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: async () => ({ data: [], error: null }),
    auth: { getSession: async () => ({ data: { session: null } }) },
    from: () => ({
      select: () => ({
        eq: () => ({
          order: () => ({
            limit: async () => ({ data: [], error: null }),
            maybeSingle: async () => ({ data: null, error: null }),
          }),
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    }),
  },
}))

vi.mock('../../services/api', () => ({
  api: {
    getCustomFields: async () => [],
    updateLead: vi.fn(async () => ({})),
    createLead: vi.fn(async () => ({ id: 99 })),
  },
}))

vi.mock('../../services/tagsApi', () => ({
  tagsApi: { getLeadTags: async () => [], updateLeadTags: async () => {} },
}))

vi.mock('../../services/funnelApi', () => ({
  funnelApi: { getFunnels: async () => [] },
}))

vi.mock('../../services/leadWebhookDispatch', () => ({
  scheduleLeadWebhookDispatch: vi.fn(),
}))

vi.mock('../WhatsAppChat/UserSelector', () => ({
  UserSelector: () => null,
}))

vi.mock('../LeadTagsField', () => ({
  LeadTagsField: () => null,
}))

vi.mock('../LeadEntriesSection', () => ({
  LeadEntriesSection: () => null,
}))

vi.mock('../Nuvemshop/NuvemshopLeadTab', () => ({
  NuvemshopLeadTab: () => null,
}))

vi.mock('../LeadMetaConsentSection', () => ({
  LeadMetaConsentSection: ({
    companyId,
    leadId,
    phone,
  }: {
    companyId: string
    leadId: number
    phone: string | null
  }) => <div>{`consent:${companyId}:${leadId}:${phone ?? ''}`}</div>,
}))

import { api } from '../../services/api'

function lead(id: number, name: string) {
  return {
    id,
    name,
    email: '',
    phone: '11999999999',
    origin: 'manual',
    status: 'novo',
    interest: '',
    responsible_user_id: '',
    visitor_id: '',
    record_type: 'Lead',
  } as any
}

function renderModal(current = lead(10, 'Ana')) {
  const props = {
    isOpen: true,
    onClose: vi.fn(),
    onSave: vi.fn(),
    lead: current,
  }
  const view = render(<LeadModal {...props} />)
  return { ...view, props }
}

describe('guia API Oficial Meta no cadastro do lead', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('abre em Dados do Lead e só mostra o bloco na guia nova', async () => {
    renderModal()

    expect(screen.queryByText('consent:company-1:10:11999999999')).toBeNull()
    expect(screen.getByRole('button', { name: 'API Oficial Meta' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'API Oficial Meta' }))
    expect(await screen.findByText('consent:company-1:10:11999999999')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Dados do Lead/ }))
    expect(screen.queryByText('consent:company-1:10:11999999999')).toBeNull()
  })

  it('não oferece a guia na criação', () => {
    render(
      <LeadModal
        isOpen
        onClose={vi.fn()}
        onSave={vi.fn()}
        lead={null}
      />
    )
    expect(screen.queryByRole('button', { name: 'API Oficial Meta' })).toBeNull()
  })

  it('preserva o nome não salvo ao trocar de guia e salva o lead', async () => {
    renderModal()
    const name = await screen.findByDisplayValue('Ana')
    fireEvent.change(name, { target: { value: 'Ana editada' } })
    fireEvent.click(screen.getByRole('button', { name: /Empresa/ }))
    fireEvent.click(screen.getByRole('button', { name: /Dados do Lead/ }))
    expect((screen.getByPlaceholderText('Nome completo do lead') as HTMLInputElement).value).toBe('Ana editada')

    fireEvent.click(screen.getByRole('button', { name: 'Salvar Lead' }))
    await waitFor(() => expect(api.updateLead).toHaveBeenCalled())
    expect(api.updateLead).toHaveBeenCalledWith(
      10,
      expect.objectContaining({ name: 'Ana editada', company_id: 'company-1' }),
      { deferWebhook: true },
    )
  })

  it('volta para Dados do Lead ao trocar o lead', async () => {
    const view = renderModal(lead(10, 'Ana'))
    fireEvent.click(screen.getByRole('button', { name: 'API Oficial Meta' }))
    expect(await screen.findByText('consent:company-1:10:11999999999')).toBeTruthy()

    view.rerender(
      <LeadModal
        isOpen
        onClose={vi.fn()}
        onSave={vi.fn()}
        lead={lead(20, 'Bia')}
      />
    )

    expect(screen.queryByText(/consent:/)).toBeNull()
    expect(await screen.findByDisplayValue('Bia')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'API Oficial Meta' }))
    expect(await screen.findByText('consent:company-1:20:11999999999')).toBeTruthy()
    expect(screen.queryByText('consent:company-1:10:11999999999')).toBeNull()
  })

  it('permite rolagem horizontal da barra sem quebrar a ordem', () => {
    renderModal()
    const meta = screen.getByRole('button', { name: 'API Oficial Meta' })
    const nav = meta.parentElement as HTMLElement
    expect(nav.className).toContain('overflow-x-auto')
    const labels = Array.from(nav.querySelectorAll('button')).map((button) => button.textContent?.trim())
    expect(labels).toEqual(['Dados do Lead', 'Empresa', 'Histórico de Entradas', 'API Oficial Meta'])
  })
})
