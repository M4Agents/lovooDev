// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel }
  return {
    supabase: {
      auth: {
        getSession: async () => ({ data: { session: null } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      },
      channel: () => channel,
      removeChannel: vi.fn(),
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
    },
  }
})
vi.mock('../../../services/chat/chatApi', () => ({
  chatApi: { getMessages: vi.fn(async () => []), getConversation: vi.fn(async () => null), sendMessage: vi.fn() },
}))
vi.mock('../../../hooks/chat/useChatRealtime', () => ({ useConversationRealtime: () => {} }))
vi.mock('../../../hooks/useAudioRecorder', () => ({
  useAudioRecorder: () => ({ isRecording: false, startRecording: vi.fn(), stopRecording: vi.fn(), cancelRecording: vi.fn(), audioPreviewUrl: null, previewDurationSeconds: 0 }),
}))
vi.mock('../../../hooks/useContactCycleState', () => ({
  useContactCycleState: () => ({ modalState: null, triggerCheck: vi.fn(), dismiss: vi.fn() }),
}))
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@emoji-mart/data', () => ({ default: {} }))
vi.mock('@emoji-mart/react', () => ({ default: () => null }))

import { ChatArea } from './ChatArea'

describe('ChatArea inicializa', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = () => {}
  })

  it('monta o compositor sem usar função antes da declaração', () => {
    render(<ChatArea conversationId="conv-1" companyId="company-1" userId="user-1" composerOnly />)
    expect(screen.getByRole('textbox')).toBeTruthy()
  })
})
