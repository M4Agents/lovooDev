import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { withSupabaseKeyFetch } from '../../src/lib/supabaseKeyFetch.js'

export function createClient(url, key, options) {
  return createSupabaseClient(url, key, withSupabaseKeyFetch(options))
}
