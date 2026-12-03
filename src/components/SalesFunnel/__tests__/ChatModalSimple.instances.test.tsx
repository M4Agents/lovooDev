// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LeadChatInstance, LeadConversationRef } from '../../../utils/leadChatInstances'

const auth = vi.hoisted(() => ({
  role: 'seller' as string | null,
  flag: true,
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}))

vi.mock('../../WhatsAppChat/ChatArea/ChatArea', () => ({
  default: ({ conversationId }: { conversationId: string }) => (
    <div data-testid="chat-area">{conversationId}</div>
  ),
}))

vi.mock('../../WhatsAppChat/LeadPanel/LeadPanel', () => ({
  default: () => <div data-testid="lead-panel" />,
}))

vi.mock('../../WhatsAppChat/InstanceSelector/InstanceAvatar', () => ({
  InstanceAvatar: () => <div />,
}))

vi.mock('../../../services/metaWhatsAppApi', () => ({
  metaWhatsAppApi: {
    getInstances: vi.fn(async () => [{
      id: 'meta-1',
      phone_number_id: '1',
      waba_id: '2',
      display_name: 'Loja Oficial',
      phone_number: '5511888888888',
      verified_name: null,
      status: 'connected',
      created_at: '',
      updated_at: '',
    }]),
    requestFirstTemplate: vi.fn(async () => {
      throw new Error('O envio proativo pela API Oficial está bloqueado. Não há autorização verificável de WhatsApp para este telefone.')
    }),
  },
}))

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({
    company: { id: 'company-1', chat_visibility_by_assigned_to: auth.flag },
    currentRole: auth.role,
  }),
}))

vi.mock('../../WhatsAppChat/UnifiedHistory/UnifiedHistory', () => ({
  UnifiedChatPane: ({ sendTarget }: { sendTarget: { provider: string; conversationId: string } }) => (
    <div data-testid="unified-pane">{sendTarget.provider}:{sendTarget.conversationId}</div>
  ),
}))

vi.mock('../../../hooks/chat/useUnifiedInbox', () => ({
  fetchUnifiedLeadGroup: vi.fn(async () => null),
}))

vi.mock('../../../services/chat/chatApi', () => ({
  chatApi: {
    listLeadChatsByInstance: vi.fn(),
    getConversationByLeadId: vi.fn(),
  },
}))

vi.mock('../../../lib/supabase', () => ({
  supabase: { from: vi.fn() },
}))

vi.mock('../../../services/api', () => ({ api: {} }))
vi.mock('../../../services/automation/CRMService', () => ({ crmService: {} }))

import ChatModalSimple from '../ChatModalSimple'
import { chatApi } from '../../../services/chat/chatApi'
import { fetchUnifiedLeadGroup } from '../../../hooks/chat/useUnifiedInbox'
import { supabase } from '../../../lib/supabase'

const conversations: LeadConversationRef[] = [
  { id: 'conv-own', instance_id: 'own', assigned_to: 'seller-1', updated_at: '2026-10-23T10:00:00.000Z' },
  { id: 'conv-shared', instance_id: 'shared', assigned_to: 'seller-1', updated_at: '2026-10-23T12:00:00.000Z' },
  { id: 'conv-private', instance_id: 'private', assigned_to: 'seller-1', updated_at: '2026-10-23T13:00:00.000Z' },
  { id: 'conv-other', instance_id: 'shared', assigned_to: 'other', updated_at: '2026-10-23T14:00:00.000Z' },
]

const instances: LeadChatInstance[] = [
  { id: 'own', instance_name: 'Minha', phone_number: '5511999990001', status: 'connected', assigned_user_id: 'seller-1', available_to_all: false },
  { id: 'shared', instance_name: 'Compartilhada', phone_number: '5511999990002', status: 'connected', assigned_user_id: 'other', available_to_all: true },
  { id: 'private', instance_name: 'Privada', phone_number: '5511999990003', status: 'connected', assigned_user_id: 'other', available_to_all: false },
]

function renderModal() {
  return render(
    <ChatModalSimple
      isOpen
      onClose={vi.fn()}
      leadId={10}
      companyId="company-1"
      userId="seller-1"
      closeLabel="Voltar"
    />
  )
}

function leadQuery(phone = '5511999999999') {
  const builder = {
    select: () => builder,
    eq: () => builder,
    is: () => builder,
    order: () => builder,
    maybeSingle: async () => ({ data: { name: 'Ana', phone }, error: null }),
    single: async () => ({ data: { name: 'Ana', phone }, error: null }),
    then: (ok: (value: unknown) => unknown, fail?: (reason: unknown) => unknown) => (
      Promise.resolve({ data: [], error: null }).then(ok, fail)
    ),
  }
  return builder
}

beforeEach(() => {
  auth.role = 'seller'
  auth.flag = true
  vi.mocked(chatApi.listLeadChatsByInstance).mockResolvedValue({ conversations, instances })
  vi.mocked(fetchUnifiedLeadGroup).mockReset()
  vi.mocked(fetchUnifiedLeadGroup).mockResolvedValue(null)
  vi.mocked(supabase.from).mockImplementation(((table: string) => (
    table === 'leads' ? leadQuery() : leadQuery()
  )) as never)
})

afterEach(() => {
  cleanup()
})

describe('ChatModalSimple instâncias do lead', () => {
  it('abre a conversa mais recente visível e troca na mesma tela', async () => {
    renderModal()

    expect((await screen.findByTestId('chat-area')).textContent).toBe('conv-shared')
    expect(screen.getByText('Compartilhada')).toBeTruthy()
    expect(screen.queryByText('Privada')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Compartilhada/ }))
    fireEvent.click(screen.getByRole('button', { name: /Minha/ }))

    expect(screen.getByTestId('chat-area').textContent).toBe('conv-own')
    expect(screen.getByTestId('lead-panel')).toBeTruthy()
  })

  it('não mostra o seletor quando só existe uma conversa visível', async () => {
    vi.mocked(chatApi.listLeadChatsByInstance).mockResolvedValue({
      conversations: [conversations[0]],
      instances: [instances[0]],
    })

    renderModal()

    expect((await screen.findByTestId('chat-area')).textContent).toBe('conv-own')
    expect(screen.queryByText('Minha')).toBeNull()
  })

  it('mostra a instância privada para quem não é seller restrito', async () => {
    auth.role = 'admin'

    renderModal()

    expect((await screen.findByTestId('chat-area')).textContent).toBe('conv-other')
    fireEvent.click(screen.getByRole('button', { name: /Compartilhada/ }))
    expect(screen.getByText('Privada')).toBeTruthy()
    expect(screen.getByText('Minha')).toBeTruthy()
  })

  it('abre a conversa Meta sem oferecer início de conversa', async () => {
    vi.mocked(chatApi.listLeadChatsByInstance).mockResolvedValue({ conversations: [], instances: [] })
    vi.mocked(fetchUnifiedLeadGroup).mockResolvedValue({
      key: 'lead:company-1:10',
      companyId: 'company-1',
      leadId: 10,
      title: 'Ana',
      phone: '5511999999999',
      preview: '',
      activityAt: null,
      unreadCount: 0,
      providers: ['meta'],
      conversations: [{
        provider: 'meta',
        id: 'meta-1',
        companyId: 'company-1',
        instanceId: 'inst-meta',
        leadId: 10,
        contactName: 'Ana',
        contactPhone: '5511999999999',
        unreadCount: 0,
      }],
    })

    renderModal()

    expect((await screen.findByTestId('unified-pane')).textContent).toBe('meta:meta-1')
    expect(screen.queryByText('Iniciar conversa')).toBeNull()
    expect(screen.queryByTestId('chat-area')).toBeNull()
    expect(fetchUnifiedLeadGroup).toHaveBeenCalledWith('company-1', 10, '5511999999999')
  })

  it('mostra Meta e Uazapi e troca a conexão de envio', async () => {
    vi.mocked(fetchUnifiedLeadGroup).mockResolvedValue({
      key: 'lead:company-1:10',
      companyId: 'company-1',
      leadId: 10,
      title: 'Ana',
      phone: '5511999999999',
      preview: '',
      activityAt: null,
      unreadCount: 0,
      providers: ['meta', 'uazapi'],
      conversations: [
        {
          provider: 'meta',
          id: 'meta-1',
          companyId: 'company-1',
          instanceId: 'inst-meta',
          leadId: 10,
          contactName: 'Ana',
          contactPhone: '5511999999999',
          unreadCount: 0,
        },
        {
          provider: 'uazapi',
          id: 'conv-own',
          companyId: 'company-1',
          instanceId: 'own',
          leadId: 10,
          contactName: 'Ana',
          contactPhone: '5511888888888',
          unreadCount: 0,
        },
      ],
    })

    renderModal()

    expect((await screen.findByTestId('unified-pane')).textContent).toBe('meta:meta-1')
    fireEvent.change(screen.getByLabelText('Conexão da conversa'), { target: { value: 'conv-own' } })
    expect(screen.getByTestId('unified-pane').textContent).toBe('uazapi:conv-own')
  })

  it('mantém o chat Uazapi quando não há conversa Meta', async () => {
    vi.mocked(fetchUnifiedLeadGroup).mockResolvedValue({
      key: 'lead:company-1:10',
      companyId: 'company-1',
      leadId: 10,
      title: 'Ana',
      phone: '5511999999999',
      preview: '',
      activityAt: null,
      unreadCount: 0,
      providers: ['uazapi'],
      conversations: [{
        provider: 'uazapi',
        id: 'conv-own',
        companyId: 'company-1',
        instanceId: 'own',
        leadId: 10,
        contactName: 'Ana',
        contactPhone: '5511999999999',
        unreadCount: 0,
      }],
    })

    renderModal()

    expect((await screen.findByTestId('chat-area')).textContent).toBe('conv-shared')
    expect(screen.queryByTestId('unified-pane')).toBeNull()
  })

  it('oferece início só quando não existe conversa em nenhum provedor', async () => {
    vi.mocked(chatApi.listLeadChatsByInstance).mockResolvedValue({ conversations: [], instances: [] })
    vi.mocked(supabase.from).mockImplementation(((table: string) => {
      if (table === 'leads') return leadQuery()
      const builder = {
        select: () => builder,
        eq: () => builder,
        is: () => builder,
        order: () => builder,
        maybeSingle: async () => ({ data: { name: 'Ana', phone: '5511999999999' }, error: null }),
        single: async () => ({ data: { name: 'Ana', phone: '5511999999999' }, error: null }),
        then: (ok: (value: unknown) => unknown, fail?: (reason: unknown) => unknown) => (
          Promise.resolve({
            data: [{ id: 'uaz-1', instance_name: 'Loja', phone_number: null, status: 'connected', assigned_user_id: 'seller-1', available_to_all: true }],
            error: null,
          }).then(ok, fail)
        ),
      }
      return builder
    }) as never)

    renderModal()

    expect(await screen.findByText('Iniciar conversa')).toBeTruthy()
    expect(screen.queryByTestId('unified-pane')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'API Oficial' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toMatch(/autorização verificável/)
    expect(await screen.findByRole('option', { name: 'Loja Oficial' })).toBeTruthy()
  })

  it('ignora conversa Meta de outra empresa', async () => {
    vi.mocked(fetchUnifiedLeadGroup).mockResolvedValue({
      key: 'lead:company-2:10',
      companyId: 'company-2',
      leadId: 10,
      title: 'Ana',
      phone: '5511999999999',
      preview: '',
      activityAt: null,
      unreadCount: 0,
      providers: ['meta'],
      conversations: [{
        provider: 'meta',
        id: 'meta-outra',
        companyId: 'company-2',
        instanceId: 'inst-meta',
        leadId: 10,
        contactName: 'Ana',
        contactPhone: '5511999999999',
        unreadCount: 0,
      }],
    })

    renderModal()

    expect((await screen.findByTestId('chat-area')).textContent).toBe('conv-shared')
    expect(screen.queryByTestId('unified-pane')).toBeNull()
  })

  it('não consulta a lista unificada de outra empresa', async () => {
    render(
      <ChatModalSimple
        isOpen
        onClose={vi.fn()}
        leadId={10}
        companyId="company-2"
        userId="seller-1"
      />
    )

    expect(await screen.findByText('Nenhuma instância WhatsApp conectada')).toBeTruthy()
    expect(fetchUnifiedLeadGroup).not.toHaveBeenCalled()
  })
})
