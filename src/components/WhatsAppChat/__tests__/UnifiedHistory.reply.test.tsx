// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { UnifiedGroup } from '../../../services/chat/unifiedInbox'
import type { ChatMessage } from '../../../types/whatsapp-chat'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel }
  return { supabase: { channel: () => channel, removeChannel: vi.fn() } }
})
vi.mock('../../../services/chat/chatApi', () => ({
  chatApi: {
    getRecentMessages: vi.fn(async () => [{
      id: 'out',
      conversation_id: 'uaz',
      company_id: '3cbe5c11-d834-40d1-b1cf-425e6377f099',
      instance_id: 'uaz-inst',
      message_type: 'text',
      content: 'texto-uaz',
      direction: 'outbound',
      status: 'read',
      is_scheduled: false,
      timestamp: new Date('2026-11-30T12:00:00Z'),
      created_at: new Date('2026-11-30T12:00:00Z'),
      updated_at: new Date('2026-11-30T12:00:00Z'),
    }]),
    getOlderMessages: vi.fn(async () => []),
    reactToMessage: vi.fn(),
  },
}))
vi.mock('../../../services/metaWhatsAppApi', () => ({
  metaWhatsAppApi: { getMessages: vi.fn(async () => []) },
}))
vi.mock('../ChatArea/ChatArea', () => ({
  ChatArea: (props: { chrome?: string; replyQuote?: ChatMessage | null }) => (
    props.chrome === 'header'
      ? <div data-testid="chat-header" />
      : <div data-testid="composer">{props.replyQuote ? `citando:${props.replyQuote.id}` : 'sem-citacao'}</div>
  ),
  MessageBubble: ({ message, onReply }: { message: ChatMessage; onReply?: () => void }) => (
    <button type="button" onClick={() => onReply?.()}>{onReply ? `responder:${message.id}` : `sem-resposta:${message.id}`}</button>
  ),
  DateIndicator: () => null,
  actualChatMessageType: (item: ChatMessage) => item.message_type,
  safeVideoUrl: (url: string) => url,
}))
vi.mock('../MetaChatArea/MetaChatArea', () => ({
  MetaChatArea: () => <div data-testid="composer">meta</div>,
}))

import { UnifiedChatPane } from '../UnifiedHistory/UnifiedHistory'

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
  providers: ['uazapi'],
  conversations: [
    { provider: 'uazapi', id: 'uaz', companyId, instanceId: 'uaz-inst', leadId: 40861, unreadCount: 0 },
  ],
}

describe('citação no histórico unificado', () => {
  it('liga o balão ao compositor e descarta a citação ao trocar o destino', async () => {
    const view = render(
      <UnifiedChatPane
        companyId={companyId}
        userId="user-1"
        group={group}
        sendTarget={{ provider: 'uazapi', conversationId: 'uaz', instanceId: 'uaz-inst' }}
        instanceLabels={{ 'uaz-inst': 'Loja' }}
      />
    )
    fireEvent.click(await screen.findByRole('button', { name: 'responder:out' }))
    expect(screen.getByTestId('composer').textContent).toBe('citando:out')

    view.rerender(
      <UnifiedChatPane
        companyId={companyId}
        userId="user-1"
        group={group}
        sendTarget={{ provider: 'uazapi', conversationId: 'uaz-b', instanceId: 'uaz-b' }}
        instanceLabels={{ 'uaz-inst': 'Loja' }}
      />
    )
    expect(screen.getByTestId('composer').textContent).toBe('sem-citacao')
    expect(screen.getByRole('button', { name: 'sem-resposta:out' })).toBeTruthy()

    view.rerender(
      <UnifiedChatPane
        companyId={companyId}
        userId="user-1"
        group={group}
        sendTarget={{ provider: 'meta', conversationId: 'meta', instanceId: 'meta-inst' }}
        instanceLabels={{ 'uaz-inst': 'Loja' }}
      />
    )
    expect(screen.getByTestId('composer').textContent).toBe('meta')
  })
})
