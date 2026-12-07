import { describe, expect, it } from 'vitest'
import { metaDeliveryMark, metaDeliveryState, preferMetaDelivery } from '../metaDeliveryStatus'

describe('status Meta do histórico unificado', () => {
  it('representa os seis estados sem inferir entrega ou leitura', () => {
    expect(metaDeliveryMark('pending')).toMatchObject({ ticks: 0, tone: 'clock', label: 'Aguardando envio' })
    expect(metaDeliveryMark('accepted')).toMatchObject({ ticks: 0, tone: 'clock', label: 'Mensagem aceita pela Meta' })
    expect(metaDeliveryMark('sent')).toMatchObject({ ticks: 1, tone: 'gray' })
    expect(metaDeliveryMark('delivered')).toMatchObject({ ticks: 2, tone: 'gray' })
    expect(metaDeliveryMark('read')).toMatchObject({ ticks: 2, tone: 'blue' })
    expect(metaDeliveryMark('failed')).toMatchObject({ ticks: 0, tone: 'failed' })
    expect(metaDeliveryState(null)).toBe('pending')
    expect(metaDeliveryState('accepted')).toBe('accepted')
  })

  it('não regride um status confirmado pela Meta', () => {
    expect(preferMetaDelivery('delivered', 'accepted')).toBe('delivered')
    expect(preferMetaDelivery('accepted', 'sent')).toBe('sent')
    expect(preferMetaDelivery('sent', 'read')).toBe('read')
  })
})
