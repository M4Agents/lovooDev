import { isAdminCredential } from '../../src/lib/supabaseKeyFetch.js'

function required(name) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} ausente`)
  return value
}

export function publicSupabaseKey() {
  const key = required('VITE_SUPABASE_ANON_KEY')
  if (isAdminCredential(key)) {
    throw new Error('VITE_SUPABASE_ANON_KEY não pode ser credencial administrativa')
  }
  return key
}

export function serviceSupabaseKey() {
  return required('SUPABASE_SERVICE_ROLE_KEY')
}

export function supabaseUrl() {
  return required('VITE_SUPABASE_URL')
}
