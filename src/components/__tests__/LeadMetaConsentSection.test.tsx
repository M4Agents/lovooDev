// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LeadMetaConsentSection } from '../LeadMetaConsentSection'

const inserted: unknown[] = []
let phoneStatus = 'none'

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ currentRole: 'seller' }),
}))

vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: async () => ({ data: phoneStatus, error: null }),
    from: (table: string) => {
      const filters: Array<[string, unknown]> = []
      const builder = {
        select: () => builder,
        eq: (column: string, value: unknown) => { filters.push([column, value]); return builder },
        order: () => builder,
        insert: (payload: unknown) => { inserted.push(payload); return builder },
        update: () => builder,
        then: (ok: (value: unknown) => unknown, fail?: (reason: unknown) => unknown) => {
          const leadFilter = filters.find(([column]) => column === 'lead_id')?.[1]
          const row = {
            id: 'row-1',
            lead_id: 10,
            phone_digits: '5511999999999',
            status: 'granted' as const,
            source: 'operador',
            evidence: 'Aceite deste lead',
            granted_at: '2026-03-01T00:00:00.000Z',
            revoked_at: null,
          }
          return Promise.resolve({
            data: table === 'lead_whatsapp_consents' && leadFilter === 10 ? [row] : [],
            error: null,
          }).then(ok, fail)
        },
      }
      return builder
    },
  },
}))

describe('Contato — API Oficial Meta', () => {
  afterEach(() => {
    cleanup()
    inserted.length = 0
    phoneStatus = 'none'
  })

  it('libera por padrão e não exige consentimento para o contato', async () => {
    render(<LeadMetaConsentSection companyId="company-1" leadId={10} phone="5511999999999" />)
    expect(await screen.findByText('Contato liberado, por padrão.')).toBeTruthy()
    expect(screen.getByText(/não comprova essa autorização/)).toBeTruthy()
    expect(screen.getByText(/A Uazapi não usa/)).toBeTruthy()
    expect(screen.queryByText(/Aceite deste lead/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Registrar descadastramento' }))
    expect(inserted).toEqual([])
    expect(screen.queryByRole('button', { name: 'Desbloquear com nova autorização' })).toBeNull()
  })

  it('mostra o bloqueio e o desbloqueio por nova autorização', async () => {
    phoneStatus = 'blocked'
    render(<LeadMetaConsentSection companyId="company-1" leadId={10} phone="5511999999999" />)
    expect(await screen.findByText(/Contato bloqueado por solicitação de descadastramento/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Desbloquear com nova autorização' }))
    expect(inserted).toEqual([])
    expect(screen.queryByRole('button', { name: 'Registrar descadastramento' })).toBeNull()
  })
})
