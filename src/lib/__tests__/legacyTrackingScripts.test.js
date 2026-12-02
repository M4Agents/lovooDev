import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const root = join(import.meta.dirname, '../../../public')
const files = ['m4track.js', 'm4track-v2.js', 'm4track-v3.js', 'pixel.html']

function loadScript(name) {
  const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
  const images = []
  class Image {
    set src(value) { images.push(value) }
  }
  const window = {}
  const context = {
    window,
    document: { currentScript: { src: 'https://lovoo-dev.vercel.app/m4track.js' } },
    fetch: fetchImpl,
    Image,
    console,
    URL,
    URLSearchParams,
    setTimeout,
    setInterval,
    navigator: { userAgent: 'test' },
  }
  context.globalThis = context
  const fn = new Function(...Object.keys(context), `${readFileSync(join(root, name), 'utf8')}\nreturn window;`)
  const result = fn(...Object.values(context))
  return { api: result.LovooCRM, fetchImpl, images }
}

describe('tracking legado sem chave no navegador', () => {
  it('não referencia Supabase nem credencial', () => {
    const banned = /rest\/v1|apikey|sb_publishable_|sb_secret_|eyJ/
    for (const name of files) {
      expect(readFileSync(join(root, name), 'utf8')).not.toMatch(banned)
    }
  })

  it('envia visita ao webhook e evento ao track, sem company_id', async () => {
    const { api, fetchImpl, images } = loadScript('m4track.js')
    api.config.trackingCode = 'code-1'
    api.config.appBase = 'https://lovoo-dev.vercel.app'
    api.config.visitorId = '11111111-1111-4111-8111-111111111111'
    await api.syncSingleRecord('visitor', {
      tracking_code: 'code-1',
      session_id: '22222222-2222-4222-8222-222222222222',
      company_id: 'must-not-leave',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://lovoo-dev.vercel.app/api/webhook-visitor')
    expect(init.body).not.toContain('company_id')
    expect(init.body).toContain('code-1')
    expect(images).toEqual([])

    await api.syncSingleRecord('event', { visitor_id: api.config.visitorId, event_type: 'click' })
    expect(images[0]).toContain('/api/track?')
    expect(images[0]).toContain('action=sync_event')
    expect(images[0]).not.toContain('company_id')
  })
})
