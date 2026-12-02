// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { UnifiedGroup } from '../../../services/chat/unifiedInbox'
import { firstDroppedAudio } from '../chatDropBridge'

const dropLog = vi.hoisted(() => ({
  bridges: [] as string[],
  accepted: [] as string[],
  cleared: [] as string[],
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel }
  return { supabase: { channel: () => channel, removeChannel: vi.fn() } }
})
vi.mock('../../../services/chat/chatApi', () => ({
  chatApi: { getRecentMessages: vi.fn(async () => []), getOlderMessages: vi.fn(async () => []) },
}))
vi.mock('../../../services/metaWhatsAppApi', () => ({
  metaWhatsAppApi: { getMessages: vi.fn(async () => []) },
}))
vi.mock('../ChatArea/ChatArea', () => ({
  ChatArea: (props: {
    chrome?: string
    composerOnly?: boolean
    conversationId: string
    dropBridgeRef?: { current: { acceptTransfer: (data: DataTransfer) => void; clearPending: () => void } | null }
  }) => {
    const role = props.composerOnly ? 'uazapi-composer' : 'header'
    if (props.dropBridgeRef) {
      props.dropBridgeRef.current = {
        acceptTransfer: () => { dropLog.accepted.push(role) },
        clearPending: () => { dropLog.cleared.push(`${role}:${props.conversationId}`) },
      }
      dropLog.bridges.push(role)
    }
    return <div data-testid={props.chrome === 'header' ? 'chat-header' : 'composer'} data-bridge={props.dropBridgeRef ? 'yes' : 'no'} />
  },
  MessageBubble: () => null,
  DateIndicator: () => null,
  actualChatMessageType: () => 'text',
  safeVideoUrl: (url: string) => url,
}))
vi.mock('../MetaChatArea/MetaChatArea', () => ({
  MetaChatArea: (props: {
    conversationId: string
    dropBridgeRef?: { current: { acceptTransfer: (data: DataTransfer) => void; clearPending: () => void } | null }
  }) => {
    if (props.dropBridgeRef) {
      props.dropBridgeRef.current = {
        acceptTransfer: () => { dropLog.accepted.push('meta-composer') },
        clearPending: () => { dropLog.cleared.push(`meta-composer:${props.conversationId}`) },
      }
    }
    return <div data-testid="composer" data-bridge={props.dropBridgeRef ? 'yes' : 'no'} />
  },
}))

import { UnifiedChatPane } from '../UnifiedHistory/UnifiedHistory'

afterEach(() => {
  cleanup()
})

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
  providers: ['uazapi', 'meta'],
  conversations: [
    { provider: 'uazapi', id: 'uaz', companyId, instanceId: 'uaz-inst', leadId: 40861, unreadCount: 0 },
    { provider: 'meta', id: 'meta-1', companyId, instanceId: 'meta-inst', leadId: 40861, unreadCount: 0 },
  ],
}

function transfer(type: string): DataTransfer {
  return { types: [type], files: [] as unknown as FileList, getData: () => '' } as unknown as DataTransfer
}

describe('drop no chat unificado', () => {
  it('encaminha ao compositor Uazapi e deixa o cabeçalho sem captura', () => {
    dropLog.bridges.length = 0
    dropLog.accepted.length = 0
    dropLog.cleared.length = 0
    const view = render(
      <UnifiedChatPane
        companyId={companyId}
        userId="user-1"
        group={group}
        sendTarget={{ provider: 'uazapi', conversationId: 'uaz', instanceId: 'uaz-inst' }}
      />
    )
    expect(screen.getByTestId('chat-header').getAttribute('data-bridge')).toBe('no')
    expect(screen.getByTestId('composer').getAttribute('data-bridge')).toBe('yes')
    fireEvent.dragOver(screen.getByTestId('unified-drop'), { dataTransfer: transfer('Files') })
    expect(screen.getByTestId('unified-drop-overlay')).toBeTruthy()
    fireEvent.drop(screen.getByTestId('unified-drop'), { dataTransfer: transfer('Files') })
    expect(dropLog.accepted).toEqual(['uazapi-composer'])
    const clearedBefore = dropLog.cleared.length
    view.rerender(
      <UnifiedChatPane
        companyId={companyId}
        userId="user-1"
        group={group}
        sendTarget={{ provider: 'uazapi', conversationId: 'uaz-2', instanceId: 'uaz-inst' }}
      />
    )
    expect(dropLog.cleared.length).toBe(clearedBefore + 1)
    expect(dropLog.cleared.at(-1)).toBe('uazapi-composer:uaz-2')
  })

  it('encaminha ao compositor Meta selecionado e descarta ao trocar o destino', () => {
    dropLog.accepted.length = 0
    dropLog.cleared.length = 0
    const view = render(
      <UnifiedChatPane
        companyId={companyId}
        userId="user-1"
        group={group}
        sendTarget={{ provider: 'meta', conversationId: 'meta-1', instanceId: 'meta-inst' }}
      />
    )
    expect(screen.getByTestId('chat-header').getAttribute('data-bridge')).toBe('no')
    fireEvent.drop(screen.getByTestId('unified-drop'), { dataTransfer: transfer('Files') })
    expect(dropLog.accepted).toEqual(['meta-composer'])
    const clearedBefore = dropLog.cleared.length
    view.rerender(
      <UnifiedChatPane
        companyId="outra-empresa"
        userId="user-1"
        group={{ ...group, companyId: 'outra-empresa' }}
        sendTarget={{ provider: 'meta', conversationId: 'meta-1', instanceId: 'meta-inst' }}
      />
    )
    expect(dropLog.cleared.length).toBe(clearedBefore + 1)
    expect(dropLog.cleared.at(-1)).toBe('meta-composer:meta-1')
  })
})

describe('áudio solto na Meta', () => {
  it('aceita somente o primeiro arquivo de áudio', () => {
    const audio = new File(['a'], 'a.mp3', { type: 'audio/mpeg' })
    const image = new File(['i'], 'i.png', { type: 'image/png' })
    const files = {
      item: (index: number) => (index === 0 ? audio : null),
    } as FileList
    expect(firstDroppedAudio(files)).toBe(audio)
    expect(firstDroppedAudio({ item: () => image } as FileList)).toBeNull()
    expect(firstDroppedAudio(null)).toBeNull()
  })
})
