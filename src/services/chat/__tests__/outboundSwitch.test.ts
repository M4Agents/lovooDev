import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolveOutboundAction } from '../outboundSwitch'

describe('resolveOutboundAction', () => {
  it('mantém a RPC atual apenas em Uazapi para Uazapi', () => {
    expect(resolveOutboundAction('uazapi', 'uazapi', true)).toBe('uazapi_rpc')
    expect(resolveOutboundAction('uazapi', 'uazapi', false)).toBe('ignore')
  })

  it('encaminha Meta e trocas entre provedores para a conversa destino', () => {
    expect(resolveOutboundAction('uazapi', 'meta', true)).toBe('ensure')
    expect(resolveOutboundAction('meta', 'uazapi', false)).toBe('ensure')
    expect(resolveOutboundAction('meta', 'meta', false)).toBe('ensure')
  })
})

describe('migration ensure_cross_provider_conversation', () => {
  const sql = readFileSync(
    new URL('../../../../supabase/migrations/20261130120000_ensure_cross_provider_conversation.sql', import.meta.url),
    'utf8',
  )

  it('não move a troca Uazapi nem altera o responsável do lead', () => {
    expect(sql).toContain("p_source_provider = 'uazapi' AND p_target_provider = 'uazapi'")
    expect(sql).not.toContain('change_conversation_instance')
    expect(sql).not.toContain('responsible_user_id')
    expect(sql).toContain("'conflict'")
    expect(sql).toContain("v_matches > 1")
    expect(sql).not.toContain('ORDER BY mc.updated_at')
    expect(sql).not.toContain('ORDER BY cc.updated_at')
    expect(sql).not.toContain('companies.user_id')
    expect(sql).toContain('list_unified_inbox_page')
    expect(sql).toContain('FROM PUBLIC, anon, service_role')
    expect(sql).toContain("p_filter IS NULL")
  })
})
