import { describe, expect, it } from 'vitest'
import { normalizeReceivedTriggerConfig } from './normalizeReceivedTriggerConfig'

describe('normalizeReceivedTriggerConfig', () => {
  it('mantém gatilho sem canal como Uazapi e preserva palavra-chave', () => {
    const saved = normalizeReceivedTriggerConfig('message.received', {
      instanceId: 'uaz-1',
      comparisonType: 'contains',
      keyword: 'oi',
      keywords: ['oi'],
    })

    expect(saved.channel).toBeUndefined()
    expect(saved.instanceId).toBe('uaz-1')
    expect(saved.keyword).toBe('oi')
    expect(saved.keywords).toEqual(['oi'])
  })

  it('persiste API Oficial com a conexão escolhida', () => {
    const saved = normalizeReceivedTriggerConfig('message.received', {
      channel: 'meta',
      instanceId: '0471366b-e3ad-4289-9fe3-24d0b012efcd',
      instanceName: 'Valleron - Anuncios',
      keyword: 'quero',
      keywords: ['quero'],
      listenGroups: true,
    })

    expect(saved.channel).toBe('meta')
    expect(saved.instanceId).toBe('0471366b-e3ad-4289-9fe3-24d0b012efcd')
    expect(saved.keyword).toBe('quero')
    expect(saved.listenGroups).toBeUndefined()
  })

  it('não altera o contrato do Instagram', () => {
    const saved = normalizeReceivedTriggerConfig('message.received', {
      channel: 'instagram',
      connectionId: 'ig-1',
      keyword: 'oi',
    })

    expect(saved).toEqual({
      channel: 'instagram',
      connectionId: 'ig-1',
      keyword: 'oi',
    })
  })
})
