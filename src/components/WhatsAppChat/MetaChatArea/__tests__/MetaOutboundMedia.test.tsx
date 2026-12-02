// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { MetaOutboundMediaComposer } from '../MetaOutboundMediaComposer'

const api = vi.hoisted(() => ({
  presignOutboundMedia: vi.fn(),
  uploadOutboundMediaGrant: vi.fn(),
  sendOutboundMedia: vi.fn(),
}))

vi.mock('../../../../services/metaWhatsAppApi', () => ({ metaWhatsAppApi: api }))

function Harness({ conversationId = 'conv-1' }: { conversationId?: string }) {
  const acceptRef = useRef<(file: File) => void>(() => {})
  const clearRef = useRef<() => void>(() => {})
  return (
    <MetaOutboundMediaComposer
      companyId="company-1"
      instanceId="instance-1"
      conversationId={conversationId}
      sessionAllowed
      onSent={() => {}}
      acceptRef={acceptRef}
      clearRef={clearRef}
    />
  )
}

describe('preview de mídia Meta', () => {
  it('não envia ao selecionar, cancela e descarta ao trocar a conversa', () => {
    const view = render(<Harness />)
    const file = new File([Uint8Array.from([0xff, 0xd8, 0xff])], 'foto.jpg', { type: 'image/jpeg' })
    fireEvent.change(screen.getByTestId('meta-media-input'), { target: { files: [file] } })
    expect(screen.getByTestId('meta-media-preview')).toBeTruthy()
    expect(api.presignOutboundMedia).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('meta-media-cancel'))
    expect(screen.queryByTestId('meta-media-preview')).toBeNull()
    fireEvent.change(screen.getByTestId('meta-media-input'), { target: { files: [file] } })
    view.rerender(<Harness conversationId="conv-2" />)
    expect(screen.queryByTestId('meta-media-preview')).toBeNull()
    fireEvent.change(screen.getByTestId('meta-media-input'), { target: { files: [new File(['x'], 'a.webp', { type: 'image/webp' })] } })
    expect(screen.getByTestId('meta-media-notice').textContent).toMatch(/JPEG, PNG, MP4/)
    expect(api.sendOutboundMedia).not.toHaveBeenCalled()
  })
})
