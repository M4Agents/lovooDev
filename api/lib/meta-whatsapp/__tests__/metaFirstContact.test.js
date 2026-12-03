import { describe, expect, it } from 'vitest'
import { assertProactiveMetaAuthorized } from '../metaProactiveGate.js'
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

  it('bloqueia o envio proativo sem autorização verificável', () => {
    expect(() => assertProactiveMetaAuthorized()).toThrow(/autorização verificável/)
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
