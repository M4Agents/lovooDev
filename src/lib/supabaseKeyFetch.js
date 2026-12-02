const PUBLISHABLE_PREFIX = 'sb_publishable_'
const SECRET_PREFIX = 'sb_secret_'

export function isNewApiKey(key) {
  return typeof key === 'string' && (key.startsWith(PUBLISHABLE_PREFIX) || key.startsWith(SECRET_PREFIX))
}

export function jwtRole(key) {
  if (typeof key !== 'string' || !key.startsWith('eyJ')) return null
  const segment = key.split('.')[1]
  if (!segment) return null
  try {
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/')
    const padding = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4))
    const json = atob(base64 + padding)
    const payload = JSON.parse(json)
    return typeof payload.role === 'string' ? payload.role : null
  } catch {
    return null
  }
}

export function isAdminCredential(key) {
  return (typeof key === 'string' && key.startsWith(SECRET_PREFIX)) || jwtRole(key) === 'service_role'
}

export function assertBrowserSafeKey(key) {
  if (!key) return
  if (isAdminCredential(key)) {
    throw new Error('VITE_SUPABASE_ANON_KEY não pode ser credencial administrativa')
  }
}

function stripHeaders(source) {
  const headers = new Headers(source)
  const apiKey = headers.get('apikey')
  const authorization = headers.get('authorization')
  if (apiKey && isNewApiKey(apiKey) && authorization === `Bearer ${apiKey}`) {
    headers.delete('authorization')
  }
  return headers
}

export function supabaseKeyFetch(baseFetch) {
  const next = baseFetch || globalThis.fetch
  return async (input, init) => {
    const source = init?.headers
      ?? (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined)
    return next(input, { ...init, headers: stripHeaders(source) })
  }
}

export function withSupabaseKeyFetch(options = {}) {
  const previous = options.global?.fetch
  return {
    ...options,
    global: {
      ...options.global,
      fetch: supabaseKeyFetch(previous),
    },
  }
}
