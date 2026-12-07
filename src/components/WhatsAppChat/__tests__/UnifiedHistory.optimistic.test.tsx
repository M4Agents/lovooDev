// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import type { UnifiedGroup } from '../../../services/chat/unifiedInbox'
import { beginMetaOptimistic, resetMetaOptimisticForTests, settleMetaOptimistic } from '../../../services/chat/metaOptimisticSend'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel }
  return { supabase: { channel: () => channel, removeChannel: vi.fn(), auth: { getSession: vi.fn() } } }
})
vi.mock('../../../services/chat/chatApi', () => ({
  chatApi: { getRecentMessages: vi.fn(async () => []), getOlderMessages: vi.fn(async () => []) },
}))

const getMessages = vi.fn(async () => [])
vi.mock('../../../services/metaWhatsAppApi', () => ({
  metaWhatsAppApi: { getMessages: (...args: unknown[]) => getMessages(...args), resolveMedia: vi.fn() },
}))

import { UnifiedHistory } from '../UnifiedHistory/UnifiedHistory'

const companyId = 'company-1'
const group: UnifiedGroup = {
  key: 'lead:company-1:1',
  companyId,
  leadId: 1,
  title: 'Contato',
  phone: '5511999990000',
  preview: '',
  activityAt: '2026-12-03T12:00:00.000Z',
  unreadCount: 0,
  providers: ['meta'],
  conversations: [
    { provider: 'meta', id: 'conversation-1', companyId, instanceId: 'instance-1', leadId: 1, contactPhone: '5511999990000', unreadCount: 0 },
  ],
}

describe('histórico Meta imediato', () => {
  afterEach(() => {
    resetMetaOptimisticForTests()
    getMessages.mockReset()
    getMessages.mockResolvedValue([])
  })

  it('mostra a bolha sending antes do histórico definitivo e não a duplica', async () => {
    let releaseHistory: (rows: unknown[]) => void = () => {}
    getMessages.mockImplementation(() => new Promise((resolve) => { releaseHistory = resolve }))
    const item = beginMetaOptimistic({
      companyId,
      conversationId: 'conversation-1',
      instanceId: 'instance-1',
      kind: 'text',
      content: 'mensagem-imediata',
    })
    render(<UnifiedHistory companyId={companyId} userId="user-1" group={group} />)

    expect(await screen.findByText('mensagem-imediata')).toBeTruthy()
    expect(document.querySelector('[data-optimistic="sending"]')).toBeTruthy()
    expect(screen.getByLabelText('Aguardando envio')).toBeTruthy()

    settleMetaOptimistic(item.localId, { ok: true, wamid: 'wamid.lento' })
    releaseHistory([{
      id: 'definitiva',
      conversation_id: 'conversation-1',
      instance_id: 'instance-1',
      direction: 'outbound',
      message_type: 'text',
      body: 'mensagem-imediata',
      provider_timestamp: new Date().toISOString(),
      created_at: new Date().toISOString(),
      media: null,
      template_buttons: null,
      delivery_status: 'sent',
    }])
    await waitFor(() => expect(document.querySelectorAll('[data-optimistic="sending"]')).toHaveLength(0))
    expect(screen.getAllByText('mensagem-imediata')).toHaveLength(1)
  })
})
