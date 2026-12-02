export function isNewApiKey(key: unknown): boolean
export function jwtRole(key: unknown): string | null
export function isAdminCredential(key: unknown): boolean
export function assertBrowserSafeKey(key: unknown): void
export function supabaseKeyFetch(baseFetch?: typeof fetch): typeof fetch
export function withSupabaseKeyFetch<T extends { global?: { fetch?: typeof fetch } }>(options?: T): T
