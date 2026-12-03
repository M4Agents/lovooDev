// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { UnifiedGroup } from '../../../../services/chat/unifiedInbox'
import type { MetaChatConversation } from '../../../../types/meta-whatsapp'
import { listMetaOptimistic, resetMetaOptimisticForTests } from '../../../../services/chat/metaOptimisticSend'

const recorder = {
  isRecording: false,
  recordingSeconds: 0,
  audioBlobPreview: null as Blob | null,
  audioPreviewUrl: null as string | null,
  audioMimeType: null as string | null,
  previewDurationSeconds: 2,
  micError: null,
  recorderError: null,
  startRecording: vi.fn(async () => {}),
  stopRecording: vi.fn(),
  cancelRecording: vi.fn(),
  clearPreview: vi.fn(),
  adoptPreview: vi.fn(),
}

const api = vi.hoisted(() => {
  class MetaOutboundAudioSendError extends Error {
    status: number
    code: string
    constructor(status: number, code: string) {
      super(code)
      this.name = 'MetaOutboundAudioSendError'
      this.status = status
      this.code = code
    }
  }
  return {
    MetaOutboundAudioSendError,
    sendMessage: vi.fn(),
    sendTemplate: vi.fn(),
    importMedia: vi.fn(),
    sendAudio: vi.fn(),
    presignOutboundMedia: vi.fn(),
    uploadOutboundMediaGrant: vi.fn(),
    sendOutboundMedia: vi.fn(),
    getMessages: vi.fn(async () => []),
    resolveMedia: vi.fn(),
  }
})

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../../../../lib/supabase', () => {
  const channel = { on: () => channel, subscribe: () => channel }
  return { supabase: { channel: () => channel, removeChannel: vi.fn(), auth: { getSession: vi.fn() } } }
})
vi.mock('../../../../services/chat/chatApi', () => ({
  chatApi: { getRecentMessages: vi.fn(async () => []), getOlderMessages: vi.fn(async () => []) },
}))
vi.mock('../../../../hooks/chat/useMetaChatMessages', () => ({
  useMetaChatMessages: () => ({
    messages: [],
    customerServiceWindow: { state: 'open', expiresAt: '2099-01-01T00:00:00.000Z' },
    windowConfirmed: true,
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}))
vi.mock('../../../../hooks/useAudioRecorder', () => ({ useAudioRecorder: () => recorder }))
vi.mock('../../../../utils/metaAudioRecorderDiagnostic', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../utils/metaAudioRecorderDiagnostic')>()
  return { ...actual, selectSupportedMp4MimeType: () => 'audio/mp4;codecs=mp4a.40.2' }
})
vi.mock('../../../../utils/metaOutboundAudioRemux', () => ({
  remuxMetaOutboundAudioToProgressiveMp4: async (bytes: Uint8Array) => ({ ok: true as const, bytes }),
}))
vi.mock('../../../../utils/metaOutboundAudioSend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../utils/metaOutboundAudioSend')>()
  return {
    ...actual,
    validateOutboundAudioBytesForSend: () => ({ ok: true, code: null }),
    mintOutboundAudioOperationId: () => 'a0b1c2d3-e4f5-4a67-8b90-123456789abc',
  }
})
vi.mock('../../../../services/metaWhatsAppApi', () => ({
  metaWhatsAppApi: api,
  MetaOutboundAudioSendError: api.MetaOutboundAudioSendError,
}))
vi.mock('../MetaTemplatePicker', () => ({
  MetaTemplatePicker: ({ open, onSend, sending }: {
    open: boolean
    onSend: (template: unknown, values: unknown) => void
    sending: boolean
  }) => (
    open ? (
      <div data-testid="template-picker-mock">
        <button type="button" disabled={sending} onClick={() => onSend(
          {
            id: 'tpl', name: 'hello_world', language: 'pt_BR', status: 'APPROVED', category: 'UTILITY',
            parameter_format: 'POSITIONAL', components: [], parameters: [], supported: true,
            unsupported_reason: null, header_media_format: null, buttons: [],
          },
          { body: { '1': 'Ana' } },
        )}>Enviar template mock</button>
      </div>
    ) : null
  ),
}))

import { MetaChatArea } from '../MetaChatArea'
import { UnifiedHistory } from '../../UnifiedHistory/UnifiedHistory'

const companyId = 'company-handoff'
const conversationId = 'conversation-handoff'
const instanceId = 'instance-handoff'
const conversation: MetaChatConversation = {
  id: conversationId,
  instance_id: instanceId,
  wa_id: '5511999990001',
  contact_name: 'Contato',
  profile_picture_url: null,
  status: 'active',
  unread_count: 0,
  last_message_at: '2026-12-03T12:00:00.000Z',
  last_message_preview: '',
  created_at: '2026-12-03T12:00:00.000Z',
  updated_at: '2026-12-03T12:00:00.000Z',
  lead_id: null,
}
const group: UnifiedGroup = {
  key: 'lead:company-handoff:1',
  companyId,
  leadId: 1,
  title: 'Contato',
  phone: '5511999990000',
  preview: '',
  activityAt: '2026-12-03T12:00:00.000Z',
  unreadCount: 0,
  providers: ['meta'],
  conversations: [
    { provider: 'meta', id: conversationId, companyId, instanceId, leadId: 1, contactPhone: '5511999990000', unreadCount: 0 },
  ],
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  let reject: (reason?: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function mount() {
  return render(
    <>
      <UnifiedHistory companyId={companyId} userId="user-1" group={group} />
      <MetaChatArea companyId={companyId} conversationId={conversationId} conversation={conversation} composerOnly />
    </>,
  )
}

describe('compositor Meta libera antes do HTTP', () => {
  beforeEach(() => {
    if (typeof Blob !== 'undefined' && typeof Blob.prototype.arrayBuffer !== 'function') {
      Blob.prototype.arrayBuffer = function arrayBuffer() {
        return Promise.resolve(new Uint8Array([1, 2, 3, 4]).buffer)
      }
    }
  })

  afterEach(() => {
    resetMetaOptimisticForTests()
    recorder.audioBlobPreview = null
    recorder.audioPreviewUrl = null
    api.sendMessage.mockReset()
    api.sendTemplate.mockReset()
    api.sendAudio.mockReset()
    api.presignOutboundMedia.mockReset()
    api.uploadOutboundMediaGrant.mockReset()
    api.sendOutboundMedia.mockReset()
  })

  it('fecha prévia e modal antes da resposta e preserva o rascunho seguinte', async () => {
    const text = deferred<{ ok: true; message_id: string }>()
    const media = deferred<{ alreadyStored: boolean; upload: null }>()
    const audio = deferred<{ ok: true }>()
    const template = deferred<{ ok: true; message_id: string }>()
    api.sendMessage.mockImplementation(() => text.promise)
    api.presignOutboundMedia.mockImplementation(() => media.promise)
    api.sendOutboundMedia.mockResolvedValue({ ok: true })
    api.sendAudio.mockImplementation(() => audio.promise)
    api.sendTemplate.mockImplementation(() => template.promise)
    const view = mount()

    const field = document.querySelector('textarea') as HTMLTextAreaElement
    fireEvent.change(field, { target: { value: 'texto imediato' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    expect(await screen.findByText('texto imediato')).toBeTruthy()
    expect(document.querySelector('[data-optimistic="sending"]')).toBeTruthy()
    expect(field.value).toBe('')
    expect(field.disabled).toBe(false)
    fireEvent.change(field, { target: { value: 'rascunho seguinte' } })

    const pdf = new File([Uint8Array.from([0x25, 0x50, 0x44, 0x46])], 'contrato.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByTestId('meta-media-input'), { target: { files: [pdf] } })
    fireEvent.click(screen.getByTestId('meta-media-confirm'))
    expect(screen.queryByTestId('meta-media-preview')).toBeNull()
    expect((screen.getByTestId('meta-media-attach') as HTMLButtonElement).disabled).toBe(false)
    expect(await screen.findByText('contrato.pdf')).toBeTruthy()
    expect(api.presignOutboundMedia).not.toHaveBeenCalled()

    const next = new File([Uint8Array.from([0xff, 0xd8, 0xff])], 'nova.jpg', { type: 'image/jpeg' })
    fireEvent.change(screen.getByTestId('meta-media-input'), { target: { files: [next] } })
    expect(screen.getByTestId('meta-media-preview').textContent).toContain('nova.jpg')
    await act(async () => { text.resolve({ ok: true, message_id: 'wamid.texto' }) })
    expect(api.presignOutboundMedia.mock.calls[0][0].filename).toBe('contrato.pdf')
    expect(api.presignOutboundMedia.mock.calls[0][0].mimeType).toBe('application/pdf')

    recorder.audioBlobPreview = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/mp4' })
    recorder.audioPreviewUrl = 'blob:audio-1'
    view.rerender(
      <>
        <UnifiedHistory companyId={companyId} userId="user-1" group={group} />
        <MetaChatArea companyId={companyId} conversationId={conversationId} conversation={conversation} composerOnly />
      </>,
    )
    const sendAudioButton = await screen.findByRole('button', { name: 'Enviar áudio' })
    await act(async () => { fireEvent.click(sendAudioButton) })
    expect(screen.queryByTestId('meta-outbound-audio-preview')).toBeNull()
    expect((screen.getByTestId('meta-outbound-audio-mic') as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByLabelText('message.a11y.audioPlayer')).toBeTruthy()
    await act(async () => { media.reject(new Error('upload_failed')) })
    expect(api.sendAudio).toHaveBeenCalledTimes(1)
    expect(api.sendAudio.mock.calls[0][0].operationId).toBe('a0b1c2d3-e4f5-4a67-8b90-123456789abc')

    recorder.audioBlobPreview = new Blob([new Uint8Array([5, 6, 7, 8])], { type: 'audio/mp4' })
    recorder.audioPreviewUrl = 'blob:audio-2'
    view.rerender(
      <>
        <UnifiedHistory companyId={companyId} userId="user-1" group={group} />
        <MetaChatArea companyId={companyId} conversationId={conversationId} conversation={conversation} composerOnly />
      </>,
    )
    expect(await screen.findByTestId('meta-outbound-audio-preview')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Template' }))
    fireEvent.click(screen.getByText('Enviar template mock'))
    expect(screen.queryByTestId('template-picker-mock')).toBeNull()
    expect((screen.getByRole('button', { name: 'Template' }) as HTMLButtonElement).disabled).toBe(false)
    expect(await screen.findByText('hello_world')).toBeTruthy()
    expect(api.sendTemplate).not.toHaveBeenCalled()

    expect(screen.getByTestId('meta-media-preview').textContent).toContain('nova.jpg')
    expect(screen.queryAllByText('contrato.pdf')).toHaveLength(1)
    expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('rascunho seguinte')
    expect(screen.getByTestId('meta-outbound-audio-preview')).toBeTruthy()
    expect(listMetaOptimistic(companyId, [conversationId]).filter((item) => item.kind === 'document')).toHaveLength(1)

    await act(async () => { audio.reject(new api.MetaOutboundAudioSendError(0, 'network_error')) })
    expect(api.sendTemplate).toHaveBeenCalledTimes(1)
    expect(api.sendTemplate.mock.calls[0][5]).toEqual({ body: { '1': 'Ana' } })
    await act(async () => { template.resolve({ ok: true, message_id: 'wamid.template' }) })
    expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('rascunho seguinte')
    expect(screen.getByTestId('meta-media-preview').textContent).toContain('nova.jpg')
    expect(screen.getByTestId('meta-outbound-audio-preview')).toBeTruthy()
    expect(screen.queryByTestId('template-picker-mock')).toBeNull()
    expect(screen.getAllByText('texto imediato')).toHaveLength(1)
  })
})
