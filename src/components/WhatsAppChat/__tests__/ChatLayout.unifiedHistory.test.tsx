// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { UnifiedGroup } from '../../../services/chat/unifiedInbox'

const listState = vi.hoisted(() => ({
  selectedInstance: 'uaz-inst',
  companyId: '3cbe5c11-d834-40d1-b1cf-425e6377f099',
}))
const companyId = listState.companyId
const leadGroup: UnifiedGroup = {
  key: `lead:${companyId}:40861`,
  companyId,
  leadId: 40861,
  title: 'Contato',
  phone: '5511999198369',
  preview: '',
  activityAt: '2026-11-30T12:47:51.000Z',
  unreadCount: 0,
  providers: ['meta', 'uazapi'],
  conversations: [
    {
      provider: 'meta',
      id: 'meta-40861',
      companyId,
      instanceId: 'meta-inst',
      leadId: 40861,
      contactPhone: '5511999198369',
      unreadCount: 0,
      activityAt: '2026-11-30T11:15:11.000Z',
    },
    {
      provider: 'uazapi',
      id: 'uaz-40861',
      companyId,
      instanceId: 'uaz-inst',
      leadId: 40861,
      contactPhone: '5511999198369',
      unreadCount: 0,
      activityAt: '2026-11-30T12:47:51.000Z',
    },
  ],
}

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))
vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({ company: { chat_visibility_by_assigned_to: false }, currentRole: 'admin' }),
}))
vi.mock('../../../hooks/chat/useChatData', () => ({
  useChatData: () => ({
    instances: [{ id: 'uaz-inst', instance_name: 'Uaz', phone_number: '1', status: 'connected', assigned_user_id: null, available_to_all: true }],
    conversations: [{
      id: 'uaz-40861',
      company_id: listState.companyId,
      instance_id: 'uaz-inst',
      lead_id: 40861,
      contact_name: 'Contato',
      contact_phone: '5511999198369',
      profile_picture_url: 'https://cdn.example/lead.jpg',
      is_lead_over_plan: false,
    }],
    selectedInstance: listState.selectedInstance,
    selectedConversation: null,
    filter: { type: 'all' },
    instancesLoading: false,
    conversationsLoading: false,
    hasMoreConversations: false,
    loadMoreConversations: vi.fn(),
    loadingMoreConversations: false,
    setSelectedInstance: vi.fn(),
    setSelectedConversation: vi.fn(),
    setFilter: vi.fn(),
    refreshConversations: vi.fn(),
  }),
}))
vi.mock('../../../hooks/useMetaWhatsAppInstances', () => ({
  useMetaWhatsAppInstances: () => ({
    instances: [{ id: 'meta-inst', display_name: 'Meta', phone_number: '2', verified_name: 'Comercial', status: 'connected' }],
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}))
vi.mock('../../../hooks/chat/useMetaChatData', () => ({
  useMetaChatData: () => ({
    conversations: [],
    selectedConversationId: null,
    loading: false,
    error: null,
    refresh: vi.fn(),
    setSelectedConversation: vi.fn(),
    beginCanonicalRead: vi.fn(),
    publishCanonicalConversation: vi.fn(),
  }),
}))
vi.mock('../../../hooks/chat/useInstagramChatData', () => ({
  useInstagramChatData: () => ({
    connections: [],
    byoAccounts: [],
    conversations: [],
    filteredConversations: [],
    conversationTotal: 0,
    hasMoreConversations: false,
    loadingMoreConversations: false,
    conversationPageError: null,
    selectedConnectionId: null,
    selectedConversationId: null,
    filter: { type: 'all' },
    conversationsLoading: false,
    connectionsLoading: false,
    setSelectedConnection: vi.fn(),
    setSelectedConversation: vi.fn(),
    setFilter: vi.fn(),
    refreshConversations: vi.fn(),
    loadMoreConversations: vi.fn(),
    retryLoadMoreConversations: vi.fn(),
  }),
}))
vi.mock('../../../hooks/instagram/useInstagramCommentsData', () => ({ useInstagramCommentsData: () => ({}) }))
vi.mock('../LeadPanel/metaChannelAdapter', () => ({ useMetaChannelAdapter: () => null }))
vi.mock('../../../hooks/chat/useUnifiedInbox', async () => {
  const actual = await vi.importActual<typeof import('../../../hooks/chat/useUnifiedInbox')>('../../../hooks/chat/useUnifiedInbox')
  return {
    ...actual,
    useUnifiedInbox: () => ({
      groups: [leadGroup],
      hasMore: false,
      loading: false,
      loadingMore: false,
      error: null,
      loadMore: vi.fn(),
      refresh: vi.fn(),
    }),
    fetchUnifiedLeadGroup: vi.fn(async (_companyId: string, leadId: number) => (
      leadId === 40861 ? leadGroup : null
    )),
  }
})
vi.mock('../ConversationSidebar/ConversationSidebar', () => ({
  ConversationSidebar: (props: {
    selectedInstance: string
    selectedConversation?: string
    serverSearch: boolean
    conversations: Array<{ id: string; instance_name?: string; profile_picture_url?: string }>
    onSelectConversation: (id: string) => void
  }) => (
    <div>
      <span data-testid="list-instance">{props.selectedInstance}</span>
      <span data-testid="selected-row">{props.selectedConversation ?? ''}</span>
      <span data-testid="server-search">{String(props.serverSearch)}</span>
      <span data-testid="list-badge">{props.conversations.map((item) => item.instance_name ?? '').join('|')}</span>
      <span data-testid="list-photo">{props.conversations.map((item) => item.profile_picture_url ?? '').join('|')}</span>
      <button type="button" onClick={() => props.onSelectConversation(props.conversations[0].id)}>abrir-filtrada</button>
    </div>
  ),
}))
vi.mock('../LeadPanel/LeadPanel', () => ({
  LeadPanel: ({ onOutboundConversation }: {
    onOutboundConversation?: (target: { provider: 'meta'; conversationId: string; instanceId: string }) => void
  }) => (
    <button
      type="button"
      onClick={() => onOutboundConversation?.({ provider: 'meta', conversationId: 'meta-40861', instanceId: 'meta-inst' })}
    >
      trocar-destino
    </button>
  ),
}))
vi.mock('../ChatArea/ChatArea', () => ({
  ChatArea: (props: { composerOnly?: boolean; conversationId: string; chrome?: string; contactHint?: { name?: string; photo?: string | null } }) => (
    props.chrome === 'header'
      ? <div data-testid="chat-header">{props.contactHint?.name}|{props.contactHint?.photo ?? ''}</div>
      : <div data-testid="composer">uazapi:{props.conversationId}:{String(props.composerOnly)}</div>
  ),
  MessageBubble: ({ message }: { message: { content?: string } }) => <div>{message.content}</div>,
  DateIndicator: () => null,
  actualChatMessageType: (message: { message_type: string }) => message.message_type,
  safeVideoUrl: (url: string) => url,
}))
vi.mock('../MetaChatArea/MetaChatArea', () => ({
  MetaChatArea: ({ composerOnly, conversationId }: { composerOnly?: boolean; conversationId: string }) => (
    <div data-testid="composer">meta:{conversationId}:{String(composerOnly)}</div>
  ),
}))
vi.mock('../InstagramAreaRenderer', () => ({ InstagramMainArea: () => null, InstagramRightPanel: () => null }))
vi.mock('../../../services/chat/chatApi', () => ({
  chatApi: {
    getRecentMessages: vi.fn(async () => [{
      id: 'm-uaz', conversation_id: 'uaz-40861', instance_id: 'uaz-inst', timestamp: new Date('2026-11-30T12:00:00Z'), direction: 'inbound', content: 'ola-uaz', media_url: null,
    }]),
    getOlderMessages: vi.fn(async () => []),
    listInstanceNames: vi.fn(async () => [{ id: 'uaz-inst', instance_name: 'Loja' }]),
  },
}))
vi.mock('../../../services/metaWhatsAppApi', () => ({
  metaWhatsAppApi: {
    getMessages: vi.fn(async () => [{
      id: 'm-meta', conversation_id: 'meta-40861', instance_id: 'meta-inst', created_at: '2026-11-30T11:00:00Z', direction: 'inbound', body: 'ola-meta', media: null,
    }]),
  },
}))
vi.mock('../../../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel }
  return { supabase: { channel: () => channel, removeChannel: vi.fn() } }
})

import { ChatLayout } from '../ChatLayout'

describe('ChatLayout histórico unificado', () => {
  beforeEach(() => {
    cleanup()
    localStorage.setItem('chat_channel_user-1', 'whatsapp')
    listState.selectedInstance = 'uaz-inst'
  })

  it('mantém o histórico ao trocar o destino depois de abrir pelo filtro da instância', async () => {
    render(<ChatLayout companyId={companyId} userId="user-1" />)

    expect(screen.getByTestId('server-search').textContent).toBe('false')
    expect(screen.getByTestId('list-instance').textContent).toBe('uaz-inst')

    fireEvent.click(screen.getByRole('button', { name: 'abrir-filtrada' }))

    expect(await screen.findByText('ola-uaz')).toBeTruthy()
    expect(screen.getByText('ola-meta')).toBeTruthy()
    const history = screen.getByTestId('unified-history')
    expect(screen.getByTestId('chat-header').textContent).toBe('Contato|https://cdn.example/lead.jpg')
    expect(screen.getByTestId('composer').textContent).toBe('uazapi:uaz-40861:true')
    expect(screen.getByTestId('selected-row').textContent).toBe('uaz-40861')
    expect((await screen.findAllByText('Loja')).length).toBeGreaterThan(0)
    expect((await screen.findAllByText('Comercial')).length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'trocar-destino' }))

    expect(screen.getByTestId('unified-history')).toBe(history)
    expect(screen.getByText('ola-uaz')).toBeTruthy()
    expect(screen.getByText('ola-meta')).toBeTruthy()
    expect(screen.getByTestId('composer').textContent).toBe('meta:meta-40861:true')
    expect(screen.getByTestId('chat-header').textContent).toBe('Contato|https://cdn.example/lead.jpg')
    expect(screen.getByTestId('list-instance').textContent).toBe('uaz-inst')
    expect(screen.getByTestId('selected-row').textContent).toBe('uaz-40861')
    expect((await screen.findAllByText('Loja')).length).toBeGreaterThan(0)
    expect((await screen.findAllByText('Comercial')).length).toBeGreaterThan(0)
  })

  it('substitui o badge genérico pelos nomes reais e reaproveita a foto do lead', async () => {
    listState.selectedInstance = 'all'
    render(<ChatLayout companyId={companyId} userId="user-1" />)

    expect(await screen.findByTestId('list-badge')).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByTestId('list-badge').textContent).toBe('Comercial · Loja')
    })
    expect(screen.getByTestId('list-photo').textContent).toBe('https://cdn.example/lead.jpg')
  })
})
