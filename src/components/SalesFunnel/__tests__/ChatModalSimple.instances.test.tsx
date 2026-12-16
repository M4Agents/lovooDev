// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LeadChatInstance, LeadConversationRef } from '../../../utils/leadChatInstances'

const auth = vi.hoisted(() => ({
  role: 'seller' as string | null,
  flag: true,
  companyId: 'company-1',
  includeMetaFlag: false,
  metaEnabled: false as boolean | null,
}))

const pickerHost = vi.hoisted(() => ({
  props: null as null | {
    instanceId: string
    open: boolean
    onSend: (template: { name: string; language: string }, values: Record<string, never>) => Promise<void>
  },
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
    getInstances: vi.fn(),
    requestFirstTemplate: vi.fn(),
  },
}))

vi.mock('../../WhatsAppChat/MetaChatArea/MetaTemplatePicker', () => ({
  MetaTemplatePicker: (props: {
    open: boolean
    instanceId: string
    onSend: (template: { name: string; language: string }, values: Record<string, never>) => Promise<void>
  }) => {
    pickerHost.props = props
    if (!props.open) return null
    return (
      <button type="button" data-testid="template-picker" onClick={() => { void props.onSend({ name: 'boas_vindas', language: 'pt_BR' }, {}) }}>
        Enviar modelo
      </button>
    )
  },
}))

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({
    company: {
      id: auth.companyId,
      chat_visibility_by_assigned_to: auth.flag,
      ...(auth.includeMetaFlag ? { meta_whatsapp_enabled: auth.metaEnabled } : {}),
    },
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
    createOrGetConversation: vi.fn(),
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
import { metaWhatsAppApi } from '../../../services/metaWhatsAppApi'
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
  auth.companyId = 'company-1'
  auth.includeMetaFlag = false
  auth.metaEnabled = false
  pickerHost.props = null
  vi.mocked(metaWhatsAppApi.getInstances).mockReset()
  vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([])
  vi.mocked(metaWhatsAppApi.requestFirstTemplate).mockReset()
  vi.mocked(metaWhatsAppApi.requestFirstTemplate).mockResolvedValue({ ok: true, message_id: 'wamid.1' })
  vi.mocked(chatApi.createOrGetConversation).mockReset()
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

    expect(await screen.findByRole('heading', { name: 'Iniciar conversa' })).toBeTruthy()
    expect(screen.queryByTestId('unified-pane')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Uazapi' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'API Oficial' })).toBeNull()
    expect(screen.getByRole('option', { name: 'Loja' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /API Oficial/ })).toBeNull()
    expect(metaWhatsAppApi.getInstances).toHaveBeenCalledWith('company-1')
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

    expect(await screen.findByText('Nenhuma instância do WhatsApp está disponível para iniciar uma conversa.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'API Oficial' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Uazapi' })).toBeNull()
    expect(fetchUnifiedLeadGroup).not.toHaveBeenCalled()
    expect(metaWhatsAppApi.getInstances).toHaveBeenCalledWith('company-2')
  })
})

function officialInstance(overrides: Record<string, unknown> = {}) {
  return {
    id: 'meta-1',
    phone_number_id: 'pn',
    waba_id: 'waba',
    display_name: 'M4 Digital',
    phone_number: '5511888888888',
    verified_name: null,
    status: 'connected',
    created_at: '',
    updated_at: '',
    ...overrides,
  }
}

function mockUazapiRows(rows: unknown[]) {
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
        Promise.resolve({ data: rows, error: null }).then(ok, fail)
      ),
    }
    return builder
  }) as never)
}

function uazapiRow(id: string, name: string, phone: string | null, assigned = 'seller-1', available = true) {
  return {
    id,
    instance_name: name,
    phone_number: phone,
    status: 'connected',
    assigned_user_id: assigned,
    available_to_all: available,
  }
}

function prepareStart() {
  vi.mocked(chatApi.listLeadChatsByInstance).mockResolvedValue({ conversations: [], instances: [] })
}

function metaGroup(instanceId: string, conversationId = 'meta-conv') {
  return {
    key: 'lead:company-1:10',
    companyId: 'company-1',
    leadId: 10,
    title: 'Ana',
    phone: '5511999999999',
    preview: '',
    activityAt: null,
    unreadCount: 0,
    providers: ['meta'] as const,
    conversations: [{
      provider: 'meta' as const,
      id: conversationId,
      companyId: 'company-1',
      instanceId,
      leadId: 10,
      contactName: 'Ana',
      contactPhone: '5511999999999',
      unreadCount: 0,
    }],
  }
}

describe('ChatModalSimple seletor unificado', () => {
  it('seleciona a única instância UAZAPI sem iniciar a conversa e sem citar o provedor', async () => {
    prepareStart()
    mockUazapiRows([uazapiRow('only', 'Eder Comercial', '5511999990001')])

    renderModal()

    const select = await screen.findByLabelText('Instância WhatsApp') as HTMLSelectElement
    expect(select.value).toBe('uazapi:only')
    expect(screen.getByRole('option', { name: 'Eder Comercial' })).toBeTruthy()
    expect(screen.queryByText(/Uazapi/i)).toBeNull()
    expect(screen.queryByText(/API Oficial/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeTruthy()
    expect(chatApi.createOrGetConversation).not.toHaveBeenCalled()
  })

  it('mantém o retorno do funil e das tarefas', async () => {
    prepareStart()
    mockUazapiRows([])
    render(
      <ChatModalSimple isOpen onClose={vi.fn()} leadId={10} companyId="company-1" userId="seller-1" />
    )
    expect(await screen.findByRole('button', { name: 'Voltar ao Funil' })).toBeTruthy()
  })

  it('reúne UAZAPI e API Oficial e troca o botão sem criar conversa UAZAPI', async () => {
    prepareStart()
    mockUazapiRows([
      uazapiRow('eder', 'Eder Comercial', '5511999990001'),
      uazapiRow('atendimento', 'Atendimento', '5511999990002'),
    ])
    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([
      officialInstance(),
      officialInstance({ id: 'meta-2', display_name: 'Financeiro Oficial', phone_number: '5511777777777' }),
    ] as never)

    renderModal()

    const select = await screen.findByLabelText('Instância WhatsApp') as HTMLSelectElement
    expect(select.value).toBe('')
    expect((screen.getByRole('button', { name: 'Iniciar conversa' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('option', { name: 'Eder Comercial' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Atendimento' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'M4 Digital — API Oficial' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Financeiro Oficial — API Oficial' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Uazapi' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'API Oficial' })).toBeNull()

    fireEvent.change(select, { target: { value: 'meta:meta-1' } })
    expect(screen.getByRole('button', { name: 'Escolher modelo' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Escolher modelo' }))
    expect(await screen.findByTestId('template-picker')).toBeTruthy()
    expect(pickerHost.props?.instanceId).toBe('meta-1')
    expect(chatApi.createOrGetConversation).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Instância WhatsApp'), { target: { value: 'uazapi:eder' } })
    expect(screen.getByRole('button', { name: 'Iniciar conversa' })).toBeTruthy()
    expect(screen.queryByTestId('template-picker')).toBeNull()
    expect(chatApi.createOrGetConversation).not.toHaveBeenCalled()
  })

  it('inicia a conversa UAZAPI com o identificador da instância e da empresa', async () => {
    prepareStart()
    mockUazapiRows([uazapiRow('eder', 'Eder Comercial', null), uazapiRow('financeiro', 'Financeiro', null)])
    vi.mocked(chatApi.createOrGetConversation).mockResolvedValue({ id: 'conv-new', lead_id: 10 } as never)

    renderModal()
    await screen.findByLabelText('Instância WhatsApp')
    fireEvent.change(screen.getByLabelText('Instância WhatsApp'), { target: { value: 'uazapi:eder' } })
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar conversa' }))

    expect(await screen.findByTestId('chat-area')).toHaveProperty('textContent', 'conv-new')
    expect(chatApi.createOrGetConversation).toHaveBeenCalledWith('company-1', 'eder', '5511999999999', 'Ana')
  })

  it('omite instância oficial desconectada e instância UAZAPI privada do vendedor', async () => {
    prepareStart()
    mockUazapiRows([
      uazapiRow('own', 'Minha', '5511999990001', 'seller-1', false),
      uazapiRow('shared', 'Compartilhada', '5511999990002', 'other', true),
      uazapiRow('private', 'Privada', '5511999990003', 'other', false),
    ])
    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([
      officialInstance({ id: 'meta-on', display_name: 'Loja Oficial' }),
      officialInstance({ id: 'meta-off', display_name: 'Loja Parada', status: 'disconnected' }),
      officialInstance({ id: 'meta-revoked', display_name: 'Loja Revogada', status: 'token_revoked' }),
    ] as never)

    renderModal()

    expect(await screen.findByRole('option', { name: 'Minha' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Compartilhada' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Loja Oficial — API Oficial' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /Privada/ })).toBeNull()
    expect(screen.queryByRole('option', { name: /Loja Parada/ })).toBeNull()
    expect(screen.queryByRole('option', { name: /Loja Revogada/ })).toBeNull()
  })

  it('mostra a instância privada para administrador', async () => {
    auth.role = 'admin'
    prepareStart()
    mockUazapiRows([uazapiRow('private', 'Privada', null, 'other', false)])

    renderModal()

    expect(await screen.findByRole('option', { name: 'Privada' })).toBeTruthy()
  })

  it('não chama a API Oficial quando a flag da empresa atual está desligada', async () => {
    auth.includeMetaFlag = true
    auth.metaEnabled = false
    prepareStart()
    mockUazapiRows([uazapiRow('only', 'Eder Comercial', null)])

    renderModal()

    expect(await screen.findByRole('option', { name: 'Eder Comercial' })).toBeTruthy()
    expect(metaWhatsAppApi.getInstances).not.toHaveBeenCalled()
    expect(screen.queryByText(/API Oficial/)).toBeNull()
  })

  it('trata permissão negada como ausência de opção oficial e mantém a UAZAPI', async () => {
    prepareStart()
    mockUazapiRows([uazapiRow('only', 'Eder Comercial', null)])
    vi.mocked(metaWhatsAppApi.getInstances).mockRejectedValue(
      Object.assign(new Error('Permissão insuficiente para esta operação'), { status: 403 }),
    )

    renderModal()

    const select = await screen.findByLabelText('Instância WhatsApp') as HTMLSelectElement
    expect(select.value).toBe('uazapi:only')
    expect(screen.queryByText(/API Oficial/)).toBeNull()
    expect(screen.queryByText(/Tentar novamente/)).toBeNull()
  })

  it('não trata falha temporária como lista vazia nem pré-seleciona a UAZAPI', async () => {
    prepareStart()
    mockUazapiRows([uazapiRow('only', 'Eder Comercial', null)])
    vi.mocked(metaWhatsAppApi.getInstances).mockRejectedValue(
      Object.assign(new Error('provider_unavailable'), { status: 503 }),
    )

    renderModal()

    const select = await screen.findByLabelText('Instância WhatsApp') as HTMLSelectElement
    expect(select.value).toBe('')
    expect(screen.getByText(/Não foi possível carregar as conexões da API Oficial/)).toBeTruthy()
    expect(screen.queryByText('Nenhuma instância do WhatsApp está disponível para iniciar uma conversa.')).toBeNull()
    expect(screen.queryByRole('option', { name: /API Oficial$/ })).toBeNull()
    expect((screen.getByRole('button', { name: 'Iniciar conversa' }) as HTMLButtonElement).disabled).toBe(true)

    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([officialInstance()] as never)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByRole('option', { name: 'M4 Digital — API Oficial' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Eder Comercial' })).toBeTruthy()
    expect((screen.getByLabelText('Instância WhatsApp') as HTMLSelectElement).value).toBe('')
  })

  it('diferencia somente os nomes iguais com o telefone', async () => {
    prepareStart()
    mockUazapiRows([
      uazapiRow('a', 'Atendimento', '5511111111111'),
      uazapiRow('b', 'Atendimento', '5511222222222'),
      uazapiRow('c', 'Financeiro', '5511333333333'),
    ])
    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([
      officialInstance({ id: 'm1', display_name: 'M4 Digital', phone_number: '5511000000001' }),
      officialInstance({ id: 'm2', display_name: 'M4 Digital', phone_number: '5511000000002' }),
    ] as never)

    renderModal()

    expect(await screen.findByRole('option', { name: 'Atendimento (5511111111111)' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Atendimento (5511222222222)' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Financeiro' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'M4 Digital — API Oficial (5511000000001)' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'M4 Digital — API Oficial (5511000000002)' })).toBeTruthy()
  })

  it('não exibe a API Oficial quando não há instância conectada', async () => {
    prepareStart()
    mockUazapiRows([])
    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([
      officialInstance({ status: 'disconnected', display_name: 'M4 Digital' }),
    ] as never)

    renderModal()

    expect(await screen.findByText('Nenhuma instância do WhatsApp está disponível para iniciar uma conversa.')).toBeTruthy()
    expect(screen.queryByText(/API Oficial/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Uazapi' })).toBeNull()
  })

  it('consulta a empresa filha mesmo com a flag da pai desligada', async () => {
    auth.companyId = 'parent-1'
    auth.includeMetaFlag = true
    auth.metaEnabled = false
    prepareStart()
    mockUazapiRows([])
    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([
      officialInstance({ id: 'child-meta', display_name: 'Filha Oficial' }),
    ] as never)

    render(
      <ChatModalSimple isOpen onClose={vi.fn()} leadId={10} companyId="child-1" userId="seller-1" closeLabel="Voltar" />
    )

    expect(await screen.findByRole('option', { name: 'Filha Oficial — API Oficial' })).toBeTruthy()
    expect(metaWhatsAppApi.getInstances).toHaveBeenCalledWith('child-1')
    expect(metaWhatsAppApi.getInstances).not.toHaveBeenCalledWith('parent-1')
    expect(screen.queryByText(/Pai/)).toBeNull()
  })

  it('descarta a resposta oficial da empresa anterior', async () => {
    prepareStart()
    mockUazapiRows([])
    const pending = new Map<string, (rows: unknown[]) => void>()
    vi.mocked(metaWhatsAppApi.getInstances).mockImplementation(((companyId: string) => new Promise((resolve) => {
      pending.set(companyId, resolve)
    })) as never)

    const view = renderModal()
    view.rerender(
      <ChatModalSimple isOpen onClose={vi.fn()} leadId={10} companyId="company-2" userId="seller-1" closeLabel="Voltar" />
    )
    pending.get('company-1')?.([officialInstance({ id: 'pai', display_name: 'Pai' })])
    await Promise.resolve()
    expect(screen.queryByRole('option', { name: /Pai/ })).toBeNull()
    pending.get('company-2')?.([officialInstance({ id: 'filha', display_name: 'Filha' })])

    expect(await screen.findByRole('option', { name: 'Filha — API Oficial' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /Pai/ })).toBeNull()
  })

  it('remove a instância desconectada sem escolher outra', async () => {
    prepareStart()
    let rows = [uazapiRow('a', 'Eder Comercial', null), uazapiRow('b', 'Financeiro', null)]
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
          Promise.resolve({ data: rows, error: null }).then(ok, fail)
        ),
      }
      return builder
    }) as never)
    vi.mocked(chatApi.createOrGetConversation).mockRejectedValue(new Error('disconnected'))

    renderModal()
    const select = await screen.findByLabelText('Instância WhatsApp') as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'uazapi:a' } })
    rows = [uazapiRow('b', 'Financeiro', null)]
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar conversa' }))

    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Não foi possível iniciar a conversa. Verifique se a instância está conectada.')
    await waitFor(() => {
      expect(screen.queryByRole('option', { name: 'Eder Comercial' })).toBeNull()
    })
    expect((screen.getByLabelText('Instância WhatsApp') as HTMLSelectElement).value).toBe('')
    expect(screen.getByRole('option', { name: 'Financeiro' })).toBeTruthy()
    expect(chatApi.createOrGetConversation).toHaveBeenCalledTimes(1)
  })

  it('abre o histórico da instância oficial escolhida sem segundo envio', async () => {
    prepareStart()
    mockUazapiRows([uazapiRow('eder', 'Eder Comercial', null)])
    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([officialInstance()] as never)
    vi.mocked(fetchUnifiedLeadGroup)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(metaGroup('meta-1'))

    renderModal()
    await screen.findByLabelText('Instância WhatsApp')
    fireEvent.change(screen.getByLabelText('Instância WhatsApp'), { target: { value: 'meta:meta-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Escolher modelo' }))
    fireEvent.click(await screen.findByTestId('template-picker'))

    expect((await screen.findByTestId('unified-pane')).textContent).toBe('meta:meta-conv')
    expect(metaWhatsAppApi.requestFirstTemplate).toHaveBeenCalledTimes(1)
    expect(chatApi.createOrGetConversation).not.toHaveBeenCalled()
    const payload = vi.mocked(metaWhatsAppApi.requestFirstTemplate).mock.calls[0][0]
    expect(payload).toMatchObject({ companyId: 'company-1', instanceId: 'meta-1', leadId: 10 })
  })

  it('abre a conversa oficial escolhida quando o histórico também tem UAZAPI mais recente', async () => {
    prepareStart()
    mockUazapiRows([])
    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([officialInstance()] as never)
    vi.mocked(fetchUnifiedLeadGroup).mockResolvedValueOnce(null).mockResolvedValue({
      ...metaGroup('meta-1'),
      providers: ['uazapi', 'meta'],
      conversations: [
        {
          provider: 'uazapi',
          id: 'conv-own',
          companyId: 'company-1',
          instanceId: 'eder',
          leadId: 10,
          contactName: 'Ana',
          contactPhone: '5511999999999',
          unreadCount: 0,
        },
        ...metaGroup('meta-1').conversations,
      ],
    })

    renderModal()
    const select = await screen.findByLabelText('Instância WhatsApp') as HTMLSelectElement
    expect(select.value).toBe('meta:meta-1')
    fireEvent.click(screen.getByRole('button', { name: 'Escolher modelo' }))
    fireEvent.click(await screen.findByTestId('template-picker'))

    expect((await screen.findByTestId('unified-pane')).textContent).toBe('meta:meta-conv')
  })

  it('não reenvia o modelo quando a conversa ainda não pode ser aberta', async () => {
    prepareStart()
    mockUazapiRows([])
    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([officialInstance()] as never)
    vi.mocked(fetchUnifiedLeadGroup).mockResolvedValue(null)

    renderModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Escolher modelo' }))
    fireEvent.click(await screen.findByTestId('template-picker'))

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'O modelo foi aceito pela API Oficial. A entrega ainda não está confirmada e a conversa não pôde ser aberta agora.',
    )
    expect(metaWhatsAppApi.requestFirstTemplate).toHaveBeenCalledTimes(1)
    vi.mocked(fetchUnifiedLeadGroup).mockResolvedValue(metaGroup('meta-1'))
    fireEvent.click(screen.getByRole('button', { name: 'Abrir conversa' }))
    expect((await screen.findByTestId('unified-pane')).textContent).toBe('meta:meta-conv')
    expect(metaWhatsAppApi.requestFirstTemplate).toHaveBeenCalledTimes(1)
  })

  it('ignora um segundo clique de envio enquanto o primeiro não terminou', async () => {
    prepareStart()
    mockUazapiRows([])
    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([officialInstance()] as never)
    let resolveSend: (value: { ok: true; message_id: string }) => void = () => {}
    vi.mocked(metaWhatsAppApi.requestFirstTemplate).mockImplementation(() => new Promise((resolve) => {
      resolveSend = resolve
    }))
    vi.mocked(fetchUnifiedLeadGroup).mockResolvedValueOnce(null).mockResolvedValue(metaGroup('meta-1'))

    renderModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Escolher modelo' }))
    const send = await screen.findByTestId('template-picker')
    fireEvent.click(send)
    fireEvent.click(send)
    resolveSend({ ok: true, message_id: 'wamid.1' })

    expect((await screen.findByTestId('unified-pane')).textContent).toBe('meta:meta-conv')
    expect(metaWhatsAppApi.requestFirstTemplate).toHaveBeenCalledTimes(1)
  })

  it('mostra o bloqueio de opt-out e não cria conversa UAZAPI', async () => {
    prepareStart()
    mockUazapiRows([uazapiRow('eder', 'Eder Comercial', null)])
    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([officialInstance()] as never)
    vi.mocked(metaWhatsAppApi.requestFirstTemplate).mockRejectedValue(
      new Error('O envio proativo pela API Oficial está bloqueado. Este telefone tem um opt-out vigente na empresa.'),
    )

    renderModal()
    await screen.findByLabelText('Instância WhatsApp')
    fireEvent.change(screen.getByLabelText('Instância WhatsApp'), { target: { value: 'meta:meta-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Escolher modelo' }))
    fireEvent.click(await screen.findByTestId('template-picker'))

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'O envio proativo pela API Oficial está bloqueado. Este telefone tem um opt-out vigente na empresa.',
    )
    expect(chatApi.createOrGetConversation).not.toHaveBeenCalled()
    expect(screen.queryByTestId('unified-pane')).toBeNull()
  })

  it('oculta o botão do cabeçalho sem conexão oficial elegível', async () => {
    renderModal()
    expect(await screen.findByTestId('chat-area')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Iniciar pela API Oficial' })).toBeNull()
  })

  it('mostra o botão do cabeçalho quando existe conexão oficial e não repete a consulta', async () => {
    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([officialInstance()] as never)

    renderModal()

    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar pela API Oficial' }))
    expect(await screen.findByLabelText('Conexão da API Oficial')).toBeTruthy()
    expect(screen.getByRole('option', { name: 'M4 Digital' })).toBeTruthy()
    expect(metaWhatsAppApi.getInstances).toHaveBeenCalledTimes(1)
  })

  it('não mostra o botão do cabeçalho na conversa que já é da API Oficial', async () => {
    vi.mocked(chatApi.listLeadChatsByInstance).mockResolvedValue({ conversations: [], instances: [] })
    vi.mocked(metaWhatsAppApi.getInstances).mockResolvedValue([officialInstance()] as never)
    vi.mocked(fetchUnifiedLeadGroup).mockResolvedValue(metaGroup('meta-1'))

    renderModal()

    expect((await screen.findByTestId('unified-pane')).textContent).toBe('meta:meta-conv')
    expect(screen.queryByRole('button', { name: 'Iniciar pela API Oficial' })).toBeNull()
  })

  it('aguarda as duas listas antes de mostrar o seletor', async () => {
    prepareStart()
    mockUazapiRows([uazapiRow('eder', 'Eder Comercial', null)])
    let resolveOfficial: (rows: unknown[]) => void = () => {}
    vi.mocked(metaWhatsAppApi.getInstances).mockImplementation(() => new Promise((resolve) => {
      resolveOfficial = resolve
    }))

    renderModal()

    expect(screen.getByText('Carregando conversa...')).toBeTruthy()
    expect(screen.queryByText('Iniciar conversa')).toBeNull()
    resolveOfficial([officialInstance()])
    expect(await screen.findByRole('option', { name: 'Eder Comercial' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'M4 Digital — API Oficial' })).toBeTruthy()
  })
})
