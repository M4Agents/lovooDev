import { describe, expect, it } from 'vitest'
import {
  groupAuthorizedConversations,
  selectLeadGroup,
  isBeforeCursor,
  pageGroups,
  rowsFromInboxPayload,
  takeHistoryPage,
  historySourceLabel,
  listedConversationId,
  messageInstanceLabel,
  canQuoteOnDestination,
  replyMessageIdForSend,
  buildInstanceLabels,
  metaInstanceLabelName,
  groupInstanceLabel,
  leadPhotoByLeadId,
  applyLeadPhoto,
  type AuthorizedConversation,
  type UnifiedHistoryMessage,
} from '../unifiedInbox'

const company = 'company-1'

function row(partial: Partial<AuthorizedConversation> & Pick<AuthorizedConversation, 'provider' | 'id'>): AuthorizedConversation {
  return {
    companyId: company,
    instanceId: 'inst',
    leadId: null,
    unreadCount: 0,
    ...partial,
  }
}

function message(partial: Partial<UnifiedHistoryMessage> & Pick<UnifiedHistoryMessage, 'provider' | 'id' | 'at'>): UnifiedHistoryMessage {
  return {
    conversationId: 'c',
    instanceId: 'inst-original',
    direction: 'inbound',
    text: '',
    mediaUrl: null,
    ...partial,
  }
}

describe('groupAuthorizedConversations', () => {
  it('agrupa o mesmo lead dos dois provedores e soma só as não lidas recebidas', () => {
    const groups = groupAuthorizedConversations(company, [
      row({ provider: 'uazapi', id: 'u1', leadId: 10, unreadCount: 2, activityAt: '2026-11-01T00:00:00.000Z', preview: 'antiga', contactName: 'Ana' }),
      row({ provider: 'meta', id: 'm1', leadId: 10, unreadCount: 1, activityAt: '2026-11-02T00:00:00.000Z', preview: 'nova', instanceId: 'meta-inst' }),
    ])

    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe(`lead:${company}:10`)
    expect(groups[0].unreadCount).toBe(3)
    expect(groups[0].preview).toBe('nova')
    expect(groups[0].providers).toEqual(['meta', 'uazapi'])
    expect(groups[0].conversations.map((item) => item.instanceId)).toEqual(['meta-inst', 'inst'])
  })

  it('mantém conversa sem lead separada e ignora outra empresa', () => {
    const groups = groupAuthorizedConversations(company, [
      row({ provider: 'uazapi', id: 'solta', leadId: null, contactPhone: '5511' }),
      row({ provider: 'meta', id: 'outra', companyId: 'company-2', leadId: 10 }),
    ])

    expect(groups.map((group) => group.key)).toEqual(['conv:uazapi:solta'])
  })

  it('pagina sem duplicar nem perder grupos', () => {
    const groups = groupAuthorizedConversations(company, [
      row({ provider: 'uazapi', id: 'a', activityAt: '2026-11-03T00:00:00.000Z' }),
      row({ provider: 'meta', id: 'b', activityAt: '2026-11-02T00:00:00.000Z' }),
      row({ provider: 'uazapi', id: 'c', activityAt: '2026-11-01T00:00:00.000Z' }),
    ])
    const first = pageGroups(groups, 0, 2)
    const second = pageGroups(groups, 2, 2)
    const keys = [...first.page, ...second.page].map((group) => group.key)

    expect(first.hasMore).toBe(true)
    expect(second.hasMore).toBe(false)
    expect(new Set(keys).size).toBe(3)
    expect(keys).toEqual(groups.map((group) => group.key))
  })

  it('descarta conversa de outra empresa vinda do payload', () => {
    const parsed = rowsFromInboxPayload(company, {
      groups: [{
        key: 'conv:meta:m1',
        activity_at: '2026-11-02T00:00:00.000Z',
        conversations: [
          { provider: 'meta', id: 'm1', company_id: company, instance_id: 'i', unread_count: 1 },
          { provider: 'uazapi', id: 'x', company_id: 'outra', instance_id: 'i', unread_count: 4 },
        ],
      }],
    })
    expect(parsed.rows.map((row) => row.id)).toEqual(['m1'])
    expect(parsed.cursor?.key).toBe('conv:meta:m1')
  })

  it('separa o lead 16767 do grupo 40861 com o mesmo telefone', () => {
    const phone = '5511999198369'
    const groups = groupAuthorizedConversations(company, [
      row({ provider: 'meta', id: 'meta-40861', leadId: 40861, contactPhone: phone }),
      row({ provider: 'uazapi', id: 'uaz-40861', leadId: 40861, contactPhone: phone }),
      row({ provider: 'uazapi', id: 'uaz-16767', leadId: 16767, contactPhone: phone }),
    ])

    expect(selectLeadGroup(groups, 40861)?.conversations.map((item) => item.id)).toEqual(['meta-40861', 'uaz-40861'])
    expect(selectLeadGroup(groups, 16767)?.conversations.map((item) => item.id)).toEqual(['uaz-16767'])
    expect(selectLeadGroup(groups, null)).toBeNull()
  })
})

describe('takeHistoryPage', () => {
  it('ordena, identifica a instância original e não repete a página seguinte', () => {
    const messages = [
      message({ provider: 'uazapi', id: '1', at: '2026-11-02T00:00:00.000Z', instanceId: 'uaz-a', text: 'uaz' }),
      message({ provider: 'meta', id: '2', at: '2026-11-03T00:00:00.000Z', instanceId: 'meta-b', text: 'meta' }),
      message({ provider: 'meta', id: '2', at: '2026-11-03T00:00:00.000Z', instanceId: 'meta-b' }),
      message({ provider: 'uazapi', id: '3', at: '2026-11-01T00:00:00.000Z', instanceId: 'uaz-antiga' }),
    ]
    const first = takeHistoryPage(messages, 2)
    const cursor = { at: first.page[1].at, provider: first.page[1].provider, id: first.page[1].id }
    const second = takeHistoryPage(messages, 2, cursor)

    expect(first.page.map((item) => item.instanceId)).toEqual(['meta-b', 'uaz-a'])
    expect(first.hasMore).toBe(true)
    expect(second.page.map((item) => item.id)).toEqual(['3'])
    expect(second.page.every((item) => isBeforeCursor(item, cursor))).toBe(true)
    expect(second.page.some((item) => item.id === first.page[1].id)).toBe(false)
  })
})

describe('messageInstanceLabel', () => {
  const labels = { 'uaz-off': 'Antiga', 'meta-inst': 'Comercial' }
  it('usa só o id da mensagem e omite origem ausente', () => {
    expect(messageInstanceLabel('uaz-off', labels)).toBe('Antiga')
    expect(messageInstanceLabel('meta-inst', labels)).toBe('Comercial')
    expect(messageInstanceLabel(undefined, labels)).toBeNull()
    expect(messageInstanceLabel('outra-empresa', labels)).toBeNull()
    expect(messageInstanceLabel('uaz-off', { 'uaz-off': '0471366b-e3ad-4289-9fe3-24d0b012efcd' })).toBeNull()
  })
})

describe('listedConversationId', () => {
  const group = {
    key: 'lead:company-1:40861',
    conversations: [
      { provider: 'uazapi' as const, id: 'uaz-40861', instanceId: 'uaz-inst' },
      { provider: 'meta' as const, id: 'meta-40861', instanceId: 'meta-inst' },
    ],
  }
  it('usa a chave do grupo em Todos e o id da instância no filtro', () => {
    expect(listedConversationId(group as never, { unified: true })).toBe('lead:company-1:40861')
    expect(listedConversationId(group as never, { unified: false, provider: 'uazapi', instanceId: 'uaz-inst' })).toBe('uaz-40861')
    expect(listedConversationId(group as never, { unified: false, provider: 'meta', instanceId: 'meta-inst' })).toBe('meta-40861')
  })
})

describe('historySourceLabel', () => {
  it('usa o nome real da instância e omite UUID', () => {
    expect(historySourceLabel('meta', '0471366b-e3ad-4289-9fe3-24d0b012efcd')).toBeNull()
    expect(historySourceLabel('meta', 'Comercial')).toBe('Comercial')
    expect(historySourceLabel('uazapi', 'Loja')).toBe('Loja')
    expect(buildInstanceLabels([
      { id: 'inst', name: '0471366b-e3ad-4289-9fe3-24d0b012efcd' },
      { id: 'loja', name: 'Loja' },
    ])).toEqual({ loja: 'Loja' })
  })

  it('cita só mensagem Uazapi da mesma conversa de destino', () => {
    const same = { provider: 'uazapi' as const, conversationId: 'uaz' }
    const other = { provider: 'uazapi' as const, conversationId: 'uaz-b' }
    const meta = { provider: 'meta' as const, conversationId: 'meta' }
    expect(canQuoteOnDestination(same, same)).toBe(true)
    expect(canQuoteOnDestination(same, other)).toBe(false)
    expect(canQuoteOnDestination(meta, same)).toBe(false)
    expect(canQuoteOnDestination(same, meta)).toBe(false)
    expect(canQuoteOnDestination(meta, meta)).toBe(true)
    expect(canQuoteOnDestination(meta, { provider: 'meta', conversationId: 'meta-b' })).toBe(false)
    expect(replyMessageIdForSend({ id: 'm1', conversation_id: 'uaz' }, 'uaz')).toBe('m1')
    expect(replyMessageIdForSend({ id: 'meta-1', conversation_id: 'meta' }, 'uaz')).toBeUndefined()
    expect(replyMessageIdForSend({ id: 'm2', conversation_id: 'uaz-b' }, 'uaz')).toBeUndefined()
  })
})

describe('rótulos e fotos do lead', () => {
  const labels = { 'uaz-inst': 'Loja', 'meta-inst': 'Comercial', 'dup': 'Loja', generic: 'uazapi' }

  it('lista nomes reais sem duplicar e omite provider genérico ou UUID', () => {
    expect(metaInstanceLabelName({ display_name: 'Loja Centro', verified_name: 'Outro' })).toBe('Loja Centro')
    expect(metaInstanceLabelName({ display_name: 'meta', verified_name: 'Comercial' })).toBe('Comercial')
    expect(metaInstanceLabelName({ display_name: '0471366b-e3ad-4289-9fe3-24d0b012efcd', verified_name: 'Comercial' })).toBe('Comercial')
    expect(metaInstanceLabelName({ display_name: 'uazapi', verified_name: 'whatsapp' })).toBeNull()
    expect(groupInstanceLabel(['uaz-inst', 'meta-inst', 'dup', 'generic', 'ausente'], labels)).toBe('Loja · Comercial')
    expect(groupInstanceLabel(['ausente'], labels)).toBeUndefined()
  })

  it('reaproveita a foto do mesmo lead e isola a empresa', () => {
    const rows = [
      { company_id: 'company-1', lead_id: 40861, profile_picture_url: 'https://cdn.example/lead.jpg' },
      { company_id: 'company-1', lead_id: 40861, profile_picture_url: 'https://cdn.example/outra.jpg' },
      { company_id: 'company-2', lead_id: 40861, profile_picture_url: 'https://cdn.example/outra-empresa.jpg' },
      { company_id: 'company-1', lead_id: null, profile_picture_url: 'https://cdn.example/telefone.jpg' },
    ]
    const photos = leadPhotoByLeadId(rows, 'company-1')
    expect(photos.get(40861)).toBe('https://cdn.example/lead.jpg')
    expect(leadPhotoByLeadId(rows, 'company-2').get(40861)).toBe('https://cdn.example/outra-empresa.jpg')
    expect(applyLeadPhoto({ lead_id: 40861, profile_picture_url: null }, photos).profile_picture_url).toBe('https://cdn.example/lead.jpg')
    expect(applyLeadPhoto({ lead_id: null, profile_picture_url: null, wa_id: '5511999198369' }, photos).profile_picture_url).toBeNull()
    expect(leadPhotoByLeadId([], 'company-1').size).toBe(0)
  })
})
