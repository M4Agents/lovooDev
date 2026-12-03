import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decideMetaProactiveConsent } from '../leadWhatsAppConsent.js'
import { ensureMetaOutboundConversation, normalizeLeadPhone } from '../ensureMetaOutboundConversation.js'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const INSTANCE = '33333333-3333-4333-8333-333333333333'

function db(state) {
  return {
    from(table) {
      const filters = []
      const builder = {
        select: () => builder,
        eq: (column, value) => { filters.push([column, value]); return builder },
        neq: (column, value) => { filters.push([column, value]); return builder },
        or: () => builder,
        is: (column, value) => { filters.push([column, value]); return builder },
        limit: () => builder,
        maybeSingle: async () => {
          if (table === 'leads' && filters.some(([column]) => column === 'id')) {
            return { data: state.lead, error: null }
          }
          if (table === 'leads') {
            return { data: state.other ? [{ id: 9 }] : [], error: null }
          }
          if (table === 'meta_conversations' && state.inserting) {
            state.inserting = false
            state.rows.push(state.inserted)
            return { data: state.inserted, error: state.insertError ?? null }
          }
          const row = state.rows.find((item) => item.wa_id === filters.find(([column]) => column === 'wa_id')?.[1])
          return { data: row ?? null, error: null }
        },
        insert: (payload) => {
          state.inserting = true
          state.inserted = { id: 'conv-new', ...payload }
          if (state.duplicate) {
            state.insertError = { code: '23505' }
            state.rows.push({ id: 'conv-raced', ...payload })
          }
          return builder
        },
        update: () => builder,
        then: (ok, fail) => Promise.resolve({ data: state.other ? [{ id: 9 }] : [], error: null }).then(ok, fail),
      }
      return builder
    },
  }
}

describe('primeiro contato Meta', () => {
  it('normaliza o telefone e recusa valor inválido', () => {
    expect(normalizeLeadPhone('+55 (11) 99999-9999', null)).toBe('5511999999999')
    expect(normalizeLeadPhone('abc', null)).toBeNull()
  })

  it('libera sem registro e bloqueia opt-out vigente do telefone', () => {
    const phone = '5511999999999'
    const granted = { lead_id: 10, phone_digits: phone, status: 'granted', granted_at: '2026-03-01T00:00:00.000Z' }
    expect(decideMetaProactiveConsent({ leadId: 10, phone, rows: [granted] }).ok).toBe(true)
    expect(decideMetaProactiveConsent({ leadId: 10, phone, rows: [] }).ok).toBe(true)
    expect(decideMetaProactiveConsent({
      leadId: 10,
      phone,
      rows: [{ ...granted, status: 'revoked', revoked_at: '2026-03-02T00:00:00.000Z' }],
    }).ok).toBe(false)
    expect(decideMetaProactiveConsent({ leadId: 11, phone, rows: [granted] }).ok).toBe(true)
    expect(decideMetaProactiveConsent({
      leadId: 10,
      phone,
      rows: [
        { ...granted, status: 'revoked', revoked_at: '2026-03-02T00:00:00.000Z' },
        { ...granted, granted_at: '2026-03-03T00:00:00.000Z' },
      ],
    }).ok).toBe(true)
    expect(decideMetaProactiveConsent({
      leadId: 10,
      phone,
      rows: [{ lead_id: 11, phone_digits: phone, status: 'revoked', revoked_at: '2026-03-04T00:00:00.000Z', granted_at: null }],
    }).ok).toBe(false)
    expect(decideMetaProactiveConsent({
      leadId: 10,
      phone,
      rows: [
        granted,
        { lead_id: 11, phone_digits: phone, status: 'revoked', granted_at: granted.granted_at, revoked_at: granted.granted_at },
      ],
    }).ok).toBe(false)
  })

  it('isola a API Oficial e não altera a Uazapi', () => {
    const sql = readFileSync(new URL('../../../../supabase/migrations/20261203190000_lead_whatsapp_consents.sql', import.meta.url), 'utf8')
    const uazapi = readFileSync(new URL('../../automation/whatsappSender.js', import.meta.url), 'utf8')
    const executor = readFileSync(new URL('../../automation/executor.js', import.meta.url), 'utf8')
    expect(sql).toContain('auth_user_can_manage_meta_whatsapp_consent')
    expect(sql).toContain('FORCE ROW LEVEL SECURITY')
    expect(sql).not.toMatch(/FOR DELETE/)
    expect(sql).toContain('REVOKE ALL ON TABLE public.lead_whatsapp_consents FROM PUBLIC, anon, authenticated')
    expect(sql).toContain('ON DELETE SET NULL')
    expect(sql).toContain('whatsapp_consent_delete_forbidden')
    expect(sql).toContain('whatsapp_consent_immutable')
    expect(sql).not.toContain('marketing_opt_in')
    expect(uazapi).not.toContain('lead_whatsapp_consents')
    expect(executor).not.toContain('leadWhatsAppConsent')
    expect(executor).toContain("import('./whatsappSender.js')")
  })

  it('cria a conversa na chave da empresa, conexão e telefone', async () => {
    const state = {
      lead: { id: 10, name: 'Ana', phone: '5511999999999', phone_normalized: null },
      rows: [],
      other: false,
    }
    const row = await ensureMetaOutboundConversation(db(state), {
      companyId: COMPANY,
      instanceId: INSTANCE,
      leadId: 10,
    })
    expect(row.wa_id).toBe('5511999999999')
    expect(row.lead_id).toBe(10)
    expect(row.company_id).toBe(COMPANY)
  })

  it('reutiliza a conversa do mesmo lead e recusa outro lead', async () => {
    const same = db({
      lead: { id: 10, name: 'Ana', phone: null, phone_normalized: '5511999999999' },
      rows: [{ id: 'conv-1', wa_id: '5511999999999', company_id: COMPANY, instance_id: INSTANCE, lead_id: 10 }],
      other: false,
    })
    await expect(ensureMetaOutboundConversation(same, {
      companyId: COMPANY, instanceId: INSTANCE, leadId: 10,
    })).resolves.toMatchObject({ id: 'conv-1' })

    const other = db({
      lead: { id: 10, name: 'Ana', phone: '5511999999999', phone_normalized: null },
      rows: [{ id: 'conv-2', wa_id: '5511999999999', company_id: COMPANY, instance_id: INSTANCE, lead_id: 11 }],
      other: false,
    })
    await expect(ensureMetaOutboundConversation(other, {
      companyId: COMPANY, instanceId: INSTANCE, leadId: 10,
    })).rejects.toThrow('recipient_conflict')
  })

  it('repita a criação concorrente sem duplicar o destinatário', async () => {
    const state = {
      lead: { id: 10, name: 'Ana', phone: '5511999999999', phone_normalized: null },
      rows: [],
      other: false,
      duplicate: true,
    }
    const row = await ensureMetaOutboundConversation(db(state), {
      companyId: COMPANY, instanceId: INSTANCE, leadId: 10,
    })
    expect(row.lead_id).toBe(10)
    expect(row.wa_id).toBe('5511999999999')
  })
})
