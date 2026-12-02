import { beforeEach, describe, expect, it, vi } from 'vitest'

const URL = 'https://example.supabase.co'
const PUBLISHABLE = 'sb_publishable_fixture'

function fakeJwt(role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ role })}.sig`
}

function ok() {
  return new Response(JSON.stringify([{ success: true, event_id: 'e1', visit_id: 'v1' }]), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

async function call(file, key, query) {
  vi.resetModules()
  const fetchImpl = vi.fn(async () => ok())
  vi.stubGlobal('fetch', fetchImpl)
  process.env.SUPABASE_URL = URL
  process.env.VITE_SUPABASE_URL = URL
  process.env.SUPABASE_ANON_KEY = key
  process.env.VITE_SUPABASE_ANON_KEY = key
  const { default: handler } = await import(file)
  const res = { setHeader() {}, status() { return this }, send() {}, end() {}, json() {} }
  await handler({ method: 'GET', query }, res)
  expect(fetchImpl).toHaveBeenCalled()
  return new Headers(fetchImpl.mock.calls.at(-1)[1].headers)
}

describe('track e collect com chaves novas', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('mantém apikey e remove Bearer quando a chave é sb_', async () => {
    const event = await call('../../../api/track.js', PUBLISHABLE, {
      action: 'sync_event',
      visitor_id: '11111111-1111-4111-8111-111111111111',
      tracking_code: 'code-1',
      event_type: 'click',
    })
    expect(event.get('apikey')).toBe(PUBLISHABLE)
    expect(event.get('authorization')).toBeNull()

    const visit = await call('../../../api/collect.js', PUBLISHABLE, {
      tracking_code: 'code-1',
      visitor_id: '11111111-1111-4111-8111-111111111111',
      session_id: '22222222-2222-4222-8222-222222222222',
    })
    expect(visit.get('apikey')).toBe(PUBLISHABLE)
    expect(visit.get('authorization')).toBeNull()
  })

  it('preserva Bearer quando a chave ainda é um JWT legado', async () => {
    const legacy = fakeJwt('anon')
    const headers = await call('../../../api/collect.js', legacy, {
      action: 'event',
      tracking_code: 'code-1',
      visitor_id: '11111111-1111-4111-8111-111111111111',
      session_id: '22222222-2222-4222-8222-222222222222',
      event_type: 'click',
    })
    expect(headers.get('apikey')).toBe(legacy)
    expect(headers.get('authorization')).toBe(`Bearer ${legacy}`)
  })
})
