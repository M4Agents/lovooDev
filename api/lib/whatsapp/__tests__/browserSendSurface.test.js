import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('superfície do navegador sem credencial de provedor', () => {
  it('o chat autenticado não lê a credencial nem chama a Uazapi', () => {
    const chatApi = readFileSync(new URL('../../../../src/services/chat/chatApi.ts', import.meta.url), 'utf8')
    const hook = readFileSync(new URL('../../../../src/hooks/useWhatsAppInstances.ts', import.meta.url), 'utf8')
    const hook100 = readFileSync(new URL('../../../../src/hooks/useWhatsAppInstances_webhook100.ts', import.meta.url), 'utf8')

    expect(chatApi).not.toContain('provider_token')
    expect(chatApi).not.toContain('lovoo.uazapi.com')
    expect(chatApi).toContain("Authorization: `Bearer ${accessToken}`")
    expect(chatApi).toContain("'/api/uazapi-send-message'")
    expect(hook).not.toContain('provider_token')
    expect(hook).not.toContain(".select('*')")
    expect(hook).not.toContain('qr_code')
    expect(hook).toContain('requestWhatsAppQrSession')
    expect(hook).toContain('get_whatsapp_life_qrcode_rpc')
    expect(hook100).not.toContain('provider_token')
    expect(hook100).not.toContain(".select('*')")
    expect(hook100).not.toContain('qr_code')
    expect(hook100).toContain('requestWhatsAppQrSession')
    expect(hook).toContain('available_to_all')
  })
})
