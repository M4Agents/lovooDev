import { createClient as createSupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'

const PUBLISHABLE_PREFIX = 'sb_publishable_'
const SECRET_PREFIX = 'sb_secret_'

function isNewApiKey(key: string | null): boolean {
  return !!key && (key.startsWith(PUBLISHABLE_PREFIX) || key.startsWith(SECRET_PREFIX))
}

function jwtRole(key: string): string | null {
  if (!key.startsWith('eyJ')) return null
  const segment = key.split('.')[1]
  if (!segment) return null
  try {
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/')
    const padding = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4))
    const payload = JSON.parse(atob(base64 + padding))
    return typeof payload.role === 'string' ? payload.role : null
  } catch {
    return null
  }
}

function isAdminCredential(key: string): boolean {
  return key.startsWith(SECRET_PREFIX) || jwtRole(key) === 'service_role'
}

function namedKey(raw: string | undefined, prefix: string): string | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { default?: unknown }
    const key = parsed.default
    if (typeof key === 'string' && key.startsWith(prefix)) return key
  } catch {
    return null
  }
  return null
}

export function edgeServiceKey(): string {
  return namedKey(Deno.env.get('SUPABASE_SECRET_KEYS'), SECRET_PREFIX)
    ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    ?? ''
}

export function edgePublishableKey(): string {
  const candidates = [
    namedKey(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS'), PUBLISHABLE_PREFIX),
    Deno.env.get('SUPABASE_ANON_KEY'),
    Deno.env.get('VITE_SUPABASE_ANON_KEY'),
  ]
  for (const candidate of candidates) {
    if (candidate && !isAdminCredential(candidate)) return candidate
  }
  return ''
}

export function supabaseKeyFetch(baseFetch?: typeof fetch): typeof fetch {
  const next = baseFetch ?? fetch
  return async (input, init) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    const apiKey = headers.get('apikey')
    const authorization = headers.get('authorization')
    if (apiKey && isNewApiKey(apiKey) && authorization === `Bearer ${apiKey}`) {
      headers.delete('authorization')
    }
    return next(input, { ...init, headers })
  }
}

export function createClient(url: string, key: string, options: Record<string, any> = {}) {
  const previous = options.global?.fetch
  return createSupabaseClient(url, key, {
    ...options,
    global: {
      ...options.global,
      fetch: supabaseKeyFetch(previous),
    },
  })
}
