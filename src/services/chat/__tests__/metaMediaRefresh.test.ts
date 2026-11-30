import { describe, expect, it } from 'vitest'
import { applyResolvedMediaUrls, pendingMetaMessageIds } from '../metaMediaRefresh'

describe('renovação da mídia Meta', () => {
  const messages = [
    { id: 'img', media: { type: 'image', url: null } },
    { id: 'aud', media: { type: 'audio', url: 'https://signed.example/old' } },
    { id: 'doc', media: { type: 'document', url: null } },
  ]

  it('pede imagem, áudio e documento sem URL e preserva o áudio já em reprodução', () => {
    expect(pendingMetaMessageIds(messages)).toEqual(['img', 'doc'])
    const filled = applyResolvedMediaUrls(messages, {
      img: 'https://signed.example/img',
      aud: 'https://signed.example/new',
      doc: 'https://signed.example/doc',
    }, 'fill')
    expect(filled[0].media?.url).toBe('https://signed.example/img')
    expect(filled[1].media?.url).toBe('https://signed.example/old')
    const renewed = applyResolvedMediaUrls(filled, {
      img: 'https://signed.example/img-2',
      aud: 'https://signed.example/aud-2',
    }, 'renew')
    expect(renewed[0].media?.url).toBe('https://signed.example/img-2')
    expect(renewed[1].media?.url).toBe('https://signed.example/old')
  })
})
