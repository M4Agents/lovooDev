// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { UnifiedGroup } from '../../../services/chat/unifiedInbox'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel }
  return { supabase: { channel: () => channel, removeChannel: vi.fn(), auth: { getSession: vi.fn() } } }
})
vi.mock('../../../services/chat/chatApi', () => ({
  chatApi: {
    getRecentMessages: vi.fn(async () => [
      { id: 'out', conversation_id: 'uaz', instance_id: 'uaz-inst', timestamp: new Date('2026-11-30T12:00:00Z'), created_at: new Date('2026-11-30T12:00:00Z'), updated_at: new Date('2026-11-30T12:00:00Z'), direction: 'outbound', content: 'texto-uaz', message_type: 'text', status: 'read', is_scheduled: false, media_url: null },
      { id: 'img', conversation_id: 'uaz', instance_id: 'uaz-inst', timestamp: new Date('2026-11-30T12:01:00Z'), created_at: new Date('2026-11-30T12:01:00Z'), updated_at: new Date('2026-11-30T12:01:00Z'), direction: 'inbound', content: '', message_type: 'image', status: 'delivered', is_scheduled: false, media_url: 'https://cdn.example/foto.jpg', uazapi_message_id: 'wamid-img' },
      { id: 'aud', conversation_id: 'uaz', instance_id: 'uaz-off', timestamp: new Date('2026-11-30T12:02:00Z'), created_at: new Date('2026-11-30T12:02:00Z'), updated_at: new Date('2026-11-30T12:02:00Z'), direction: 'outbound', content: '', message_type: 'audio', status: 'delivered', is_scheduled: false, media_url: 'https://cdn.example/audio.ogg' },
      { id: 'old', conversation_id: 'uaz', timestamp: new Date('2026-11-30T12:03:00Z'), created_at: new Date('2026-11-30T12:03:00Z'), updated_at: new Date('2026-11-30T12:03:00Z'), direction: 'inbound', content: 'sem-origem', message_type: 'text', status: 'delivered', is_scheduled: false, media_url: null },
    ]),
    getOlderMessages: vi.fn(async () => []),
  },
}))
vi.mock('../../../services/metaWhatsAppApi', () => ({
  metaWhatsAppApi: {
    getMessages: vi.fn(async () => [
      { id: 'vid', conversation_id: 'meta', instance_id: 'meta-inst', direction: 'inbound', message_type: 'video', body: '', provider_timestamp: '2026-11-30T11:00:00Z', created_at: '2026-11-30T11:00:00Z', media: { type: 'video', url: 'https://cdn.example/video.mp4', filename: null, mime_type: 'video/mp4', file_size: null }, delivery_status: null },
      { id: 'doc', conversation_id: 'meta', instance_id: 'meta-inst', direction: 'outbound', message_type: 'document', body: 'contrato', provider_timestamp: '2026-11-30T11:05:00Z', created_at: '2026-11-30T11:05:00Z', media: { type: 'document', url: 'https://cdn.example/contrato.pdf', filename: 'contrato.pdf', mime_type: 'application/pdf', file_size: 10 }, delivery_status: 'read' },
    ]),
  },
}))

import { metaWhatsAppApi } from '../../../services/metaWhatsAppApi'
import { UnifiedHistory } from '../UnifiedHistory/UnifiedHistory'

const companyId = '3cbe5c11-d834-40d1-b1cf-425e6377f099'
const group: UnifiedGroup = {
  key: `lead:${companyId}:40861`,
  companyId,
  leadId: 40861,
  title: 'Contato',
  phone: '5511999198369',
  preview: '',
  activityAt: '2026-11-30T12:00:00.000Z',
  unreadCount: 0,
  providers: ['meta', 'uazapi'],
  conversations: [
    { provider: 'meta', id: 'meta', companyId, instanceId: 'meta-inst', leadId: 40861, contactPhone: '5511999198369', unreadCount: 0 },
    { provider: 'uazapi', id: 'uaz', companyId, instanceId: 'uaz-inst', leadId: 40861, contactPhone: '5511999198369', unreadCount: 0 },
  ],
}

describe('UnifiedHistory apresentação', () => {
  beforeAll(() => {
    HTMLMediaElement.prototype.load = () => {}
  })

  it('reusa o balão original para Meta e Uazapi', async () => {
    render(
      <UnifiedHistory
        companyId={companyId}
        userId="user-1"
        group={group}
        instanceLabels={{ 'uaz-inst': 'Loja', 'uaz-off': 'Antiga', 'meta-inst': 'Comercial' }}
      />
    )

    expect(await screen.findByText('texto-uaz')).toBeTruthy()
    const history = screen.getByTestId('unified-history')
    expect(history.innerHTML).toContain('bg-[#f5f2eb]')
    expect(history.innerHTML).toContain('bg-[#dcf8c6]')
    expect(history.innerHTML).toContain('justify-end')
    expect(history.innerHTML).toContain('justify-start')
    expect(screen.getByRole('img').getAttribute('src')).toBe('https://cdn.example/foto.jpg')
    expect(document.querySelector('video')?.getAttribute('src')).toBe('https://cdn.example/video.mp4')
    expect(document.querySelector('audio')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'contrato.pdf' }).getAttribute('href')).toBe('https://cdn.example/contrato.pdf')
    expect(screen.getAllByText('Loja').length).toBe(2)
    expect(screen.getAllByText('Antiga').length).toBe(1)
    expect(screen.getAllByText('Comercial').length).toBe(2)
    expect(screen.getByText('sem-origem').closest('[data-message-date]')?.querySelector('.text-gray-400')).toBeNull()
    expect(history.textContent).not.toContain('meta-inst')
    expect(history.textContent).not.toContain('uaz-inst')
    expect(history.textContent).not.toContain(companyId)

    const image = screen.getByRole('img')
    fireEvent.mouseEnter(image.closest('.group')!)
    expect(screen.getByRole('button', { name: 'Reagir à mensagem' })).toBeTruthy()
    fireEvent.mouseLeave(image.closest('.group')!)
    fireEvent.mouseEnter(screen.getByText('contrato').closest('.group')!)
    expect(screen.queryByRole('button', { name: 'Reagir à mensagem' })).toBeNull()
  })

  it('mostra a imagem outbound sem URL e recarrega o histórico depois do envio', async () => {
    const getMessages = vi.mocked(metaWhatsAppApi.getMessages)
    getMessages.mockResolvedValue([
      {
        id: 'pic',
        conversation_id: 'meta',
        instance_id: 'meta-inst',
        direction: 'outbound',
        message_type: 'image',
        body: null,
        provider_timestamp: '2026-11-30T12:10:00Z',
        created_at: '2026-11-30T12:10:00Z',
        media: { type: 'image', url: null, filename: null, mime_type: 'image/jpeg', file_size: 10 },
        delivery_status: 'accepted',
      },
    ])
    const view = render(
      <UnifiedHistory companyId={companyId} userId="user-1" group={group} reloadToken={0} />
    )
    expect(await screen.findByTestId('msg-media-pending')).toBeTruthy()
    const calls = getMessages.mock.calls.length
    view.rerender(
      <UnifiedHistory companyId={companyId} userId="user-1" group={group} reloadToken={1} />
    )
    await waitFor(() => expect(getMessages.mock.calls.length).toBeGreaterThan(calls))
  })
})
