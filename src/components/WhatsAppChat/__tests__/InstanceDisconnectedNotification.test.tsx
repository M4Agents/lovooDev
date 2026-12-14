// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InstanceDisconnectedNotification } from '../InstanceDisconnectedNotification'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) => options?.name ? `${key}:${options.name}` : key,
  }),
}))

describe('alerta de desconexão', () => {
  afterEach(() => cleanup())

  it('mostra o alerta antigo, ignora duplicata e remove na reconexão', () => {
    render(<InstanceDisconnectedNotification />)
    const disconnect = () => window.dispatchEvent(new CustomEvent('whatsapp-instance-disconnected', {
      detail: {
        instanceId: '10000000-0000-4000-8000-000000000001',
        instanceName: 'Atendimento',
        oldStatus: 'connected',
        newStatus: 'disconnected',
      },
    }))
    act(disconnect)
    act(disconnect)
    expect(screen.getAllByText('notifications.disconnectedBody:Atendimento')).toHaveLength(1)

    act(() => {
      window.dispatchEvent(new CustomEvent('whatsapp-instance-reconnected', {
        detail: {
          instanceId: '10000000-0000-4000-8000-000000000001',
          instanceName: 'Atendimento',
        },
      }))
    })
    expect(screen.queryByText('notifications.disconnectedBody:Atendimento')).toBeNull()
  })
})
