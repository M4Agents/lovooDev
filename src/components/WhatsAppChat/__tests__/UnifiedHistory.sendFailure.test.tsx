// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { UnifiedGroup } from '../../../services/chat/unifiedInbox'
import type { MetaChatMessage } from '../../../types/meta-whatsapp'
import type { ChatMessage } from '../../../types/whatsapp-chat'
import { META_FAILURE_HINT_OPEN_MS } from '../MetaChatArea/MetaSendFailureHint'

const realtime = vi.hoisted(() => ({
  handlers: [] as Array<(payload: unknown) => void>,
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../../lib/supabase', () => {
  const channel = {
    on: (_event: string, _filter: unknown, callback?: (payload: unknown) => void) => {
      if (typeof callback === 'function') realtime.handlers.push(callback)
      return channel
    },
    subscribe: () => channel,
  }
  return { supabase: { channel: () => channel, removeChannel: vi.fn(), auth: { getSession: vi.fn() } } }
})
vi.mock('../../../services/chat/chatApi', () => ({
  chatApi: {
    getRecentMessages: vi.fn(async () => []),
    getOlderMessages: vi.fn(async () => []),
    reactToMessage: vi.fn(),
  },
}))
vi.mock('../../../services/metaWhatsAppApi', () => ({
  metaWhatsAppApi: {
    getMessages: vi.fn(async () => []),
    resolveMedia: vi.fn(async () => ({})),
    reactToMessage: vi.fn(),
  },
}))

import { chatApi } from '../../../services/chat/chatApi'
import { metaWhatsAppApi } from '../../../services/metaWhatsAppApi'
import { metaToChatMessage, UnifiedHistory } from '../UnifiedHistory/UnifiedHistory'
import { MessageBubble, actualChatMessageType } from '../ChatArea/ChatArea'

const companyId = 'dcc99d3d-9def-4b93-aeb2-1a3be5f15413'

function metaRow(patch: Partial<MetaChatMessage> = {}): MetaChatMessage {
  return {
    id: 'meta-fail',
    conversation_id: 'meta',
    instance_id: 'meta-inst',
    direction: 'outbound',
    message_type: 'template',
    body: 'template teste',
    provider_timestamp: '2026-12-15T18:37:00.000Z',
    created_at: '2026-12-15T18:37:00.000Z',
    media: null,
    template_buttons: null,
    delivery_status: 'failed',
    failure_code: 131042,
    ...patch,
  }
}

function uazapiRow(patch: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'uaz-ok',
    conversation_id: 'uaz',
    company_id: companyId,
    instance_id: 'uaz-inst',
    message_type: 'text',
    content: 'envio-uazapi',
    direction: 'outbound',
    status: 'read',
    is_scheduled: false,
    timestamp: new Date('2026-12-16T13:51:00.000Z'),
    created_at: new Date('2026-12-16T13:51:00.000Z'),
    updated_at: new Date('2026-12-16T13:51:00.000Z'),
    ...patch,
  }
}

const group: UnifiedGroup = {
  key: `lead:${companyId}:167`,
  companyId,
  leadId: 167,
  title: 'Karla - teste karla',
  phone: '5511913094915',
  preview: '',
  activityAt: '2026-12-16T13:51:00.000Z',
  unreadCount: 0,
  providers: ['meta', 'uazapi'],
  conversations: [
    { provider: 'meta', id: 'meta', companyId, instanceId: 'meta-inst', leadId: 167, contactPhone: '5511913094915', unreadCount: 0 },
    { provider: 'uazapi', id: 'uaz', companyId, instanceId: 'uaz-inst', leadId: 167, contactPhone: '5511913094915', unreadCount: 0 },
  ],
}

function mockPointer(fine: boolean) {
  window.matchMedia = vi.fn().mockImplementation(() => ({
    matches: fine,
    media: '(hover: hover) and (pointer: fine)',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
}

function mixedHistory() {
  vi.mocked(metaWhatsAppApi.getMessages).mockResolvedValue([
    metaRow(),
    metaRow({
      id: 'meta-ok',
      body: 'envio oficial ok',
      provider_timestamp: '2026-12-16T13:51:00.000Z',
      created_at: '2026-12-16T13:51:00.000Z',
      delivery_status: 'delivered',
      failure_code: undefined,
    }),
    metaRow({
      id: 'meta-plain',
      body: 'falha sem codigo',
      provider_timestamp: '2026-12-16T12:00:00.000Z',
      created_at: '2026-12-16T12:00:00.000Z',
      failure_code: undefined,
    }),
    metaRow({
      id: 'meta-unknown',
      body: 'falha desconhecida',
      provider_timestamp: '2026-12-16T12:10:00.000Z',
      created_at: '2026-12-16T12:10:00.000Z',
      failure_code: 999001,
    }),
  ])
  vi.mocked(chatApi.getRecentMessages).mockResolvedValue([
    uazapiRow(),
    uazapiRow({
      id: 'uaz-fail',
      content: 'falha-uazapi',
      status: 'failed',
      timestamp: new Date('2026-12-16T12:20:00.000Z'),
      created_at: new Date('2026-12-16T12:20:00.000Z'),
      updated_at: new Date('2026-12-16T12:20:00.000Z'),
    }),
  ])
}

async function showHint(text: string) {
  const bubble = screen.getByText(text).closest('.group')
  expect(bubble).toBeTruthy()
  fireEvent.mouseEnter(bubble!)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(META_FAILURE_HINT_OPEN_MS)
  })
  return screen.getByTestId('meta-send-failure-hint')
}

describe('falha oficial no histórico unificado', () => {
  beforeEach(() => {
    realtime.handlers = []
    mockPointer(true)
    vi.useRealTimers()
    mixedHistory()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('mostra o motivo 131042 ao passar o mouse na bolha e no X', async () => {
    render(
      <UnifiedHistory
        companyId={companyId}
        userId="user-1"
        group={group}
        sendTarget={{ provider: 'meta', conversationId: 'meta', instanceId: 'meta-inst' }}
        onQuote={() => undefined}
      />
    )
    expect(await screen.findByText('template teste')).toBeTruthy()
    vi.useFakeTimers()

    const hint = await showHint('template teste')
    expect(hint.textContent).toContain('Problema de pagamento')
    expect(hint.textContent).toContain('Código do erro 131042')
    expect(screen.getByRole('button', { name: 'Responder mensagem' })).toBeTruthy()

    fireEvent.mouseLeave(screen.getByText('template teste').closest('.group')!)
    fireEvent.mouseEnter(screen.getByText('template teste').closest('.group')!.querySelector('[data-testid="meta-delivery-status"]')!)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(META_FAILURE_HINT_OPEN_MS)
    })
    expect(screen.getByTestId('meta-send-failure-hint').textContent).toContain('Problema de pagamento')
    vi.useRealTimers()
  })

  it('não abre o painel na mensagem oficial entregue nem na falha da UAZAPI', async () => {
    render(
      <UnifiedHistory
        companyId={companyId}
        userId="user-1"
        group={group}
        sendTarget={{ provider: 'meta', conversationId: 'meta', instanceId: 'meta-inst' }}
      />
    )
    expect(await screen.findByText('envio oficial ok')).toBeTruthy()
    expect(screen.getByText('falha-uazapi')).toBeTruthy()
    vi.useFakeTimers()

    fireEvent.mouseEnter(screen.getByText('envio oficial ok').closest('.group')!)
    fireEvent.mouseEnter(screen.getByText('falha-uazapi').closest('.group')!)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(META_FAILURE_HINT_OPEN_MS)
    })
    expect(screen.queryByTestId('meta-send-failure-hint')).toBeNull()
    expect(screen.getByText('falha-uazapi').closest('.group')!.querySelector('[data-testid="meta-delivery-status"]')).toBeNull()
    vi.useRealTimers()
  })

  it('mostra a falha oficial mesmo com o canal de envio na UAZAPI', async () => {
    render(
      <UnifiedHistory
        companyId={companyId}
        userId="user-1"
        group={group}
        sendTarget={{ provider: 'uazapi', conversationId: 'uaz', instanceId: 'uaz-inst' }}
      />
    )
    expect(await screen.findByText('template teste')).toBeTruthy()
    vi.useFakeTimers()
    const hint = await showHint('template teste')
    expect(hint.textContent).toContain('Problema de pagamento')
    vi.useRealTimers()
  })

  it('usa o texto genérico sem código e conserva o número desconhecido', async () => {
    render(<UnifiedHistory companyId={companyId} userId="user-1" group={group} />)
    expect(await screen.findByText('falha sem codigo')).toBeTruthy()
    vi.useFakeTimers()

    const plain = await showHint('falha sem codigo')
    expect(plain.textContent).toContain('Falha no envio')
    expect(plain.textContent).not.toContain('Código do erro')
    fireEvent.mouseLeave(screen.getByText('falha sem codigo').closest('.group')!)

    const unknown = await showHint('falha desconhecida')
    expect(unknown.textContent).toContain('Código do erro 999001')
    expect(unknown.textContent).not.toContain('bloqueou')
    vi.useRealTimers()
  })

  it('recebe o código numa atualização silenciosa do histórico', async () => {
    vi.mocked(metaWhatsAppApi.getMessages).mockResolvedValue([
      metaRow({ failure_code: undefined }),
    ])
    const view = render(<UnifiedHistory companyId={companyId} userId="user-1" group={group} reloadToken={0} />)
    expect(await screen.findByText('template teste')).toBeTruthy()

    vi.mocked(metaWhatsAppApi.getMessages).mockResolvedValue([metaRow()])
    view.rerender(<UnifiedHistory companyId={companyId} userId="user-1" group={group} reloadToken={1} />)
    await waitFor(() => expect(vi.mocked(metaWhatsAppApi.getMessages).mock.calls.length).toBeGreaterThan(1))
    vi.useFakeTimers()
    const hint = await showHint('template teste')
    expect(hint.textContent).toContain('Código do erro 131042')
    vi.useRealTimers()
  })

  it('conserva o código quando a reconciliação seguinte omite o campo', async () => {
    const view = render(<UnifiedHistory companyId={companyId} userId="user-1" group={group} reloadToken={0} />)
    expect(await screen.findByText('template teste')).toBeTruthy()
    vi.mocked(metaWhatsAppApi.getMessages).mockResolvedValue([
      metaRow({ failure_code: undefined }),
    ])
    view.rerender(<UnifiedHistory companyId={companyId} userId="user-1" group={group} reloadToken={1} />)
    await waitFor(() => expect(vi.mocked(metaWhatsAppApi.getMessages).mock.calls.length).toBeGreaterThan(1))
    vi.useFakeTimers()
    const hint = await showHint('template teste')
    expect(hint.textContent).toContain('Código do erro 131042')
    vi.useRealTimers()
  })

  it('busca o código de novo quando o realtime avisa a conversa', async () => {
    vi.mocked(metaWhatsAppApi.getMessages).mockResolvedValue([
      metaRow({ failure_code: undefined, delivery_status: 'sent', body: 'aguardando status' }),
    ])
    render(<UnifiedHistory companyId={companyId} userId="user-1" group={group} />)
    expect(await screen.findByText('aguardando status')).toBeTruthy()
    const calls = vi.mocked(metaWhatsAppApi.getMessages).mock.calls.length
    vi.mocked(metaWhatsAppApi.getMessages).mockResolvedValue([metaRow({ body: 'aguardando status' })])

    expect(realtime.handlers.length).toBeGreaterThan(0)
    act(() => {
      realtime.handlers[0]({ new: { company_id: companyId, conversation_id: 'meta', id: 'meta-fail' } })
    })
    await waitFor(() => expect(vi.mocked(metaWhatsAppApi.getMessages).mock.calls.length).toBeGreaterThan(calls))
    vi.useFakeTimers()
    const hint = await showHint('aguardando status')
    expect(hint.textContent).toContain('Código do erro 131042')
    vi.useRealTimers()
  })

  it('mostra o motivo da página antiga depois da paginação', async () => {
    const recent = Array.from({ length: 30 }, (_, index) => metaRow({
      id: `recent-${index}`,
      body: `recente ${index}`,
      provider_timestamp: `2026-12-16T18:${String(index).padStart(2, '0')}:00.000Z`,
      created_at: `2026-12-16T18:${String(index).padStart(2, '0')}:00.000Z`,
      delivery_status: 'sent',
      failure_code: undefined,
    }))
    vi.mocked(metaWhatsAppApi.getMessages).mockImplementation(async (_company, _conversation, options) => {
      if (options?.before) return [metaRow({ body: 'falha antiga' })]
      return recent
    })
    vi.mocked(chatApi.getRecentMessages).mockResolvedValue([])
    render(<UnifiedHistory companyId={companyId} userId="user-1" group={group} />)
    expect(await screen.findByText('recente 0')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'chatArea.loadMore' }))
    expect(await screen.findByText('falha antiga')).toBeTruthy()
    vi.useFakeTimers()
    const hint = await showHint('falha antiga')
    expect(hint.textContent).toContain('Problema de pagamento')
    vi.useRealTimers()
  })

  it('no toque, só o X abre o motivo', async () => {
    mockPointer(false)
    render(<UnifiedHistory companyId={companyId} userId="user-1" group={group} />)
    expect(await screen.findByText('template teste')).toBeTruthy()
    fireEvent.click(screen.getByText('template teste'))
    expect(screen.queryByTestId('meta-send-failure-hint')).toBeNull()
    const mark = screen.getByText('template teste').closest('.group')!.querySelector('[data-testid="meta-delivery-status"]')
    expect(mark).toBeTruthy()
    fireEvent.click(mark!)
    expect(screen.getByTestId('meta-send-failure-hint').textContent).toContain('Problema de pagamento')
  })

  it('abre o mesmo painel a partir da bolha usada pelo histórico', async () => {
    const message: ChatMessage = {
      ...uazapiRow({
        id: 'direto',
        conversation_id: 'meta',
        instance_id: 'meta-inst',
        content: 'bolha direta',
        status: 'failed',
      }),
      meta_delivery_status: 'failed',
      failure_code: 131042,
    }
    render(
      <MessageBubble
        message={message}
        isOwn
        expandedVideoId={null}
        onToggleVideoExpansion={() => undefined}
        getActualMessageType={actualChatMessageType}
        videoErrors={new Set()}
        getSafeVideoUrl={(url) => url}
        onVideoError={() => undefined}
        onResetVideoError={() => undefined}
        onReply={() => undefined}
      />
    )
    vi.useFakeTimers()
    const hint = await showHint('bolha direta')
    expect(hint.textContent).toContain('Problema de pagamento')
    expect(screen.getByText('bolha direta').className).not.toContain('select-none')
    vi.useRealTimers()
  })
})

describe('metaToChatMessage', () => {
  it('copia o código só na falha oficial', () => {
    const failed = metaToChatMessage(metaRow(), companyId)
    expect(failed.meta_delivery_status).toBe('failed')
    expect(failed.failure_code).toBe(131042)

    const unknown = metaToChatMessage(metaRow({ failure_code: 999001 }), companyId)
    expect(unknown.failure_code).toBe(999001)

    const plain = metaToChatMessage(metaRow({ failure_code: undefined }), companyId)
    expect(plain.meta_delivery_status).toBe('failed')
    expect(plain.failure_code).toBeNull()

    const sent = metaToChatMessage(metaRow({
      delivery_status: 'delivered',
      failure_code: 131042,
    }), companyId)
    expect(sent.meta_delivery_status).toBe('delivered')
    expect(sent.failure_code).toBeUndefined()

    const inbound = metaToChatMessage(metaRow({
      direction: 'inbound',
      delivery_status: null,
      failure_code: 131042,
    }), companyId)
    expect(inbound.meta_delivery_status).toBeUndefined()
    expect(inbound.failure_code).toBeUndefined()
  })
})
