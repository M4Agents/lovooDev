// @vitest-environment jsdom
// Tags do painel seguem o lead associado, a mesma leitura do modal.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChannelCrmAdapter, ChannelCrmCapabilities } from '../../../../types/channel-crm-adapter'
import { META_CHANNEL_CAPABILITIES } from '../metaChannelAdapter'
import { UAZAPI_CHANNEL_CAPABILITIES } from '../uazapiChannelAdapter'
import type { Tag } from '../../../../types/tags'

const permissions = vi.hoisted(() => ({
  canEditLead: () => true,
  canAssignLead: () => false,
  canReassignOwnLeads: () => false,
  currentUserId: 'seller-1',
}))

const chatApiMock = vi.hoisted(() => ({
  getCompanyInstances: vi.fn().mockResolvedValue([]),
  updateContactInfo: vi.fn(),
  getContactInfo: vi.fn(),
  getScheduledMessages: vi.fn(),
  supabase: { rpc: vi.fn() },
}))

const tagsApiMock = vi.hoisted(() => ({
  getLeadTags: vi.fn(),
  updateLeadTags: vi.fn(),
  addTagToLead: vi.fn(),
  removeTagFromLead: vi.fn(),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('../../../../contexts/AuthContext', () => ({
  useAuth: () => ({
    currentRole: 'seller',
    company: { id: 'company-test-001', chat_visibility_by_assigned_to: false },
    user: { id: 'seller-1' },
    hasPermission: () => true,
    userRoles: [{ company_id: 'company-test-001', user_id: 'seller-1', role: 'seller' }],
  }),
}))

vi.mock('../../../../hooks/useLeadPermissions', () => ({
  useLeadPermissions: () => permissions,
}))

vi.mock('../../../../services/chat/chatApi', () => ({ chatApi: chatApiMock }))
vi.mock('../../../../services/tagsApi', () => ({ tagsApi: tagsApiMock }))

vi.mock('../../../../lib/supabase', () => ({
  supabase: {
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    })),
    rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
  },
}))

vi.mock('../../../../services/api', () => ({
  api: { createLead: vi.fn(), updateLead: vi.fn() },
}))

vi.mock('@emoji-mart/data', () => ({ default: {} }))
vi.mock('@emoji-mart/react', () => ({ default: () => null }))

vi.mock('../../../LeadModal', () => ({
  LeadModal: ({
    isOpen,
    onSave,
  }: {
    isOpen: boolean
    onSave: () => Promise<void>
  }) => (
    isOpen ? (
      <button type="button" onClick={() => { void onSave() }}>salvar-lead</button>
    ) : null
  ),
}))

vi.mock('../../../Calendar/ActivityModal', () => ({ ActivityModal: () => null }))

vi.mock('../../../TagSelectorPopover', () => ({
  TagSelectorPopover: ({
    onTagsChanged,
  }: {
    onTagsChanged: (names: string[]) => void
  }) => (
    <button type="button" onClick={() => onTagsChanged(['WhatsApp', 'Incluída'])}>
      aplicar-tag
    </button>
  ),
}))

vi.mock('../../../InternalNotes', () => ({
  InternalNotes: () => <div data-testid="internal-notes" />,
}))

vi.mock('../BibliotecaV2', () => ({ BibliotecaV2: () => null }))
vi.mock('../OpportunitiesSection', () => ({ OpportunitiesSection: () => null }))
vi.mock('../MetaSchedulePanel', () => ({ MetaSchedulePanel: () => null }))
vi.mock('../ExplicitLeadLinkSection', () => ({ ExplicitLeadLinkSection: () => null }))
vi.mock('../../InstanceSelector', () => ({ InstanceSelector: () => null }))
vi.mock('../../UserSelector', () => ({ UserSelector: () => null }))

import { LeadPanel } from '../LeadPanel'

const COMPANY_A = 'company-test-001'
const COMPANY_B = 'company-test-002'

function tag(name: string, isActive = true): Tag {
  return {
    id: `tag-${name}`,
    company_id: COMPANY_A,
    name,
    color: '#3366ff',
    is_active: isActive,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function adapter(options: {
  conversationId: string
  companyId?: string
  phone: string
  leadId: number | null
  contactTags?: string[]
  capabilities?: ChannelCrmCapabilities
  channel?: ChannelCrmAdapter['channel']
  loadConversation?: ChannelCrmAdapter['loadConversation']
}): ChannelCrmAdapter {
  const companyId = options.companyId ?? COMPANY_A
  const conversation = {
    id: options.conversationId,
    instance_id: 'instance-1',
    contact_phone: options.phone,
    contact_name: 'Contato fictício',
    lead_id: options.leadId,
    company_name: null,
  }
  return {
    channel: options.channel ?? 'uazapi',
    conversationId: options.conversationId,
    companyId,
    capabilities: options.capabilities ?? UAZAPI_CHANNEL_CAPABILITIES,
    loadConversation: options.loadConversation ?? vi.fn().mockResolvedValue(conversation),
    loadContact: vi.fn().mockResolvedValue({
      id: `contact-${options.conversationId}`,
      company_id: companyId,
      phone_number: options.phone,
      name: 'Contato fictício',
      total_messages: 1,
      tags: options.contactTags ?? ['tag-do-telefone'],
      custom_fields: {},
      created_at: new Date('2026-01-01T00:00:00.000Z'),
      updated_at: new Date('2026-01-01T00:00:00.000Z'),
    }),
    resolveAssociatedLead: vi.fn(async (conversation) => {
      const leadId = conversation.lead_id ?? options.leadId
      if (leadId == null) return null
      return {
        id: leadId,
        name: 'Lead fictício',
        phone: options.phone,
        responsible_user_id: 'seller-1',
      }
    }),
    getAverageResponseTime: vi.fn().mockResolvedValue('--'),
    loadScheduledMessages: vi.fn().mockResolvedValue([]),
  }
}

function renderPanel(
  channel: ChannelCrmAdapter,
  props: { conversationId?: string; companyId?: string } = {}
) {
  return render(
    <LeadPanel
      conversationId={props.conversationId ?? channel.conversationId}
      companyId={props.companyId ?? channel.companyId}
      userId="seller-1"
      adapter={channel}
    />
  )
}

beforeEach(() => {
  tagsApiMock.getLeadTags.mockReset()
  tagsApiMock.updateLeadTags.mockReset()
  tagsApiMock.addTagToLead.mockReset()
  tagsApiMock.removeTagFromLead.mockReset()
  chatApiMock.updateContactInfo.mockReset()
  tagsApiMock.getLeadTags.mockResolvedValue([])
})

afterEach(() => {
  cleanup()
})

describe('LeadPanel — tags pelo lead associado', () => {
  it('mostra as três tags do lead e ignora as tags do telefone', async () => {
    tagsApiMock.getLeadTags.mockResolvedValue([
      tag('WhatsApp'),
      tag('Meta'),
      tag('M4 Digital'),
    ])
    renderPanel(adapter({
      conversationId: 'conv-sem-nove',
      phone: '556684109669',
      leadId: 9001,
      contactTags: ['não-usar'],
      capabilities: UAZAPI_CHANNEL_CAPABILITIES,
    }))

    expect(await screen.findByText('WhatsApp')).toBeTruthy()
    expect(screen.getByText('Meta')).toBeTruthy()
    expect(screen.getByText('M4 Digital')).toBeTruthy()
    expect(screen.queryByText('não-usar')).toBeNull()
    expect(tagsApiMock.getLeadTags).toHaveBeenCalledWith(9001)
    expect(tagsApiMock.updateLeadTags).not.toHaveBeenCalled()
    expect(tagsApiMock.addTagToLead).not.toHaveBeenCalled()
    expect(tagsApiMock.removeTagFromLead).not.toHaveBeenCalled()
    expect(chatApiMock.updateContactInfo).not.toHaveBeenCalled()
  })

  it('mostra lista vazia quando o lead não tem tags', async () => {
    tagsApiMock.getLeadTags.mockResolvedValue([])
    renderPanel(adapter({
      conversationId: 'conv-vazia',
      phone: '5566984109669',
      leadId: 9002,
    }))

    expect(await screen.findByText('leadPanel.contact.noTags')).toBeTruthy()
    expect(tagsApiMock.getLeadTags).toHaveBeenCalledWith(9002)
  })

  it('não mostra tags de outro contato quando a conversa não tem lead', async () => {
    renderPanel(adapter({
      conversationId: 'conv-sem-lead',
      phone: '556684109669',
      leadId: null,
      contactTags: ['tag-órfã'],
    }))

    expect(await screen.findByText('leadPanel.contact.noTags')).toBeTruthy()
    expect(screen.queryByText('tag-órfã')).toBeNull()
    expect(tagsApiMock.getLeadTags).not.toHaveBeenCalled()
  })

  it('usa o id do lead tanto sem o nono dígito quanto com ele', async () => {
    tagsApiMock.getLeadTags.mockResolvedValue([tag('WhatsApp')])
    const { unmount } = renderPanel(adapter({
      conversationId: 'conv-curto',
      phone: '556684109669',
      leadId: 9001,
    }))
    expect(await screen.findByText('WhatsApp')).toBeTruthy()
    unmount()

    renderPanel(adapter({
      conversationId: 'conv-longo',
      phone: '5566984109669',
      leadId: 9001,
    }))
    expect(await screen.findByText('WhatsApp')).toBeTruthy()
    expect(tagsApiMock.getLeadTags).toHaveBeenCalledTimes(2)
    expect(tagsApiMock.getLeadTags).toHaveBeenNthCalledWith(1, 9001)
    expect(tagsApiMock.getLeadTags).toHaveBeenNthCalledWith(2, 9001)
  })

  it('separa dois leads de telefones parecidos', async () => {
    tagsApiMock.getLeadTags.mockImplementation(async (leadId: number) => (
      leadId === 1 ? [tag('Lead Um')] : [tag('Lead Dois')]
    ))
    const first = adapter({
      conversationId: 'conv-um',
      phone: '556684109669',
      leadId: 1,
    })
    const second = adapter({
      conversationId: 'conv-dois',
      phone: '5566984109669',
      leadId: 2,
    })
    const view = renderPanel(first)
    expect(await screen.findByText('Lead Um')).toBeTruthy()

    view.rerender(
      <LeadPanel
        conversationId="conv-dois"
        companyId={COMPANY_A}
        userId="seller-1"
        adapter={second}
      />
    )
    expect(await screen.findByText('Lead Dois')).toBeTruthy()
    expect(screen.queryByText('Lead Um')).toBeNull()
  })

  it('ignora a resposta atrasada de outra conversa', async () => {
    const slow = deferred<Tag[]>()
    const fast = deferred<Tag[]>()
    tagsApiMock.getLeadTags.mockImplementation((leadId: number) => (
      leadId === 1 ? slow.promise : fast.promise
    ))
    const firstLoad = deferred<unknown>()
    const secondLoad = deferred<unknown>()
    let calls = 0
    const channel = adapter({
      conversationId: 'conv-um',
      phone: '556684109669',
      leadId: 1,
      loadConversation: () => {
        calls += 1
        return calls === 1 ? firstLoad.promise : secondLoad.promise
      },
    })
    const view = renderPanel(channel)
    view.rerender(
      <LeadPanel
        conversationId="conv-dois"
        companyId={COMPANY_A}
        userId="seller-1"
        adapter={channel}
      />
    )

    await act(async () => {
      secondLoad.resolve({
        id: 'conv-dois',
        instance_id: 'instance-1',
        contact_phone: '5566984109669',
        contact_name: 'Contato fictício',
        lead_id: 2,
        company_name: null,
      })
    })
    await act(async () => {
      fast.resolve([tag('Atual')])
    })
    expect(await screen.findByText('Atual')).toBeTruthy()

    await act(async () => {
      firstLoad.resolve({
        id: 'conv-um',
        instance_id: 'instance-1',
        contact_phone: '556684109669',
        contact_name: 'Contato fictício',
        lead_id: 1,
        company_name: null,
      })
      slow.resolve([tag('Atrasada')])
    })
    expect(screen.getByText('Atual')).toBeTruthy()
    expect(screen.queryByText('Atrasada')).toBeNull()
  })

  it('limpa as tags ao trocar de empresa antes da nova leitura', async () => {
    const nextRead = deferred<Tag[]>()
    tagsApiMock.getLeadTags
      .mockResolvedValueOnce([tag('Empresa A')])
      .mockImplementationOnce(() => nextRead.promise)
    const view = renderPanel(adapter({
      conversationId: 'conv-empresa',
      phone: '5511999990000',
      leadId: 7,
    }))
    expect(await screen.findByText('Empresa A')).toBeTruthy()

    view.rerender(
      <LeadPanel
        conversationId="conv-empresa"
        companyId={COMPANY_B}
        userId="seller-1"
        adapter={adapter({
          conversationId: 'conv-empresa',
          companyId: COMPANY_B,
          phone: '5511999990000',
          leadId: 8,
        })}
      />
    )
    expect(screen.queryByText('Empresa A')).toBeNull()
    expect(screen.queryByText('leadPanel.contact.noTags')).toBeNull()

    await act(async () => {
      nextRead.resolve([tag('Empresa B')])
    })
    expect(await screen.findByText('Empresa B')).toBeTruthy()
  })

  it('distingue falha de leitura de lista vazia e não grava', async () => {
    tagsApiMock.getLeadTags.mockRejectedValue(new Error('falha fictícia'))
    renderPanel(adapter({
      conversationId: 'conv-falha',
      phone: '5511888777666',
      leadId: 5,
    }))

    expect(await screen.findByText('leadPanel.contact.tagsLoadError')).toBeTruthy()
    expect(screen.queryByText('leadPanel.contact.noTags')).toBeNull()
    expect(chatApiMock.updateContactInfo).not.toHaveBeenCalled()
    expect(tagsApiMock.updateLeadTags).not.toHaveBeenCalled()
  })

  it('atualiza o painel depois que o modal salva o lead', async () => {
    const sequences = [
      [tag('WhatsApp')],
      [tag('WhatsApp'), tag('Meta')],
    ]
    tagsApiMock.getLeadTags.mockImplementation(async () => sequences.shift() ?? [tag('WhatsApp'), tag('Meta')])
    renderPanel(adapter({
      conversationId: 'conv-modal',
      phone: '556684109669',
      leadId: 9001,
    }))
    expect(await screen.findByText('WhatsApp')).toBeTruthy()
    expect(screen.queryByText('Meta')).toBeNull()

    fireEvent.click(screen.getByText('leadPanel.contact.editLeadFull'))
    fireEvent.click(screen.getByText('salvar-lead'))

    expect(await screen.findByText('Meta')).toBeTruthy()
    expect(screen.getByText('WhatsApp')).toBeTruthy()
  })

  it('reflete inclusão pelo controle existente sem salvar o contato', async () => {
    tagsApiMock.getLeadTags.mockResolvedValue([tag('WhatsApp')])
    renderPanel(adapter({
      conversationId: 'conv-popover',
      phone: '556684109669',
      leadId: 9001,
    }))
    expect(await screen.findByText('WhatsApp')).toBeTruthy()

    fireEvent.click(screen.getByText('leadPanel.contact.addTag'))
    fireEvent.click(screen.getByText('aplicar-tag'))

    expect(screen.getByText('Incluída')).toBeTruthy()
    expect(chatApiMock.updateContactInfo).not.toHaveBeenCalled()
    expect(tagsApiMock.updateLeadTags).not.toHaveBeenCalled()
  })

  it('mostra tag inativa porque o modal também não a esconde', async () => {
    tagsApiMock.getLeadTags.mockResolvedValue([tag('Arquivada', false), tag('WhatsApp', true)])
    renderPanel(adapter({
      conversationId: 'conv-inativa',
      phone: '556684109669',
      leadId: 9001,
    }))

    expect(await screen.findByText('Arquivada')).toBeTruthy()
    expect(screen.getByText('WhatsApp')).toBeTruthy()
  })

  it('carrega as tags no painel Meta pelo lead vinculado', async () => {
    tagsApiMock.getLeadTags.mockResolvedValue([tag('Oficial')])
    renderPanel(adapter({
      conversationId: 'conv-meta',
      phone: '5511900001111',
      leadId: 77,
      channel: 'meta',
      capabilities: META_CHANNEL_CAPABILITIES,
      contactTags: [],
    }))

    expect(await screen.findByText('Oficial')).toBeTruthy()
    expect(tagsApiMock.getLeadTags).toHaveBeenCalledWith(77)
    expect(screen.getByText('leadPanel.contact.addTag')).toBeTruthy()
  })

  it('mantém a leitura disponível para o vendedor e não usa service role', async () => {
    tagsApiMock.getLeadTags.mockResolvedValue([tag('WhatsApp')])
    renderPanel(adapter({
      conversationId: 'conv-permissao',
      phone: '5511900002222',
      leadId: 3,
    }))

    expect(await screen.findByText('WhatsApp')).toBeTruthy()
    expect(permissions.canAssignLead()).toBe(false)
    const source = readFileSync(
      join(process.cwd(), 'src/components/WhatsAppChat/LeadPanel/LeadPanel.tsx'),
      'utf8'
    )
    expect(source).not.toContain('service_role')
    expect(source).not.toContain('sb_secret_')
  })
})
