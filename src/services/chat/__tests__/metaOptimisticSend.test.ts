import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  beginMetaOptimistic,
  claimMetaRealtime,
  classifyMetaSendFailure,
  enqueueMetaSend,
  listMetaOptimistic,
  preferChatStatus,
  reconcileMetaHistory,
  resetMetaOptimisticForTests,
  settleMetaOptimistic,
} from '../metaOptimisticSend'

const companyId = 'company-1'
const conversationId = 'conversation-1'
const instanceId = 'instance-1'

function row(id: string, body: string, messageType = 'text', at = Date.now()) {
  return {
    id,
    instanceId,
    direction: 'outbound' as const,
    messageType,
    body,
    at,
    hasMedia: messageType !== 'text' && messageType !== 'template',
  }
}

describe('envio otimista Meta', () => {
  afterEach(() => {
    resetMetaOptimisticForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('cria um id local por operação e isola empresa, conversa e destino', () => {
    const first = beginMetaOptimistic({ companyId, conversationId, instanceId, kind: 'text', content: 'um' })
    const second = beginMetaOptimistic({ companyId, conversationId, instanceId: 'instance-2', kind: 'text', content: 'dois' })
    expect(first.localId).not.toBe(second.localId)
    expect(listMetaOptimistic(companyId, [conversationId]).map((item) => item.content)).toEqual(['um', 'dois'])
    expect(listMetaOptimistic('company-2', [conversationId])).toEqual([])
    expect(listMetaOptimistic(companyId, ['conversation-2'])).toEqual([])
    expect(second.sequence).toBeGreaterThan(first.sequence)
  })

  it('mantém a operação depois da troca de conversa e executa a fila em ordem', async () => {
    const started: string[] = []
    let releaseFirst: (() => void) | undefined
    const first = enqueueMetaSend(companyId, conversationId, instanceId, () => new Promise((resolve) => {
      started.push('primeira')
      releaseFirst = () => resolve(undefined)
    }))
    const second = enqueueMetaSend(companyId, conversationId, instanceId, async () => {
      started.push('segunda')
    })
    expect(started).toEqual(['primeira'])
    releaseFirst?.()
    await first
    await second
    expect(started).toEqual(['primeira', 'segunda'])
    beginMetaOptimistic({ companyId, conversationId, instanceId, kind: 'audio', content: '' })
    expect(listMetaOptimistic(companyId, [conversationId])).toHaveLength(1)
  })

  it('reconcilia o wamid vindo antes ou depois do HTTP sem duplicar', () => {
    const early = beginMetaOptimistic({ companyId, conversationId, instanceId, kind: 'text', content: 'cedo' })
    claimMetaRealtime({
      ...row('row-cedo', 'cedo'),
      wamid: 'wamid.cedo',
      companyId,
      conversationId,
    })
    expect(early.historyId).toBe('row-cedo')
    expect(early.provisional).toBe(true)
    settleMetaOptimistic(early.localId, { ok: true, wamid: 'wamid.cedo' })
    reconcileMetaHistory(companyId, conversationId, [row('row-cedo', 'cedo')])
    expect(listMetaOptimistic(companyId, [conversationId])).toEqual([])

    const late = beginMetaOptimistic({ companyId, conversationId, instanceId, kind: 'text', content: 'tarde' })
    settleMetaOptimistic(late.localId, { ok: true, wamid: 'wamid.tarde' })
    claimMetaRealtime({
      ...row('row-tarde', 'tarde'),
      wamid: 'wamid.tarde',
      companyId,
      conversationId,
    })
    reconcileMetaHistory(companyId, conversationId, [row('row-tarde', 'tarde')])
    expect(listMetaOptimistic(companyId, [conversationId])).toEqual([])
  })

  it('corrige vínculo provisório quando o wamid definitivo é outro', () => {
    const item = beginMetaOptimistic({ companyId, conversationId, instanceId, kind: 'text', content: 'oi' })
    claimMetaRealtime({
      ...row('row-1', 'oi'),
      wamid: 'wamid.provisorio',
      companyId,
      conversationId,
    })
    settleMetaOptimistic(item.localId, { ok: true, wamid: 'wamid.definitivo' })
    expect(item.historyId).toBeNull()
    claimMetaRealtime({
      ...row('row-2', 'oi'),
      wamid: 'wamid.definitivo',
      companyId,
      conversationId,
    })
    expect(item.historyId).toBe('row-2')
  })

  it('casa texto, mídia e template pela linha real e preserva status confirmado', () => {
    const text = beginMetaOptimistic({ companyId, conversationId, instanceId, kind: 'text', content: 'ola' })
    const image = beginMetaOptimistic({ companyId, conversationId, instanceId, kind: 'image', content: '' })
    const template = beginMetaOptimistic({ companyId, conversationId, instanceId, kind: 'template', content: 'boas_vindas' })
    settleMetaOptimistic(text.localId, { ok: true, wamid: null })
    settleMetaOptimistic(image.localId, { ok: true, wamid: null })
    settleMetaOptimistic(template.localId, { ok: true, wamid: null })
    reconcileMetaHistory(companyId, conversationId, [
      row('text-1', 'ola'),
      row('image-1', '', 'image'),
      row('template-1', 'Olá, João', 'template'),
    ])
    expect(listMetaOptimistic(companyId, [conversationId])).toEqual([])
    expect(preferChatStatus('read', 'sent')).toBe('read')
    expect(preferChatStatus('sent', 'failed')).toBe('failed')
    expect(preferChatStatus('failed', 'delivered')).toBe('delivered')
  })

  it('diferencia falha confirmada de resultado incerto e não reenvia', () => {
    expect(classifyMetaSendFailure('provider_error').phase).toBe('failed')
    expect(classifyMetaSendFailure('send_persistence_failed').phase).toBe('uncertain')
    expect(classifyMetaSendFailure('provider_unavailable').phase).toBe('uncertain')
    const item = beginMetaOptimistic({ companyId, conversationId, instanceId, kind: 'document', content: '' })
    settleMetaOptimistic(item.localId, { ok: false, ...classifyMetaSendFailure('send_persistence_failed') })
    expect(item.phase).toBe('uncertain')
    expect(listMetaOptimistic(companyId, [conversationId])).toHaveLength(1)
  })

  it('libera a prévia local quando a mídia definitiva chega', () => {
    const revoke = vi.fn()
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:local', revokeObjectURL: revoke })
    const item = beginMetaOptimistic({
      companyId,
      conversationId,
      instanceId,
      kind: 'video',
      content: '',
      previewUrl: 'blob:local',
    })
    settleMetaOptimistic(item.localId, { ok: true, wamid: null })
    reconcileMetaHistory(companyId, conversationId, [row('video-1', '', 'video')])
    expect(revoke).toHaveBeenCalledWith('blob:local')
  })
})
