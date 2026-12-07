// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MetaSchedulePanel } from '../MetaSchedulePanel'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('../../../../lib/supabase', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ limit: async () => ({ data: [] }) }) }) }) }) },
}))

const api = vi.hoisted(() => ({
  listScheduledMessages: vi.fn(async () => []),
  createScheduledMessage: vi.fn(async () => 'id-1'),
  updateScheduledMessage: vi.fn(),
  cancelScheduledMessage: vi.fn(),
  listTemplates: vi.fn(async () => ({ templates: [] })),
}))

vi.mock('../../../../services/metaWhatsAppApi', () => ({ metaWhatsAppApi: api }))

describe('MetaSchedulePanel', () => {
  it('abre o agendamento e envia texto sem escolher runtime', async () => {
    render(<MetaSchedulePanel companyId="c1" instanceId="i1" conversationId="v1" />)
    fireEvent.click(screen.getByText('leadPanel.schedule.scheduleMessageOpen'))
    fireEvent.change(screen.getByPlaceholderText('leadPanel.schedule.messagePlaceholder'), { target: { value: 'Olá' } })
    fireEvent.change(screen.getByLabelText('leadPanel.schedule.date'), { target: { value: '2026-12-20' } })
    fireEvent.change(screen.getByLabelText('leadPanel.schedule.time'), { target: { value: '10:00' } })
    fireEvent.click(screen.getByText('leadPanel.schedule.confirmSchedule'))
    await waitFor(() => expect(api.createScheduledMessage).toHaveBeenCalled())
    const payload = api.createScheduledMessage.mock.calls[0][0]
    expect(payload.body).toBe('Olá')
    expect(payload.template_language).toBeNull()
    expect(payload.runtime).toBeUndefined()
    expect(api.listScheduledMessages).toHaveBeenCalled()
  })
})
