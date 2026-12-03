// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LeadMetaConsentSection } from '../LeadMetaConsentSection'

const inserted: unknown[] = []
const updated: unknown[] = []

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ currentRole: 'seller' }),
}))

vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: async () => ({ data: 'blocked', error: null }),
    from: (table: string) => {
      const filters: Array<[string, unknown]> = []
      const builder = {
        select: () => builder,
        eq: (column: string, value: unknown) => { filters.push([column, value]); return builder },
        order: () => builder,
        insert: (payload: unknown) => { inserted.push(payload); return builder },
        update: (payload: unknown) => { updated.push(payload); return builder },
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

describe('Consentimento — API Oficial Meta', () => {
  afterEach(() => {
    cleanup()
    inserted.length = 0
    updated.length = 0
  })

  it('mostra o bloqueio do telefone sem exigir consentimento prévio para o opt-out', async () => {
    render(<LeadMetaConsentSection companyId="company-1" leadId={10} phone="5511999999999" />)
    expect(await screen.findByText(/Opt-out deste telefone na empresa/)).toBeTruthy()
    expect(screen.getByText(/A Uazapi não usa/)).toBeTruthy()
    expect(screen.queryByText(/Aceite deste lead/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Registrar consentimento' }))
    expect(inserted).toEqual([])
    expect(screen.getByRole('button', { name: 'Registrar opt-out' })).toBeTruthy()
  })
})
