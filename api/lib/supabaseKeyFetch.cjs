const PUBLISHABLE_PREFIX = 'sb_publishable_'
const SECRET_PREFIX = 'sb_secret_'

function isNewApiKey(key) {
  return typeof key === 'string' && (key.startsWith(PUBLISHABLE_PREFIX) || key.startsWith(SECRET_PREFIX))
}

function jwtRole(key) {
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

function isAdminCredential(key) {
  return (typeof key === 'string' && key.startsWith(SECRET_PREFIX)) || jwtRole(key) === 'service_role'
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

function supabaseKeyFetch(baseFetch) {
  const next = baseFetch || globalThis.fetch
  return async (input, init) => {
    const source = init?.headers
      ?? (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined)
    return next(input, { ...init, headers: stripHeaders(source) })
  }
}

function withSupabaseKeyFetch(options = {}) {
  const previous = options.global && options.global.fetch
  return {
    ...options,
    global: {
      ...(options.global || {}),
      fetch: supabaseKeyFetch(previous),
    },
  }
}

function required(name) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} ausente`)
  return value
}

function publicSupabaseKey() {
  const key = required('VITE_SUPABASE_ANON_KEY')
  if (isAdminCredential(key)) {
    throw new Error('VITE_SUPABASE_ANON_KEY não pode ser credencial administrativa')
  }
  return key
}

function serviceSupabaseKey() {
  return required('SUPABASE_SERVICE_ROLE_KEY')
}

module.exports = {
  isNewApiKey,
  isAdminCredential,
  withSupabaseKeyFetch,
  publicSupabaseKey,
  serviceSupabaseKey,
}
