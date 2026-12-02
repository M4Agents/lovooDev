import { createClient as rawCreateClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createClient } from '../../../api/lib/supabaseClient.js'
import {
  assertBrowserSafeKey,
  isAdminCredential,
  supabaseKeyFetch,
  withSupabaseKeyFetch,
} from '../supabaseKeyFetch.js'

const URL = 'http://example.test'
const PUBLISHABLE = 'sb_publishable_fixture'
const SECRET = 'sb_secret_fixture'
const USER_JWT = 'header.user-jwt-fixture.sig'
const CUSTOM_SECRET = 'timeout-function-secret-fixture'

function fakeJwt(role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ role })}.sig`
}

function jsonResponse() {
  return new Response(JSON.stringify([]), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

async function capture(clientFactory, fetchImpl) {
  const client = clientFactory(fetchImpl)
  await client.from('companies').select('id').limit(0)
  const init = fetchImpl.mock.calls[0][1]
  return new Headers(init.headers)
}

describe('compatibilidade das chaves sb_', () => {
  it('o cliente instalado envia a chave nova em Authorization e apikey', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse())
    const headers = await capture(
      (fetch) => rawCreateClient(URL, SECRET, {
        global: { fetch },
        auth: { persistSession: false, autoRefreshToken: false },
      }),
      fetchImpl,
    )
    expect(headers.get('apikey')).toBe(SECRET)
    expect(headers.get('authorization')).toBe(`Bearer ${SECRET}`)
  })

  it('remove Authorization só quando ele repete a chave sb_', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse())
    const headers = await capture(
      (fetch) => createClient(URL, SECRET, {
        global: { fetch },
        auth: { persistSession: false, autoRefreshToken: false },
      }),
      fetchImpl,
    )
    expect(headers.get('apikey')).toBe(SECRET)
    expect(headers.get('authorization')).toBeNull()
  })

  it('preserva o JWT do usuário e um Authorization próprio', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse())
    const headers = await capture(
      (fetch) => createClient(URL, PUBLISHABLE, {
        global: {
          fetch,
          headers: { Authorization: `Bearer ${USER_JWT}` },
        },
        auth: { persistSession: false, autoRefreshToken: false },
      }),
      fetchImpl,
    )
    expect(headers.get('apikey')).toBe(PUBLISHABLE)
    expect(headers.get('authorization')).toBe(`Bearer ${USER_JWT}`)

    const customFetch = vi.fn(async () => jsonResponse())
    const custom = supabaseKeyFetch(customFetch)
    await custom('http://example.test/rest/v1/companies', {
      headers: {
        apikey: SECRET,
        Authorization: `Bearer ${CUSTOM_SECRET}`,
      },
    })
    const customHeaders = new Headers(customFetch.mock.calls[0][1].headers)
    expect(customHeaders.get('authorization')).toBe(`Bearer ${CUSTOM_SECRET}`)
    expect(customHeaders.get('apikey')).toBe(SECRET)
  })

  it('mantém o Bearer quando a chave ainda é um JWT legado', async () => {
    const legacy = fakeJwt('anon')
    const fetchImpl = vi.fn(async () => jsonResponse())
    const headers = await capture(
      (fetch) => createClient(URL, legacy, {
        global: { fetch },
        auth: { persistSession: false, autoRefreshToken: false },
      }),
      fetchImpl,
    )
    expect(headers.get('apikey')).toBe(legacy)
    expect(headers.get('authorization')).toBe(`Bearer ${legacy}`)
  })

  it('encadeia um fetch já configurado pelo chamador', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse())
    const options = withSupabaseKeyFetch({
      global: { fetch: fetchImpl, headers: { 'x-test': '1' } },
      auth: { persistSession: false },
    })
    expect(options.global.headers['x-test']).toBe('1')
    expect(options.auth.persistSession).toBe(false)
    expect(options.global.fetch).not.toBe(fetchImpl)
  })

  it('não altera o access token do Realtime, que não passa pelo fetch', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse())
    const raw = rawCreateClient(URL, PUBLISHABLE, {
      global: { fetch: fetchImpl },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const wrapped = createClient(URL, PUBLISHABLE, {
      global: { fetch: fetchImpl },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    expect(wrapped.realtime.apiKey).toBe(PUBLISHABLE)
    expect(wrapped.realtime.endpointURL()).toContain('apikey=sb_publishable_fixture')
    expect(await wrapped.realtime.accessToken()).toBe(await raw.realtime.accessToken())
    expect(await wrapped.realtime.accessToken()).toBe(PUBLISHABLE)
    raw.auth.getSession = async () => ({ data: { session: { access_token: USER_JWT } }, error: null })
    wrapped.auth.getSession = async () => ({ data: { session: { access_token: USER_JWT } }, error: null })
    expect(await wrapped.realtime.accessToken()).toBe(USER_JWT)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('recusa credencial administrativa no cliente público', () => {
    expect(isAdminCredential(SECRET)).toBe(true)
    expect(isAdminCredential(fakeJwt('service_role'))).toBe(true)
    expect(isAdminCredential(PUBLISHABLE)).toBe(false)
    expect(isAdminCredential(fakeJwt('anon'))).toBe(false)
    expect(() => assertBrowserSafeKey(SECRET)).toThrow(/administrativa/)
    expect(() => assertBrowserSafeKey(fakeJwt('service_role'))).toThrow(/administrativa/)
    expect(() => assertBrowserSafeKey(PUBLISHABLE)).not.toThrow()
    expect(() => assertBrowserSafeKey(undefined)).not.toThrow()
  })

  it('não deixa JWT embutido no código de produção', () => {
    const root = join(import.meta.dirname, '../../..')
    const jwt = /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/
    const skip = new Set(['node_modules', '.git', 'dist', '__tests__'])
    const hits = []
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        if (skip.has(name) || name.includes('.test.') || name.includes('.spec.')) continue
        const path = join(dir, name)
        if (statSync(path).isDirectory()) {
          walk(path)
          continue
        }
        if (!/\.(js|ts|tsx|mjs|cjs|html)$/.test(name)) continue
        const lines = readFileSync(path, 'utf8').split('\n')
        lines.forEach((line, index) => {
          if (jwt.test(line)) hits.push(`${relative(root, path)}:${index + 1}`)
        })
      }
    }
    walk(root)
    expect(hits).toEqual([])
  })
})
