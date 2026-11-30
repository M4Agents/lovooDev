// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { UnifiedGroup } from '../../../services/chat/unifiedInbox'

const calls: string[] = []

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel }
  return { supabase: { channel: () => channel, removeChannel: vi.fn() } }
})
vi.mock('../../../services/chat/chatApi', () => ({
  chatApi: {
    getRecentMessages: vi.fn(async () => {
      calls.push('uazapi')
      await new Promise((resolve) => setTimeout(resolve, 30))
      return [{
        id: 'uaz-1', conversation_id: 'uaz', instance_id: 'uaz-inst', timestamp: new Date('2026-11-30T12:00:00Z'),
        created_at: new Date(), updated_at: new Date(), direction: 'outbound', content: 'chegou-uaz',
        message_type: 'text', status: 'sent', is_scheduled: false, media_url: null,
      }]
    }),
    getOlderMessages: vi.fn(async () => []),
    reactToMessage: vi.fn(),
  },
}))
vi.mock('../../../services/metaWhatsAppApi', () => ({
  metaWhatsAppApi: {
    getMessages: vi.fn(async (_company: string, _id: string, options?: { limit?: number }) => {
      calls.push(`meta:${options?.limit ?? 'all'}`)
      await new Promise((resolve) => setTimeout(resolve, 180))
      return [{
        id: 'meta-1', conversation_id: 'meta', instance_id: 'meta-inst', direction: 'inbound',
        message_type: 'text', body: 'chegou-meta', provider_timestamp: '2026-11-30T12:01:00Z',
        created_at: '2026-11-30T12:01:00Z', media: null, delivery_status: null,
      }]
    }),
    resolveMedia: vi.fn(async () => ({})),
  },
}))
vi.mock('../ChatArea/ChatArea', () => ({
  ChatArea: () => null,
  MessageBubble: ({ message }: { message: { content?: string; media_url?: string } }) => (
    <div>{message.content}{message.media_url ? `|${message.media_url}` : ''}</div>
  ),
  DateIndicator: () => null,
  actualChatMessageType: (message: { message_type: string }) => message.message_type,
  safeVideoUrl: (url: string) => url,
}))

import { UnifiedHistory } from '../UnifiedHistory/UnifiedHistory'
import { metaWhatsAppApi } from '../../../services/metaWhatsAppApi'

const companyId = '3cbe5c11-d834-40d1-b1cf-425e6377f099'
const group: UnifiedGroup = {
  key: `lead:${companyId}:40861`,
  companyId,
  leadId: 40861,
  title: 'Contato',
  phone: '5511999198369',
  preview: '',
  activityAt: null,
  unreadCount: 0,
  providers: ['meta', 'uazapi'],
  conversations: [
    { provider: 'uazapi', id: 'uaz', companyId, instanceId: 'uaz-inst', leadId: 40861, unreadCount: 0 },
    { provider: 'meta', id: 'meta', companyId, instanceId: 'meta-inst', leadId: 40861, unreadCount: 0 },
  ],
}

describe('primeira renderização do histórico', () => {
  it('mostra a fonte rápida sem esperar a outra e pede só a primeira página', async () => {
    calls.length = 0
    const started = performance.now()
    render(<UnifiedHistory companyId={companyId} userId="user-1" group={group} instanceLabels={{ 'uaz-inst': 'Loja' }} />)
    expect(await screen.findByText('chegou-uaz')).toBeTruthy()
    const firstPaint = performance.now() - started
    expect(screen.queryByText('chegou-meta')).toBeNull()
    expect(await screen.findByText('chegou-meta')).toBeTruthy()
    const both = performance.now() - started
    expect(firstPaint).toBeLessThan(both)
    expect(firstPaint).toBeLessThan(150)
    expect(calls.filter((call) => call === 'uazapi')).toHaveLength(1)
    expect(calls.filter((call) => call === 'meta:30')).toHaveLength(1)
    expect(calls.some((call) => call === 'meta:all' || call.startsWith('meta:50'))).toBe(false)
  })

  it('mostra o texto Meta antes da URL assinada', async () => {
    vi.mocked(metaWhatsAppApi.getMessages).mockImplementation(async () => [{
      id: 'meta-audio',
      conversation_id: 'meta',
      instance_id: 'meta-inst',
      direction: 'inbound',
      message_type: 'audio',
      body: 'legenda-audio',
      provider_timestamp: '2026-11-30T12:01:00Z',
      created_at: '2026-11-30T12:01:00Z',
      media: { type: 'audio', url: null, filename: null, mime_type: null, file_size: null },
      template_buttons: null,
      delivery_status: null,
    }])
    vi.mocked(metaWhatsAppApi.resolveMedia).mockImplementation(async () => {
      calls.push('media')
      await new Promise((resolve) => setTimeout(resolve, 80))
      return { 'meta-audio': 'https://cdn.example/audio.ogg' }
    })
    const started = performance.now()
    render(<UnifiedHistory companyId={companyId} userId="user-1" group={group} instanceLabels={{ 'meta-inst': 'Loja' }} />)
    expect(await screen.findByText('legenda-audio')).toBeTruthy()
    const textPaint = performance.now() - started
    expect(screen.queryByText(/audio\.ogg/)).toBeNull()
    expect(await screen.findByText(/audio\.ogg/)).toBeTruthy()
    expect(textPaint).toBeLessThan(performance.now() - started)
    expect(calls.filter((call) => call === 'media')).toHaveLength(1)
  })
})
