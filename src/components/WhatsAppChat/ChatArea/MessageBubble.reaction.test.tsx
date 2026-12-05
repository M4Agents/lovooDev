// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ChatMessage } from '../../../types/whatsapp-chat'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel }
  return { supabase: { channel: () => channel, removeChannel: vi.fn(), from: () => ({}) } }
})
vi.mock('../../../services/chat/chatApi', () => ({ chatApi: {} }))
vi.mock('../../../hooks/chat/useChatRealtime', () => ({ useConversationRealtime: () => {} }))
vi.mock('../../../hooks/useAudioRecorder', () => ({
  useAudioRecorder: () => ({ isRecording: false, startRecording: vi.fn(), stopRecording: vi.fn(), cancelRecording: vi.fn() }),
}))
vi.mock('../../../hooks/useContactCycleState', () => ({
  useContactCycleState: () => ({ modalState: null, triggerCheck: vi.fn(), dismiss: vi.fn() }),
}))
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@emoji-mart/data', () => ({ default: {} }))
vi.mock('@emoji-mart/react', () => ({ default: () => null }))

import { MessageBubble } from './ChatArea'

function message(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'msg-1',
    conversation_id: 'conv-1',
    company_id: 'company-1',
    instance_id: 'instance-1',
    message_type: 'text',
    content: 'oi',
    direction: 'inbound',
    status: 'read',
    is_scheduled: false,
    timestamp: new Date('2026-12-05T12:00:00Z'),
    created_at: new Date('2026-12-05T12:00:00Z'),
    updated_at: new Date('2026-12-05T12:00:00Z'),
    ...overrides,
  }
}

function renderBubble(item: ChatMessage, onReact = vi.fn()) {
  render(
    <MessageBubble
      message={item}
      isOwn={false}
      expandedVideoId={null}
      onToggleVideoExpansion={() => {}}
      getActualMessageType={(current) => current.message_type}
      videoErrors={new Set()}
      getSafeVideoUrl={() => null}
      onVideoError={() => {}}
      onResetVideoError={() => {}}
      onReact={onReact}
    />
  )
  return onReact
}

function openPicker() {
  const group = screen.getByText('oi').closest('.group')
  if (!group) throw new Error('grupo do balão ausente')
  fireEvent.mouseEnter(group)
  fireEvent.click(screen.getByRole('button', { name: 'Reagir à mensagem' }))
  return group
}

afterEach(() => cleanup())

describe('seletor de reação', () => {
  it('mantém o seletor Meta aberto ao sair do balão e fecha na escolha, no clique externo e no Esc', () => {
    const onReact = renderBubble(message({ reaction_target: true }))
    const group = openPicker()
    expect(screen.getByRole('button', { name: '👍' })).toBeTruthy()

    fireEvent.mouseLeave(group)
    expect(screen.getByRole('button', { name: '👍' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '👍' }))
    expect(onReact).toHaveBeenCalledWith('msg-1', '👍')
    expect(screen.queryByRole('button', { name: '👍' })).toBeNull()

    openPicker()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: '👍' })).toBeNull()

    openPicker()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('button', { name: '👍' })).toBeNull()
  })

  it('a Uazapi continua fechando o seletor ao sair do balão', () => {
    renderBubble(message({ uazapi_message_id: 'uaz-1' }))
    const group = openPicker()
    expect(screen.getByRole('button', { name: '👍' })).toBeTruthy()
    fireEvent.mouseLeave(group)
    expect(screen.queryByRole('button', { name: '👍' })).toBeNull()
  })
})
