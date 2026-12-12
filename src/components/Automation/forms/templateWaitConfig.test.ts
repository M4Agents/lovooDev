import { describe, expect, it } from 'vitest'
import { templateNodePresentation, templateWaitProblems } from './templateWaitConfig'
import type { MetaWhatsAppTemplate } from '../../../types/meta-whatsapp'

const template = {
  id: '1',
  name: 'proposta',
  language: 'pt_BR',
  status: 'APPROVED',
  category: 'MARKETING',
  parameter_format: 'POSITIONAL',
  components: [
    { type: 'HEADER', format: 'IMAGE' },
    { type: 'BODY', text: 'Deseja receber nossa proposta?' },
  ],
  parameters: [],
  supported: true,
  unsupported_reason: null,
  header_media_format: 'IMAGE',
  buttons: [
    { index: 0, type: 'QUICK_REPLY', text: 'Tenho interesse' },
    { index: 1, type: 'QUICK_REPLY', text: 'Quero falar com consultor' },
    { index: 2, type: 'QUICK_REPLY', text: 'Não tenho interesse' },
    { index: 3, type: 'URL', text: 'Site', url_kind: 'dynamic' },
    { index: 4, type: 'PHONE_NUMBER', text: 'Ligar' },
    { index: 5, type: 'COPY_CODE' },
  ],
} as MetaWhatsAppTemplate

describe('ficha e saídas do template', () => {
  it('resume o template sem expor o código promocional', () => {
    const card = templateNodePresentation(template)
    expect(card.templateHeaderKind).toBe('image')
    expect(card.templateBodySummary).toBe('Deseja receber nossa proposta?')
    expect(card.templateQuickReplies).toHaveLength(3)
    expect(card.templateDynamicUrls).toEqual([{ index: 3 }])
    expect(card.templateHasCoupon).toBe(true)
    expect(card.templateButtons.find((button) => button.type === 'COPY_CODE')?.text).toBe('Copiar código')
    expect(JSON.stringify(card)).not.toContain('PROMO')
  })

  it('mantém a saída antiga como inválida quando o template muda', () => {
    const node = {
      id: 'node-1',
      data: {
        config: {
          provider: 'meta',
          messageType: 'template',
          awaitButtonReply: true,
          templateQuickReplies: [{ index: 0, text: 'Sim' }],
        },
      },
    }
    expect(templateWaitProblems([node], [
      { source: 'node-1', sourceHandle: 'button-0' },
      { source: 'node-1', sourceHandle: 'other' },
      { source: 'node-1', sourceHandle: 'timeout' },
    ])).toBeNull()
    expect(templateWaitProblems([node], [
      { source: 'node-1', sourceHandle: 'button-2' },
    ])).toMatch(/não correspondem/)
    expect(templateWaitProblems([{
      ...node,
      data: { config: { ...node.data.config, awaitButtonReply: false } },
    }], [
      { source: 'node-1', sourceHandle: 'button-0' },
    ])).toMatch(/espera desligada/)
  })

  it('não avalia saídas de mensagem da Uazapi', () => {
    expect(templateWaitProblems([{
      id: 'uaz',
      data: { config: { messageType: 'text', buttons: [{ text: 'Sim' }] } },
    }], [
      { source: 'uaz', sourceHandle: 'button-0' },
    ])).toBeNull()
  })
})
