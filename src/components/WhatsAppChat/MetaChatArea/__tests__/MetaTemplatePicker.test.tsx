// @vitest-environment jsdom
// =============================================================================
// MetaTemplatePicker.test.tsx — MVP4A
//
// Testa o picker de templates em isolamento.
// NÃO repete cobertura de contrato de listTemplates (já em metaWhatsAppApiConversations.test.ts).
//
// Cobertura:
// TP-01  fechado não carrega listTemplates
// TP-02  abrir dispara listTemplates
// TP-03  companyId correto na chamada
// TP-04  instanceId correto na chamada
// TP-05  paginação até next_cursor null (2 páginas)
// TP-06  cap de 3 páginas — para mesmo com next_cursor presente
// TP-07  truncated após terceira página — aviso exibido
// TP-08  stale response após close ignorada (cancelled flag)
// TP-09  stale response após reopen ignorada (generation ref)
// TP-10  supported=false não aparece na lista
// TP-11  name aparece; language aparece; category aparece
// TP-12  seleção cria input de parâmetro BODY
// TP-13  HEADER e BODY geram inputs separados
// TP-14  POSITIONAL — placeholder usa key numérica (ex: '1')
// TP-15  NAMED — placeholder usa key nomeada (ex: 'name')
// TP-16  example usado como placeholder, NÃO como valor pré-preenchido
// TP-17  template sem parâmetros — botão Enviar habilitado após selecionar
// TP-18  whitespace no campo desabilita botão Enviar
// TP-19  preview BODY reflete valor digitado
// TP-20  preview HEADER reflete valor digitado (namespace independente)
// TP-21  footer estático exibido sem input
// TP-22  namespace HEADER/BODY independentes — valor BODY não altera HEADER
// TP-23  Cancelar chama onClose
// TP-24  sending=true desabilita botão Enviar
// TP-25  erro de listagem exibe mensagem e botão de retry
// TP-26  retry reinicia carregamento
// TP-27  onSend recebe template.name, template.language e parameterValues
// TP-28  onSend NÃO recebe to/wa_id/recipient
// =============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act, within } from '@testing-library/react'
import { MetaTemplatePicker }   from '../MetaTemplatePicker'
import type {
  MetaWhatsAppTemplate,
  MetaTemplateParameterValues,
  GetMetaTemplatesResponse,
} from '../../../../types/meta-whatsapp'

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock('../../../../services/metaWhatsAppApi', () => ({
  metaWhatsAppApi: { listTemplates: vi.fn() },
}))

// MVP4B — mock isolado de MetaMediaAssetSelector
vi.mock('../MetaMediaAssetSelector', () => ({
  MetaMediaAssetSelector: ({
    mediaFormat,
    selectedPickerId,
    onSelect,
    disabled,
  }: {
    mediaFormat:        string
    selectedPickerId?:  string | null
    onSelect:           (a: { picker_id: string }) => void
    disabled?:          boolean
  }) => (
    <div data-testid={`mas-mock-${mediaFormat.toLowerCase()}`}>
      <span data-testid="mas-selected-value">{selectedPickerId ?? ''}</span>
      <button
        type="button"
        data-testid="mas-select-btn"
        disabled={!!disabled}
        onClick={() => onSelect({ picker_id: `cml:mock-${mediaFormat.toLowerCase()}-asset-00000000-0000-0000-0000-000000000000` })}
      >
        Selecionar mídia
      </button>
    </div>
  ),
}))

import { metaWhatsAppApi } from '../../../../services/metaWhatsAppApi'
const mockListTemplates = metaWhatsAppApi.listTemplates as ReturnType<typeof vi.fn>

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { cleanup() })

// ── Fixtures ──────────────────────────────────────────────────────────────────

const COMPANY  = 'co-001'
const INSTANCE = 'inst-001'

const TMPL_POSITIONAL: MetaWhatsAppTemplate = {
  id:                  'tpl-pos-001',
  name:                'hello_world',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'UTILITY',
  parameter_format:    'POSITIONAL',
  header_media_format: null,
  buttons:             [],
  components:          [{ type: 'BODY', text: 'Olá, {{1}}! Seu código é {{2}}.' }],
  parameters:          [
    { component: 'BODY', key: '1', position: 1, example: 'João' },
    { component: 'BODY', key: '2', position: 2, example: '12345' },
  ],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_NAMED: MetaWhatsAppTemplate = {
  id:                  'tpl-named-002',
  name:                'order_confirmation',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'MARKETING',
  parameter_format:    'NAMED',
  header_media_format: null,
  buttons:             [],
  components:          [
    { type: 'HEADER', text: 'Pedido {{order_id}}' },
    { type: 'BODY',   text: 'Olá, {{name}}! Seu pedido foi confirmado.' },
    { type: 'FOOTER', text: 'Equipe de suporte' },
  ],
  parameters:          [
    { component: 'HEADER', key: 'order_id', position: null, example: 'ORD-999' },
    { component: 'BODY',   key: 'name',     position: null, example: 'Maria' },
  ],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_NO_PARAMS: MetaWhatsAppTemplate = {
  id:                  'tpl-noparam-003',
  name:                'simple_template',
  language:            'en_US',
  status:              'APPROVED',
  category:            'UTILITY',
  parameter_format:    'NAMED',
  header_media_format: null,
  buttons:             [],
  components:          [{ type: 'BODY', text: 'Olá! Bem-vindo.' }],
  parameters:          [],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_UNSUPPORTED: MetaWhatsAppTemplate = {
  id:                  'tpl-unsup-004',
  name:                'promo_image',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'MARKETING',
  parameter_format:    'NAMED',
  header_media_format: null,
  buttons:             [],
  components:          [{ type: 'HEADER', format: 'IMAGE' }],
  parameters:          [],
  supported:           false,
  unsupported_reason:  'header_media_not_supported',
}

// MVP4B — templates com header_media_format
const TMPL_IMAGE: MetaWhatsAppTemplate = {
  id:                  'tpl-image-010',
  name:                'promo_with_image',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'MARKETING',
  parameter_format:    'POSITIONAL',
  header_media_format: 'IMAGE',
  buttons:             [],
  components:          [
    { type: 'HEADER', format: 'IMAGE' },
    { type: 'BODY',   text:   'Confira nossa promoção!' },
  ],
  parameters:         [],
  supported:          true,
  unsupported_reason: null,
}

const TMPL_VIDEO: MetaWhatsAppTemplate = {
  id:                  'tpl-video-011',
  name:                'promo_with_video',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'MARKETING',
  parameter_format:    'POSITIONAL',
  header_media_format: 'VIDEO',
  buttons:             [],
  components:          [
    { type: 'HEADER', format: 'VIDEO' },
    { type: 'BODY',   text:   'Assista nosso vídeo!' },
  ],
  parameters:         [],
  supported:          true,
  unsupported_reason: null,
}

const TMPL_DOCUMENT: MetaWhatsAppTemplate = {
  id:                  'tpl-doc-012',
  name:                'promo_with_doc',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'MARKETING',
  parameter_format:    'POSITIONAL',
  header_media_format: 'DOCUMENT',
  buttons:             [],
  components:          [
    { type: 'HEADER', format: 'DOCUMENT' },
    { type: 'BODY',   text:   'Veja nosso documento.' },
  ],
  parameters:         [],
  supported:          true,
  unsupported_reason: null,
}

const TMPL_QR_SINGLE: MetaWhatsAppTemplate = {
  id:                  'tpl-qr-020',
  name:                'confirm_quick_reply',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'UTILITY',
  parameter_format:    'NAMED',
  header_media_format: null,
  buttons:             [{ index: 0, type: 'QUICK_REPLY', text: 'Sim' }],
  components:          [
    { type: 'BODY', text: 'Confirma?' },
    {
      type: 'BUTTONS',
      buttons: [{ type: 'QUICK_REPLY', text: 'Sim', payload: 'secret-qr-payload' }],
    },
  ],
  parameters:          [],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_QR_MULTI: MetaWhatsAppTemplate = {
  id:                  'tpl-qr-021',
  name:                'choose_option',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'UTILITY',
  parameter_format:    'NAMED',
  header_media_format: null,
  buttons:             [
    { index: 1, type: 'QUICK_REPLY', text: 'Talvez' },
    { index: 0, type: 'QUICK_REPLY', text: 'Sim' },
    { index: 2, type: 'QUICK_REPLY', text: 'Não' },
  ],
  components:          [{ type: 'BODY', text: 'Escolha uma opção.' }],
  parameters:          [],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_QR_BODY_PARAM: MetaWhatsAppTemplate = {
  id:                  'tpl-qr-022',
  name:                'greet_and_confirm',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'UTILITY',
  parameter_format:    'NAMED',
  header_media_format: null,
  buttons:             [{ index: 0, type: 'QUICK_REPLY', text: 'Ok' }],
  components:          [{ type: 'BODY', text: 'Olá, {{name}}!' }],
  parameters:          [{ component: 'BODY', key: 'name', position: null, example: 'Ana' }],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_IMAGE_QR: MetaWhatsAppTemplate = {
  id:                  'tpl-qr-023',
  name:                'promo_image_qr',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'MARKETING',
  parameter_format:    'POSITIONAL',
  header_media_format: 'IMAGE',
  buttons:             [{ index: 0, type: 'QUICK_REPLY', text: 'Quero' }],
  components:          [
    { type: 'HEADER', format: 'IMAGE' },
    { type: 'BODY',   text:   'Confira nossa promoção!' },
    { type: 'FOOTER', text:   'Oferta limitada' },
  ],
  parameters:          [],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_URL_UNSUPPORTED: MetaWhatsAppTemplate = {
  id:                  'tpl-url-024',
  name:                'see_website',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'MARKETING',
  parameter_format:    'NAMED',
  header_media_format: null,
  buttons:             [{ index: 0, type: 'URL', text: 'Site', url: 'https://example.com', url_kind: 'static' }],
  components:          [{ type: 'BODY', text: 'Veja o site.' }],
  parameters:          [],
  supported:           false,
  unsupported_reason:  'buttons_not_supported',
}

function makeListResp(
  templates: MetaWhatsAppTemplate[],
  next_cursor: string | null = null,
): GetMetaTemplatesResponse {
  return { templates, next_cursor }
}

// Props padrão para o picker
const defaultOnClose = vi.fn()
const defaultOnSend  = vi.fn().mockResolvedValue(undefined)

function renderPicker(props: Partial<{
  open:     boolean
  sending:  boolean
  onClose:  () => void
  onSend:   (t: MetaWhatsAppTemplate, p: MetaTemplateParameterValues, headerMediaAssetId?: string) => Promise<void>
}> = {}) {
  return render(
    <MetaTemplatePicker
      companyId={COMPANY}
      instanceId={INSTANCE}
      open={props.open ?? true}
      sending={props.sending ?? false}
      onClose={props.onClose ?? defaultOnClose}
      onSend={props.onSend ?? defaultOnSend}
    />
  )
}

// =============================================================================
// TP-01  fechado não carrega
// =============================================================================

describe('MetaTemplatePicker — carregamento', () => {
  it('TP-01: open=false → NÃO chama listTemplates', () => {
    renderPicker({ open: false })
    expect(mockListTemplates).not.toHaveBeenCalled()
  })

  it('TP-02: open=true → chama listTemplates', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_POSITIONAL]))
    renderPicker({ open: true })
    await waitFor(() => expect(mockListTemplates).toHaveBeenCalledTimes(1))
  })

  it('TP-03: chama listTemplates com companyId correto', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([]))
    renderPicker()
    await waitFor(() => expect(mockListTemplates).toHaveBeenCalled())
    expect(mockListTemplates.mock.calls[0][0]).toBe(COMPANY)
  })

  it('TP-04: chama listTemplates com instanceId correto', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([]))
    renderPicker()
    await waitFor(() => expect(mockListTemplates).toHaveBeenCalled())
    expect(mockListTemplates.mock.calls[0][1]).toBe(INSTANCE)
  })

  it('TP-04b: chat não envia status; continua em listTemplates', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([]))
    renderPicker()
    await waitFor(() => expect(mockListTemplates).toHaveBeenCalled())
    const opts = mockListTemplates.mock.calls[0][2] as { status?: string } | undefined
    expect(opts?.status).toBeUndefined()
    expect(mockListTemplates).toHaveBeenCalledTimes(1)
  })

  // TP-05 — paginação até next_cursor null (2 páginas)
  it('TP-05: paginação — segue next_cursor até null (2 páginas)', async () => {
    mockListTemplates
      .mockResolvedValueOnce(makeListResp([TMPL_POSITIONAL], 'cursor-page-2'))
      .mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS], null))
    renderPicker()
    await waitFor(() => expect(screen.getByText('hello_world')).toBeTruthy())
    expect(screen.getByText('simple_template')).toBeTruthy()
    expect(mockListTemplates).toHaveBeenCalledTimes(2)
    expect(mockListTemplates.mock.calls[1][2]).toEqual({ after: 'cursor-page-2' })
  })

  // TP-06 — cap de 3 páginas
  it('TP-06: cap de 3 páginas — para mesmo com next_cursor presente', async () => {
    mockListTemplates
      .mockResolvedValueOnce(makeListResp([TMPL_POSITIONAL], 'cursor-2'))
      .mockResolvedValueOnce(makeListResp([TMPL_NAMED],     'cursor-3'))
      .mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS], 'cursor-4')) // 3ª → still has cursor
    renderPicker()
    await waitFor(() => expect(mockListTemplates).toHaveBeenCalledTimes(3))
    // 4ª página NÃO deve ser chamada
    expect(mockListTemplates).toHaveBeenCalledTimes(3)
  })

  // TP-07 — truncated aviso
  it('TP-07: truncated após terceira página com cursor remanescente → aviso exibido', async () => {
    mockListTemplates
      .mockResolvedValueOnce(makeListResp([TMPL_POSITIONAL], 'c2'))
      .mockResolvedValueOnce(makeListResp([TMPL_NAMED],      'c3'))
      .mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS],  'c4'))
    renderPicker()
    await waitFor(() => expect(screen.getByText(/Alguns templates não foram carregados/)).toBeTruthy())
  })

  // TP-08 — stale após close
  it('TP-08: stale response após close → não atualiza state', async () => {
    let resolve!: (v: GetMetaTemplatesResponse) => void
    mockListTemplates.mockImplementation(() => new Promise(r => { resolve = r }))

    const { rerender } = renderPicker({ open: true })
    expect(mockListTemplates).toHaveBeenCalledTimes(1)

    // Fechar picker (muda prop open=false)
    rerender(
      <MetaTemplatePicker
        companyId={COMPANY} instanceId={INSTANCE}
        open={false} sending={false}
        onClose={defaultOnClose} onSend={defaultOnSend}
      />
    )

    // Resolver a promise stale
    await act(async () => { resolve(makeListResp([TMPL_POSITIONAL])) })

    // Picker fechado — não deve mostrar templates da response stale
    expect(screen.queryByText('hello_world')).toBeNull()
  })

  // TP-09 — stale após reopen
  it('TP-09: stale response da abertura anterior → ignorada após reopen', async () => {
    let resolveFirst!: (v: GetMetaTemplatesResponse) => void
    mockListTemplates
      .mockImplementationOnce(() => new Promise(r => { resolveFirst = r }))
      .mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS]))

    const { rerender } = renderPicker({ open: true })

    // Fechar e reabrir
    rerender(
      <MetaTemplatePicker companyId={COMPANY} instanceId={INSTANCE}
        open={false} sending={false} onClose={defaultOnClose} onSend={defaultOnSend} />
    )
    rerender(
      <MetaTemplatePicker companyId={COMPANY} instanceId={INSTANCE}
        open={true} sending={false} onClose={defaultOnClose} onSend={defaultOnSend} />
    )

    // 2ª load resolve com simple_template
    await waitFor(() => expect(screen.getByText('simple_template')).toBeTruthy())

    // Resolver 1ª load stale com hello_world
    await act(async () => { resolveFirst(makeListResp([TMPL_POSITIONAL])) })

    // hello_world NÃO deve aparecer (stale)
    expect(screen.queryByText('hello_world')).toBeNull()
  })
})

// =============================================================================
// Filtro, listagem e identidade
// =============================================================================

describe('MetaTemplatePicker — filtro e listagem', () => {
  beforeEach(async () => {
    mockListTemplates.mockResolvedValueOnce(
      makeListResp([TMPL_POSITIONAL, TMPL_UNSUPPORTED, TMPL_NO_PARAMS])
    )
    renderPicker()
    await waitFor(() => screen.getByText('hello_world'))
  })

  it('TP-10: supported=false NÃO aparece na lista', () => {
    expect(screen.queryByText('promo_image')).toBeNull()
  })

  it('TP-11: name, language e category aparecem para template suportado', () => {
    expect(screen.getByText('hello_world')).toBeTruthy()
    // language e category aparecem juntos
    expect(screen.getByText('pt_BR · UTILITY')).toBeTruthy()
  })
})

// =============================================================================
// Seleção e parâmetros
// =============================================================================

describe('MetaTemplatePicker — seleção e parâmetros', () => {
  it('TP-12: seleção de template BODY cria input de parâmetro', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_POSITIONAL]))
    renderPicker()
    await waitFor(() => screen.getByText('hello_world'))
    fireEvent.click(screen.getByText('hello_world'))
    expect(screen.getByLabelText('Parâmetro BODY 1')).toBeTruthy()
    expect(screen.getByLabelText('Parâmetro BODY 2')).toBeTruthy()
  })

  it('TP-13: template com HEADER e BODY gera inputs separados', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NAMED]))
    renderPicker()
    await waitFor(() => screen.getByText('order_confirmation'))
    fireEvent.click(screen.getByText('order_confirmation'))
    expect(screen.getByLabelText('Parâmetro HEADER order_id')).toBeTruthy()
    expect(screen.getByLabelText('Parâmetro BODY name')).toBeTruthy()
  })

  it('TP-14: POSITIONAL — placeholder usa key numérica como fallback', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_POSITIONAL]))
    renderPicker()
    await waitFor(() => screen.getByText('hello_world'))
    fireEvent.click(screen.getByText('hello_world'))
    // example 'João' e '12345' usados como placeholder
    const input1 = screen.getByLabelText('Parâmetro BODY 1') as HTMLInputElement
    expect(input1.placeholder).toBe('João')
  })

  it('TP-15: NAMED — placeholder usa key nomeada', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NAMED]))
    renderPicker()
    await waitFor(() => screen.getByText('order_confirmation'))
    fireEvent.click(screen.getByText('order_confirmation'))
    const inputName = screen.getByLabelText('Parâmetro BODY name') as HTMLInputElement
    expect(inputName.placeholder).toBe('Maria')
  })

  it('TP-16: example usado como placeholder — NÃO como valor pré-preenchido', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_POSITIONAL]))
    renderPicker()
    await waitFor(() => screen.getByText('hello_world'))
    fireEvent.click(screen.getByText('hello_world'))
    const input = screen.getByLabelText('Parâmetro BODY 1') as HTMLInputElement
    // Valor (value) deve ser vazio — não pré-preenchido com example
    expect(input.value).toBe('')
    // Placeholder sim
    expect(input.placeholder).toBe('João')
  })

  it('TP-17: template sem parâmetros → botão Enviar habilitado após seleção', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS]))
    renderPicker()
    await waitFor(() => screen.getByText('simple_template'))
    fireEvent.click(screen.getByText('simple_template'))
    const btn = screen.getByRole('button', { name: /enviar template/i })
    expect(btn).toHaveProperty('disabled', false)
  })

  it('TP-18: campo com somente whitespace → botão Enviar desabilitado', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_POSITIONAL]))
    renderPicker()
    await waitFor(() => screen.getByText('hello_world'))
    fireEvent.click(screen.getByText('hello_world'))
    const input1 = screen.getByLabelText('Parâmetro BODY 1')
    const input2 = screen.getByLabelText('Parâmetro BODY 2')
    fireEvent.change(input1, { target: { value: '   ' } })
    fireEvent.change(input2, { target: { value: 'valor' } })
    expect(screen.getByRole('button', { name: /enviar template/i })).toHaveProperty('disabled', true)
  })
})

// =============================================================================
// Preview
// =============================================================================

describe('MetaTemplatePicker — preview', () => {
  it('TP-19: preview BODY reflete valor digitado', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_POSITIONAL]))
    renderPicker()
    await waitFor(() => screen.getByText('hello_world'))
    fireEvent.click(screen.getByText('hello_world'))
    fireEvent.change(screen.getByLabelText('Parâmetro BODY 1'), { target: { value: 'Carlos' } })
    fireEvent.change(screen.getByLabelText('Parâmetro BODY 2'), { target: { value: '99999' } })
    await waitFor(() => {
      const preview = screen.getByTestId('preview-body')
      expect(preview.textContent).toContain('Carlos')
      expect(preview.textContent).toContain('99999')
    })
  })

  it('TP-20: preview HEADER reflete valor digitado (namespace independente do BODY)', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NAMED]))
    renderPicker()
    await waitFor(() => screen.getByText('order_confirmation'))
    fireEvent.click(screen.getByText('order_confirmation'))
    fireEvent.change(screen.getByLabelText('Parâmetro HEADER order_id'), { target: { value: 'ORD-001' } })
    await waitFor(() => {
      const header = screen.getByTestId('preview-header')
      expect(header.textContent).toContain('ORD-001')
    })
  })

  it('TP-21: footer estático exibido sem input', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NAMED]))
    renderPicker()
    await waitFor(() => screen.getByText('order_confirmation'))
    fireEvent.click(screen.getByText('order_confirmation'))
    await waitFor(() => {
      const footer = screen.getByTestId('preview-footer')
      expect(footer.textContent).toBe('Equipe de suporte')
    })
    // Nenhum input de footer
    expect(screen.queryByLabelText(/Parâmetro FOOTER/i)).toBeNull()
  })

  it('TP-22: HEADER e BODY têm namespaces independentes — valor BODY não afeta preview HEADER', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NAMED]))
    renderPicker()
    await waitFor(() => screen.getByText('order_confirmation'))
    fireEvent.click(screen.getByText('order_confirmation'))
    // Preencher HEADER
    fireEvent.change(screen.getByLabelText('Parâmetro HEADER order_id'), { target: { value: 'ORD-XYZ' } })
    // Preencher BODY
    fireEvent.change(screen.getByLabelText('Parâmetro BODY name'), { target: { value: 'Ana' } })
    await waitFor(() => {
      // Preview HEADER usa somente o namespace HEADER
      expect(screen.getByTestId('preview-header').textContent).toContain('ORD-XYZ')
      expect(screen.getByTestId('preview-header').textContent).not.toContain('Ana')
      // Preview BODY usa somente o namespace BODY
      expect(screen.getByTestId('preview-body').textContent).toContain('Ana')
      expect(screen.getByTestId('preview-body').textContent).not.toContain('ORD-XYZ')
    })
  })
})

// =============================================================================
// Ações e envio
// =============================================================================

describe('MetaTemplatePicker — ações', () => {
  it('TP-23: Cancelar chama onClose', async () => {
    const onClose = vi.fn()
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_POSITIONAL]))
    render(
      <MetaTemplatePicker companyId={COMPANY} instanceId={INSTANCE}
        open={true} sending={false} onClose={onClose} onSend={defaultOnSend} />
    )
    await waitFor(() => screen.getByText('hello_world'))
    fireEvent.click(screen.getByText('Cancelar'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('TP-24: sending=true → botão Enviar desabilitado mesmo com template e params completos', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS]))
    renderPicker({ sending: true })
    await waitFor(() => screen.getByText('simple_template'))
    fireEvent.click(screen.getByText('simple_template'))
    expect(screen.getByRole('button', { name: /enviar template/i })).toHaveProperty('disabled', true)
  })

  it('TP-25: erro de listagem → mensagem de erro visível + botão Tentar novamente', async () => {
    mockListTemplates.mockRejectedValueOnce(new Error('network_error'))
    renderPicker()
    await waitFor(() => screen.getByText(/Tentar novamente/i))
    expect(screen.queryByText('hello_world')).toBeNull()
  })

  it('TP-26: clicar Tentar novamente reinicia carregamento', async () => {
    mockListTemplates
      .mockRejectedValueOnce(new Error('network_error'))
      .mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS]))
    renderPicker()
    await waitFor(() => screen.getByText(/Tentar novamente/i))
    fireEvent.click(screen.getByText('Tentar novamente'))
    await waitFor(() => screen.getByText('simple_template'))
    expect(mockListTemplates).toHaveBeenCalledTimes(2)
  })

  it('TP-27: onSend recebe template completo e parameterValues corretos', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS]))
    render(
      <MetaTemplatePicker companyId={COMPANY} instanceId={INSTANCE}
        open={true} sending={false} onClose={defaultOnClose} onSend={onSend} />
    )
    await waitFor(() => screen.getByText('simple_template'))
    fireEvent.click(screen.getByText('simple_template'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend).toHaveBeenCalledTimes(1)
    const [tmpl, params] = onSend.mock.calls[0] as [MetaWhatsAppTemplate, MetaTemplateParameterValues]
    expect(tmpl.name).toBe('simple_template')
    expect(tmpl.language).toBe('en_US')
    expect(params).toEqual({ body: {} })
  })

  it('TP-28: onSend NÃO recebe to, wa_id, recipient ou qualquer campo proibido', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS]))
    render(
      <MetaTemplatePicker companyId={COMPANY} instanceId={INSTANCE}
        open={true} sending={false} onClose={defaultOnClose} onSend={onSend} />
    )
    await waitFor(() => screen.getByText('simple_template'))
    fireEvent.click(screen.getByText('simple_template'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    const [tmpl, params] = onSend.mock.calls[0] as [Record<string, unknown>, Record<string, unknown>]
    expect(tmpl).not.toHaveProperty('to')
    expect(tmpl).not.toHaveProperty('wa_id')
    expect(tmpl).not.toHaveProperty('recipient')
    expect(params).not.toHaveProperty('to')
    expect(params).not.toHaveProperty('wa_id')
  })
})

// =============================================================================
// MTP-01..13 — MVP4B: HEADER media templates
// =============================================================================

describe('MetaTemplatePicker — MVP4B media header', () => {
  it('MTP-01: template textual → MetaMediaAssetSelector NÃO renderizado', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS]))
    renderPicker()
    await waitFor(() => screen.getByText('simple_template'))
    fireEvent.click(screen.getByText('simple_template'))
    expect(screen.queryByTestId('mas-mock-image')).toBeNull()
    expect(screen.queryByTestId('mas-mock-video')).toBeNull()
    expect(screen.queryByTestId('mas-mock-document')).toBeNull()
  })

  it('MTP-02: template textual → canSend depende apenas de params (não de asset)', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS]))
    renderPicker()
    await waitFor(() => screen.getByText('simple_template'))
    fireEvent.click(screen.getByText('simple_template'))
    const sendBtn = screen.getByRole('button', { name: /enviar template/i }) as HTMLButtonElement
    expect(sendBtn.disabled).toBe(false)  // sem parâmetros → habilitado
  })

  it('MTP-03: template textual → onSend 3º arg undefined (não passa asset)', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('simple_template'))
    fireEvent.click(screen.getByText('simple_template'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend).toHaveBeenCalledTimes(1)
    const args = onSend.mock.calls[0] as unknown[]
    // 3º arg deve ser undefined (ou ausente)
    expect(args[2]).toBeUndefined()
  })

  it('MTP-04: template IMAGE → MetaMediaAssetSelector renderizado com mediaFormat=IMAGE', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_IMAGE]))
    renderPicker()
    await waitFor(() => screen.getByText('promo_with_image'))
    fireEvent.click(screen.getByText('promo_with_image'))
    expect(screen.getByTestId('mas-mock-image')).toBeTruthy()
  })

  it('MTP-05: template IMAGE sem asset selecionado → botão Enviar desabilitado', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_IMAGE]))
    renderPicker()
    await waitFor(() => screen.getByText('promo_with_image'))
    fireEvent.click(screen.getByText('promo_with_image'))
    const sendBtn = screen.getByRole('button', { name: /enviar template/i }) as HTMLButtonElement
    expect(sendBtn.disabled).toBe(true)
  })

  it('MTP-06: template IMAGE com asset selecionado → botão Enviar habilitado', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_IMAGE]))
    renderPicker()
    await waitFor(() => screen.getByText('promo_with_image'))
    fireEvent.click(screen.getByText('promo_with_image'))
    // Selecionar asset via mock
    fireEvent.click(screen.getByTestId('mas-select-btn'))
    const sendBtn = screen.getByRole('button', { name: /enviar template/i }) as HTMLButtonElement
    expect(sendBtn.disabled).toBe(false)
  })

  it('MTP-07: onSend recebe asset id como 3º arg (somente id, nenhum campo proibido)', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_IMAGE]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('promo_with_image'))
    fireEvent.click(screen.getByText('promo_with_image'))
    fireEvent.click(screen.getByTestId('mas-select-btn'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend).toHaveBeenCalledTimes(1)
    const args = onSend.mock.calls[0] as unknown[]
    expect(args[2]).toBe('cml:mock-image-asset-00000000-0000-0000-0000-000000000000')
    // Garantir que 3º arg seja apenas string (id), sem campos extras
    expect(typeof args[2]).toBe('string')
  })

  it('MTP-08: template VIDEO → MetaMediaAssetSelector com mediaFormat=VIDEO; canSend segue mesma lógica', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_VIDEO]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('promo_with_video'))
    fireEvent.click(screen.getByText('promo_with_video'))
    expect(screen.getByTestId('mas-mock-video')).toBeTruthy()

    // Sem asset → desabilitado
    expect((screen.getByRole('button', { name: /enviar template/i }) as HTMLButtonElement).disabled).toBe(true)

    // Selecionar → habilitado; onSend com id correto
    fireEvent.click(screen.getByTestId('mas-select-btn'))
    expect((screen.getByRole('button', { name: /enviar template/i }) as HTMLButtonElement).disabled).toBe(false)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect((onSend.mock.calls[0] as unknown[])[2]).toBe('cml:mock-video-asset-00000000-0000-0000-0000-000000000000')
  })

  it('MTP-09: template DOCUMENT → MetaMediaAssetSelector com mediaFormat=DOCUMENT', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_DOCUMENT]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('promo_with_doc'))
    fireEvent.click(screen.getByText('promo_with_doc'))
    expect(screen.getByTestId('mas-mock-document')).toBeTruthy()

    fireEvent.click(screen.getByTestId('mas-select-btn'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect((onSend.mock.calls[0] as unknown[])[2]).toBe('cml:mock-document-asset-00000000-0000-0000-0000-000000000000')
  })

  it('MTP-10: trocar de template IMAGE→NO_PARAMS → asset limpo; sem seletor', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_IMAGE, TMPL_NO_PARAMS]))
    renderPicker()
    await waitFor(() => screen.getByText('promo_with_image'))

    // Selecionar IMAGE
    fireEvent.click(screen.getByText('promo_with_image'))
    fireEvent.click(screen.getByTestId('mas-select-btn'))

    // Asset selecionado visível no mock
    expect(screen.getByTestId('mas-selected-value').textContent).toBe('cml:mock-image-asset-00000000-0000-0000-0000-000000000000')

    // Trocar para template textual
    fireEvent.click(screen.getByText('simple_template'))

    // Seletor não aparece
    expect(screen.queryByTestId('mas-mock-image')).toBeNull()
  })

  it('MTP-11: trocar de template IMAGE → DOCUMENT → asset limpo para DOCUMENT', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_IMAGE, TMPL_DOCUMENT]))
    renderPicker()
    await waitFor(() => screen.getByText('promo_with_image'))

    // Selecionar IMAGE e escolher asset
    fireEvent.click(screen.getByText('promo_with_image'))
    fireEvent.click(screen.getByTestId('mas-select-btn'))

    // Trocar para DOCUMENT — asset anterior deve ser limpo
    fireEvent.click(screen.getByText('promo_with_doc'))

    expect(screen.getByTestId('mas-mock-document')).toBeTruthy()
    // selectedPickerId no mock deve ser '' (limpo)
    expect(screen.getByTestId('mas-selected-value').textContent).toBe('')
  })

  it('MTP-12: template IMAGE→DOCUMENT não reaproveita asset anterior no onSend', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_IMAGE, TMPL_DOCUMENT]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('promo_with_image'))

    fireEvent.click(screen.getByText('promo_with_image'))
    fireEvent.click(screen.getByTestId('mas-select-btn'))  // seleciona asset IMAGE

    // Trocar para DOCUMENT (asset limpo)
    fireEvent.click(screen.getByText('promo_with_doc'))

    // Sem selecionar novo asset → botão desabilitado
    expect((screen.getByRole('button', { name: /enviar template/i }) as HTMLButtonElement).disabled).toBe(true)

    // Selecionar asset DOCUMENT
    fireEvent.click(screen.getByTestId('mas-select-btn'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })

    // 3º arg deve ser id de DOCUMENT, NÃO de IMAGE
    expect((onSend.mock.calls[0] as unknown[])[2]).toBe('cml:mock-document-asset-00000000-0000-0000-0000-000000000000')
    expect((onSend.mock.calls[0] as unknown[])[2]).not.toBe('cml:mock-image-asset-00000000-0000-0000-0000-000000000000')
  })

  it('MTP-13: Cancelar não chama onSend', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    const onClose = vi.fn()
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_IMAGE]))
    renderPicker({ onSend, onClose })
    await waitFor(() => screen.getByText('promo_with_image'))
    fireEvent.click(screen.getByText('promo_with_image'))
    fireEvent.click(screen.getByTestId('mas-select-btn'))

    // Cancelar sem enviar
    fireEvent.click(screen.getByRole('button', { name: /cancelar/i }))
    expect(onSend).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

// =============================================================================
// FE-QR-01..10 — MVP4C.2C QUICK_REPLY preview
// =============================================================================

describe('MetaTemplatePicker — MVP4C.2C QUICK_REPLY', () => {
  it('FE-QR-01: QR único aparece como chip read-only', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_QR_SINGLE]))
    renderPicker()
    await waitFor(() => screen.getByText('confirm_quick_reply'))
    fireEvent.click(screen.getByText('confirm_quick_reply'))
    expect(screen.getByTestId('preview-buttons')).toBeTruthy()
    expect(screen.getByTestId('preview-button-0').textContent).toBe('Sim')
  })

  it('FE-QR-02: múltiplos QR aparecem na ordem de index', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_QR_MULTI]))
    renderPicker()
    await waitFor(() => screen.getByText('choose_option'))
    fireEvent.click(screen.getByText('choose_option'))
    const chips = screen.getByTestId('preview-buttons').querySelectorAll('[data-testid^="preview-button-"]')
    expect(Array.from(chips).map(el => el.getAttribute('data-testid'))).toEqual([
      'preview-button-0',
      'preview-button-1',
      'preview-button-2',
    ])
    expect(Array.from(chips).map(el => el.textContent)).toEqual(['Sim', 'Talvez', 'Não'])
  })

  it('FE-QR-03: nenhum input de QR', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_QR_SINGLE]))
    renderPicker()
    await waitFor(() => screen.getByText('confirm_quick_reply'))
    fireEvent.click(screen.getByText('confirm_quick_reply'))
    const preview = screen.getByTestId('preview-buttons')
    expect(preview.querySelector('input')).toBeNull()
    expect(preview.querySelector('button')).toBeNull()
    expect(preview.querySelector('a')).toBeNull()
    expect(screen.queryByLabelText(/payload|QUICK_REPLY|botão/i)).toBeNull()
  })

  it('FE-QR-04: payload não aparece no DOM', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_QR_SINGLE]))
    const { container } = renderPicker()
    await waitFor(() => screen.getByText('confirm_quick_reply'))
    fireEvent.click(screen.getByText('confirm_quick_reply'))
    expect(container.textContent).not.toContain('secret-qr-payload')
    expect(container.textContent).not.toContain('lovoo:qr:v1')
    expect(container.textContent).not.toContain('payload')
  })

  it('FE-QR-05: send de QR sem BODY params usa contrato anterior, sem buttons/payload', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_QR_SINGLE]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('confirm_quick_reply'))
    fireEvent.click(screen.getByText('confirm_quick_reply'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend).toHaveBeenCalledTimes(1)
    const [tmpl, params, asset] = onSend.mock.calls[0] as [
      MetaWhatsAppTemplate,
      MetaTemplateParameterValues,
      string | undefined,
    ]
    expect(tmpl.name).toBe('confirm_quick_reply')
    expect(tmpl.language).toBe('pt_BR')
    expect(params).toEqual({ body: {} })
    expect(params).not.toHaveProperty('buttons')
    expect(params).not.toHaveProperty('payload')
    expect(asset).toBeUndefined()
  })

  it('FE-QR-06: BODY param + QR → somente input de BODY', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_QR_BODY_PARAM]))
    renderPicker()
    await waitFor(() => screen.getByText('greet_and_confirm'))
    fireEvent.click(screen.getByText('greet_and_confirm'))
    expect(screen.getByLabelText('Parâmetro BODY name')).toBeTruthy()
    expect(screen.queryByLabelText(/HEADER/)).toBeNull()
    expect(screen.getByTestId('preview-button-0').textContent).toBe('Ok')
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
  })

  it('FE-QR-07: media + QR → seletor existente + chips, sem duplicar mídia', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_IMAGE_QR]))
    renderPicker()
    await waitFor(() => screen.getByText('promo_image_qr'))
    fireEvent.click(screen.getByText('promo_image_qr'))
    expect(screen.getByTestId('mas-mock-image')).toBeTruthy()
    expect(screen.getByTestId('preview-body').textContent).toBe('Confira nossa promoção!')
    expect(screen.getByTestId('preview-footer').textContent).toBe('Oferta limitada')
    expect(screen.getByTestId('preview-button-0').textContent).toBe('Quero')
    expect(screen.queryAllByTestId('mas-mock-image')).toHaveLength(1)
  })

  it('FE-QR-07b: IMAGE + QR sem asset → Enviar desabilitado', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_IMAGE_QR]))
    renderPicker()
    await waitFor(() => screen.getByText('promo_image_qr'))
    fireEvent.click(screen.getByText('promo_image_qr'))
    expect((screen.getByRole('button', { name: /enviar template/i }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('FE-QR-07c: IMAGE + QR com asset → onSend asset + { body: {} } sem buttons/payload', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_IMAGE_QR]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('promo_image_qr'))
    fireEvent.click(screen.getByText('promo_image_qr'))
    fireEvent.click(screen.getByTestId('mas-select-btn'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend).toHaveBeenCalledTimes(1)
    const [tmpl, params, asset] = onSend.mock.calls[0] as [
      MetaWhatsAppTemplate,
      MetaTemplateParameterValues,
      string | undefined,
    ]
    expect(tmpl.name).toBe('promo_image_qr')
    expect(params).toEqual({ body: {} })
    expect(params).not.toHaveProperty('buttons')
    expect(params).not.toHaveProperty('payload')
    expect(asset).toBe('cml:mock-image-asset-00000000-0000-0000-0000-000000000000')
    expect(JSON.stringify(onSend.mock.calls[0])).not.toContain('payload')
  })

  it('FE-QR-07d: VIDEO + QR supported=true → seletor VIDEO + chip (comportamento atual)', async () => {
    const tmplVideoQr: MetaWhatsAppTemplate = {
      ...TMPL_IMAGE_QR,
      id: 'tpl-video-qr-4d',
      name: 'promo_video_qr',
      header_media_format: 'VIDEO',
      components: [
        { type: 'HEADER', format: 'VIDEO' },
        { type: 'BODY', text: 'Confira nossa promoção!' },
      ],
    }
    mockListTemplates.mockResolvedValueOnce(makeListResp([tmplVideoQr]))
    renderPicker()
    await waitFor(() => screen.getByText('promo_video_qr'))
    fireEvent.click(screen.getByText('promo_video_qr'))
    expect(screen.getByTestId('mas-mock-video')).toBeTruthy()
    expect(screen.getByTestId('preview-button-0').textContent).toBe('Quero')
  })

  it('FE-QR-08: A→B e B→A sem estado stale', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_POSITIONAL, TMPL_QR_SINGLE]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('hello_world'))

    fireEvent.click(screen.getByText('hello_world'))
    fireEvent.change(screen.getByLabelText('Parâmetro BODY 1'), { target: { value: 'Carlos' } })
    fireEvent.change(screen.getByLabelText('Parâmetro BODY 2'), { target: { value: '99999' } })

    fireEvent.click(screen.getByText('confirm_quick_reply'))
    expect(screen.queryByLabelText('Parâmetro BODY 1')).toBeNull()
    expect(screen.getByTestId('preview-button-0')).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[0][1]).toEqual({ body: {} })
    expect(JSON.stringify(onSend.mock.calls[0][1])).not.toContain('Carlos')

    fireEvent.click(screen.getByText('hello_world'))
    expect(screen.getByLabelText('Parâmetro BODY 1')).toHaveProperty('value', '')
    expect(screen.getByLabelText('Parâmetro BODY 2')).toHaveProperty('value', '')
    expect(screen.queryByTestId('preview-buttons')).toBeNull()
  })

  it('FE-QR-09: template supported=false não aparece', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_QR_SINGLE, TMPL_URL_UNSUPPORTED]))
    renderPicker()
    await waitFor(() => screen.getByText('confirm_quick_reply'))
    expect(screen.queryByText('see_website')).toBeNull()
  })

  it('FE-QR-10: text/media existentes sem regressão', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NO_PARAMS, TMPL_IMAGE]))
    renderPicker()
    await waitFor(() => screen.getByText('simple_template'))
    fireEvent.click(screen.getByText('simple_template'))
    expect(screen.getByTestId('preview-body').textContent).toBe('Olá! Bem-vindo.')
    expect(screen.queryByTestId('preview-buttons')).toBeNull()
    expect(screen.queryByTestId('mas-mock-image')).toBeNull()

    fireEvent.click(screen.getByText('promo_with_image'))
    expect(screen.getByTestId('mas-mock-image')).toBeTruthy()
    expect(screen.getByTestId('preview-body').textContent).toBe('Confira nossa promoção!')
    expect(screen.queryByTestId('preview-buttons')).toBeNull()
  })
})

// =============================================================================
// FE-URL-01.. — MVP4C.3C dynamic URL suffix
// =============================================================================

const TMPL_URL_DYNAMIC: MetaWhatsAppTemplate = {
  id:                  'tpl-url-dyn-030',
  name:                'lovoo_e2e_url_dynamic',
  language:            'en',
  status:              'APPROVED',
  category:            'MARKETING',
  parameter_format:    'POSITIONAL',
  header_media_format: null,
  buttons:             [{
    index: 0, type: 'URL', text: 'Abrir teste',
    url: 'https://example.com/test/{{1}}', url_kind: 'dynamic',
  }],
  components:          [
    { type: 'BODY', text: 'Esta é uma mensagem de teste do botão URL dinâmico.' },
    { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Abrir teste', url: 'https://example.com/test/{{1}}' }] },
  ],
  parameters:          [],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_URL_DYNAMIC_B: MetaWhatsAppTemplate = {
  ...TMPL_URL_DYNAMIC,
  id:   'tpl-url-dyn-031',
  name: 'lovoo_e2e_url_dynamic_b',
  buttons: [{
    index: 0, type: 'URL', text: 'Outro teste',
    url: 'https://example.com/other/{{1}}', url_kind: 'dynamic',
  }],
}

const TMPL_BODY_AND_URL: MetaWhatsAppTemplate = {
  ...TMPL_URL_DYNAMIC,
  id:   'tpl-url-dyn-032',
  name: 'order_url_dynamic',
  components: [
    { type: 'BODY', text: 'Pedido {{1}}' },
    { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Abrir teste', url: 'https://example.com/test/{{1}}' }] },
  ],
  parameters: [
    { component: 'BODY', key: '1', position: 1, example: '99' },
  ],
}

describe('MetaTemplatePicker — MVP4C.3C dynamic URL', () => {
  it('FE-URL-01: label, prefixo read-only, 1 input; prefixo não é link', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_URL_DYNAMIC]))
    renderPicker()
    await waitFor(() => screen.getByText('lovoo_e2e_url_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_dynamic'))

    expect(screen.getByTestId('preview-url-label').textContent).toBe('Abrir teste')
    expect(screen.getByTestId('preview-url-prefix').textContent).toBe('https://example.com/test/')
    expect(screen.getByTestId('preview-url-prefix').closest('a')).toBeNull()
    expect(screen.getAllByTestId('url-suffix-0')).toHaveLength(1)
    expect(screen.getByLabelText('Sufixo do botão URL 0')).toHaveProperty('value', '')
  })

  it('FE-URL-02: vazio e whitespace desabilitam Enviar; suffix habilita', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_URL_DYNAMIC]))
    renderPicker()
    await waitFor(() => screen.getByText('lovoo_e2e_url_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_dynamic'))

    const send = () => screen.getByRole('button', { name: /enviar template/i })
    expect(send()).toHaveProperty('disabled', true)

    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: '   ' } })
    expect(send()).toHaveProperty('disabled', true)

    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: '12345' } })
    expect(send()).toHaveProperty('disabled', false)
  })

  it('FE-URL-03: onSend recebe só suffix; sem URL completa/buttons/components/payload', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_URL_DYNAMIC]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('lovoo_e2e_url_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_dynamic'))
    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: '12345' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })

    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend.mock.calls[0][0].name).toBe('lovoo_e2e_url_dynamic')
    expect(onSend.mock.calls[0][1]).toEqual({ body: {}, url: { '0': '12345' } })
    const pv = JSON.stringify(onSend.mock.calls[0][1])
    expect(pv).not.toContain('https://example.com/test/12345')
    expect(pv).not.toContain('https://example.com/test/{{1}}')
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('buttons')
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('components')
    expect(pv).not.toContain('payload')
    expect(pv).not.toContain('lovoo:qr:v1')
  })

  it('FE-URL-04: BODY params + URL coexistem', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_BODY_AND_URL]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('order_url_dynamic'))
    fireEvent.click(screen.getByText('order_url_dynamic'))
    fireEvent.change(screen.getByLabelText('Parâmetro BODY 1'), { target: { value: '99' } })
    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: '99' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[0][1]).toEqual({ body: { '1': '99' }, url: { '0': '99' } })
  })

  it('FE-URL-05: URL → text limpa url; text → URL inicia vazio; URL A → URL B limpa suffix', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([
      TMPL_URL_DYNAMIC, TMPL_NO_PARAMS, TMPL_URL_DYNAMIC_B,
    ]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('lovoo_e2e_url_dynamic'))

    fireEvent.click(screen.getByText('lovoo_e2e_url_dynamic'))
    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: '12345' } })

    fireEvent.click(screen.getByText('simple_template'))
    expect(screen.queryByLabelText('Sufixo do botão URL 0')).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[0][1]).toEqual({ body: {} })
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('url')
    expect(JSON.stringify(onSend.mock.calls[0][1])).not.toContain('12345')

    fireEvent.click(screen.getByText('lovoo_e2e_url_dynamic'))
    expect(screen.getByLabelText('Sufixo do botão URL 0')).toHaveProperty('value', '')
    expect(screen.getByRole('button', { name: /enviar template/i })).toHaveProperty('disabled', true)

    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: '12345' } })
    fireEvent.click(screen.getByText('lovoo_e2e_url_dynamic_b'))
    expect(screen.getByLabelText('Sufixo do botão URL 0')).toHaveProperty('value', '')
    expect(screen.getByRole('button', { name: /enviar template/i })).toHaveProperty('disabled', true)
  })

  it('FE-URL-06: QR sem input URL; media intacta; static unsupported ausente', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([
      TMPL_QR_SINGLE, TMPL_IMAGE, TMPL_URL_UNSUPPORTED, TMPL_URL_DYNAMIC,
    ]))
    renderPicker()
    await waitFor(() => screen.getByText('confirm_quick_reply'))
    expect(screen.queryByText('see_website')).toBeNull()

    fireEvent.click(screen.getByText('confirm_quick_reply'))
    expect(screen.getByTestId('preview-button-0')).toBeTruthy()
    expect(screen.queryByLabelText('Sufixo do botão URL 0')).toBeNull()
    expect(screen.queryByTestId('preview-url-button')).toBeNull()

    fireEvent.click(screen.getByText('promo_with_image'))
    expect(screen.getByTestId('mas-mock-image')).toBeTruthy()
    expect(screen.queryByLabelText('Sufixo do botão URL 0')).toBeNull()

    fireEvent.click(screen.getByText('lovoo_e2e_url_dynamic'))
    expect(screen.getByLabelText('Sufixo do botão URL 0')).toBeTruthy()
    expect(screen.queryByTestId('preview-buttons')).toBeNull()
    expect(screen.queryByTestId('mas-mock-image')).toBeNull()
  })

  it('FE-URL-07: suffix com espaços laterais é enviado sem trim', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_URL_DYNAMIC]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('lovoo_e2e_url_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_dynamic'))
    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: ' 12345 ' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[0][1]).toEqual({ body: {}, url: { '0': ' 12345 ' } })
  })
})

// =============================================================================
// FE-URL-PHONE-01.. — MVP4C.8.A3 dynamic URL + PHONE_NUMBER suffix
// =============================================================================

const TMPL_DYN_URL_PHONE: MetaWhatsAppTemplate = {
  id:                  'tpl-4c8a3-url-phone',
  name:                'lovoo_e2e_url_phone_dynamic',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'MARKETING',
  parameter_format:    'POSITIONAL',
  header_media_format: null,
  buttons:             [
    {
      index: 0, type: 'URL', text: 'Abrir link',
      url: 'https://example.com/pedido/{{1}}', url_kind: 'dynamic',
    },
    { index: 1, type: 'PHONE_NUMBER', text: 'Ligar' },
  ],
  components:          [
    { type: 'BODY', text: 'Escolha' },
    {
      type: 'BUTTONS',
      buttons: [
        { type: 'URL', text: 'Abrir link', url: 'https://example.com/pedido/{{1}}' },
        { type: 'PHONE_NUMBER', text: 'Ligar' },
      ],
    },
  ],
  parameters:          [],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_PHONE_DYN_URL: MetaWhatsAppTemplate = {
  ...TMPL_DYN_URL_PHONE,
  id:   'tpl-4c8a3-phone-url',
  name: 'lovoo_e2e_phone_url_dynamic',
  buttons: [
    { index: 0, type: 'PHONE_NUMBER', text: 'Ligar' },
    {
      index: 1, type: 'URL', text: 'Abrir link',
      url: 'https://example.com/pedido/{{1}}', url_kind: 'dynamic',
    },
  ],
}

const TMPL_STATIC_URL_PHONE: MetaWhatsAppTemplate = {
  id:                  'tpl-4c7-url-phone',
  name:                'lovoo_e2e_url_phone_static',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'MARKETING',
  parameter_format:    'POSITIONAL',
  header_media_format: null,
  buttons:             [
    {
      index: 0, type: 'URL', text: 'Abrir site',
      url: 'https://example.com/loja', url_kind: 'static',
    },
    { index: 1, type: 'PHONE_NUMBER', text: 'Ligar' },
  ],
  components:          [{ type: 'BODY', text: 'Escolha' }],
  parameters:          [],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_QR_PHONE: MetaWhatsAppTemplate = {
  id:                  'tpl-4c6-qr-phone',
  name:                'confirm_and_call',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'UTILITY',
  parameter_format:    'POSITIONAL',
  header_media_format: null,
  buttons:             [
    { index: 0, type: 'QUICK_REPLY', text: 'Sim' },
    { index: 1, type: 'PHONE_NUMBER', text: 'Ligar' },
  ],
  components:          [{ type: 'BODY', text: 'Escolha' }],
  parameters:          [],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_DYN_URL_PHONE_QR: MetaWhatsAppTemplate = {
  id:                  'tpl-4c8a3-triple',
  name:                'url_phone_with_qr',
  language:            'pt_BR',
  status:              'APPROVED',
  category:            'MARKETING',
  parameter_format:    'POSITIONAL',
  header_media_format: null,
  buttons:             [
    { index: 0, type: 'QUICK_REPLY', text: 'Sim' },
    {
      index: 1, type: 'URL', text: 'Abrir link',
      url: 'https://example.com/pedido/{{1}}', url_kind: 'dynamic',
    },
    { index: 2, type: 'PHONE_NUMBER', text: 'Ligar' },
  ],
  components:          [{ type: 'BODY', text: 'Escolha' }],
  parameters:          [],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_DYN_URL_PHONE_BODY: MetaWhatsAppTemplate = {
  ...TMPL_DYN_URL_PHONE,
  id:   'tpl-4c8a3-url-phone-body',
  name: 'order_url_phone_dynamic',
  components: [
    { type: 'BODY', text: 'Pedido {{1}}' },
    {
      type: 'BUTTONS',
      buttons: [
        { type: 'URL', text: 'Abrir link', url: 'https://example.com/pedido/{{1}}' },
        { type: 'PHONE_NUMBER', text: 'Ligar' },
      ],
    },
  ],
  parameters: [
    { component: 'BODY', key: '1', position: 1, example: '99' },
  ],
}

describe('MetaTemplatePicker — MVP4C.8.A3 URL dinâmica + PHONE_NUMBER', () => {
  it('FE-URL-PHONE-01: URL dinâmica individual continua com url["0"]', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_URL_DYNAMIC]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('lovoo_e2e_url_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_dynamic'))
    expect(screen.getByTestId('url-suffix-0')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: '12345' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[0][1]).toEqual({ body: {}, url: { '0': '12345' } })
  })

  it('FE-URL-PHONE-02: URL índice 0 + PHONE índice 1 exibe sufixo', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_DYN_URL_PHONE]))
    renderPicker()
    await waitFor(() => screen.getByText('lovoo_e2e_url_phone_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_phone_dynamic'))

    expect(screen.getByTestId('preview-url-label').textContent).toBe('Abrir link')
    expect(screen.getByTestId('preview-url-prefix').textContent).toBe('https://example.com/pedido/')
    expect(screen.getAllByTestId('url-suffix-0')).toHaveLength(1)
    expect(screen.getByLabelText('Sufixo do botão URL 0')).toHaveProperty('value', '')
    expect(screen.queryByLabelText(/telefone|phone|ligar/i)).toBeNull()
    expect(screen.queryByTestId('url-suffix-1')).toBeNull()
  })

  it('FE-URL-PHONE-03: PHONE índice 0 + URL índice 1 exibe sufixo no índice 1', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_PHONE_DYN_URL]))
    renderPicker()
    await waitFor(() => screen.getByText('lovoo_e2e_phone_url_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_phone_url_dynamic'))

    expect(screen.getByTestId('url-suffix-1')).toBeTruthy()
    expect(screen.getByLabelText('Sufixo do botão URL 1')).toHaveProperty('value', '')
    expect(screen.queryByTestId('url-suffix-0')).toBeNull()
    expect(screen.queryByLabelText(/telefone|phone/i)).toBeNull()
  })

  it('FE-URL-PHONE-04: payload usa url["0"] na primeira ordem; sem phone', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_DYN_URL_PHONE]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('lovoo_e2e_url_phone_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_phone_dynamic'))
    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: 'pedido-123' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })

    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend.mock.calls[0][1]).toEqual({ body: {}, url: { '0': 'pedido-123' } })
    const pv = JSON.stringify(onSend.mock.calls[0][1])
    expect(pv).not.toContain('https://example.com/pedido/pedido-123')
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('phone')
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('phone_number')
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('buttons')
    expect(pv).not.toContain('+55')
    expect(pv).not.toContain('payload')
  })

  it('FE-URL-PHONE-05: payload usa url["1"] na segunda ordem; sem phone', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_PHONE_DYN_URL]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('lovoo_e2e_phone_url_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_phone_url_dynamic'))
    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 1'), { target: { value: 'pedido-123' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })

    expect(onSend.mock.calls[0][1]).toEqual({ body: {}, url: { '1': 'pedido-123' } })
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('phone')
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('phone_number')
    expect(Object.keys(onSend.mock.calls[0][1].url ?? {})).toEqual(['1'])
  })

  it('FE-URL-PHONE-06: sufixo vazio/whitespace bloqueia envio', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_DYN_URL_PHONE]))
    renderPicker()
    await waitFor(() => screen.getByText('lovoo_e2e_url_phone_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_phone_dynamic'))

    const send = () => screen.getByRole('button', { name: /enviar template/i })
    expect(send()).toHaveProperty('disabled', true)

    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: '   ' } })
    expect(send()).toHaveProperty('disabled', true)

    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: 'pedido-123' } })
    expect(send()).toHaveProperty('disabled', false)
  })

  it('FE-URL-PHONE-07: BODY + mix coexistentes; troca limpa índice e sufixo', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([
      TMPL_DYN_URL_PHONE, TMPL_PHONE_DYN_URL, TMPL_DYN_URL_PHONE_BODY,
    ]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('lovoo_e2e_url_phone_dynamic'))

    fireEvent.click(screen.getByText('lovoo_e2e_url_phone_dynamic'))
    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: 'pedido-antigo' } })

    fireEvent.click(screen.getByText('lovoo_e2e_phone_url_dynamic'))
    expect(screen.queryByTestId('url-suffix-0')).toBeNull()
    expect(screen.getByLabelText('Sufixo do botão URL 1')).toHaveProperty('value', '')
    expect(screen.getByRole('button', { name: /enviar template/i })).toHaveProperty('disabled', true)

    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 1'), { target: { value: 'pedido-123' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[0][1]).toEqual({ body: {}, url: { '1': 'pedido-123' } })
    expect(JSON.stringify(onSend.mock.calls[0][1])).not.toContain('pedido-antigo')
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('phone')

    fireEvent.click(screen.getByText('order_url_phone_dynamic'))
    fireEvent.change(screen.getByLabelText('Parâmetro BODY 1'), { target: { value: '99' } })
    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: '99' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[1][1]).toEqual({ body: { '1': '99' }, url: { '0': '99' } })
  })

  it('FE-URL-PHONE-08: URL estática + PHONE sem campo de sufixo', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_STATIC_URL_PHONE]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('lovoo_e2e_url_phone_static'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_phone_static'))

    expect(screen.queryByTestId('preview-url-button')).toBeNull()
    expect(screen.queryByLabelText(/Sufixo do botão URL/)).toBeNull()
    expect(screen.queryByLabelText(/telefone|phone/i)).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[0][1]).toEqual({ body: {} })
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('url')
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('phone')
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('phone_number')
  })

  it('FE-URL-PHONE-09: QR + PHONE permanece sem sufixo e sem campo de telefone', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_QR_PHONE]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('confirm_and_call'))
    fireEvent.click(screen.getByText('confirm_and_call'))

    expect(screen.getByTestId('preview-button-0')).toBeTruthy()
    expect(screen.queryByTestId('preview-url-button')).toBeNull()
    expect(screen.queryByLabelText(/Sufixo do botão URL/)).toBeNull()
    expect(screen.queryByLabelText(/telefone|phone/i)).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[0][1]).toEqual({ body: {} })
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('url')
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('phone')
  })

  it('FE-URL-PHONE-10: URL dinâmica + QR + PHONE pede o sufixo no índice original', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_DYN_URL_PHONE_QR]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('url_phone_with_qr'))
    fireEvent.click(screen.getByText('url_phone_with_qr'))

    expect(screen.getByTestId('preview-url-button')).toBeTruthy()
    expect(screen.getByTestId('preview-button-0')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 1'), { target: { value: 'pedido-1' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[0][1]).toEqual({ body: {}, url: { '1': 'pedido-1' } })
  })
})

const TMPL_QR_DYN_URL: MetaWhatsAppTemplate = {
  id:                  'tpl-4c11-qr-dyn',
  name:                'lovoo_e2e_qr_url_dynamic',
  language:            'en',
  status:              'APPROVED',
  category:            'MARKETING',
  parameter_format:    'POSITIONAL',
  header_media_format: null,
  buttons:             [
    { index: 0, type: 'QUICK_REPLY', text: 'Sim' },
    {
      index: 1, type: 'URL', text: 'Abrir',
      url: 'https://example.com/test/{{1}}', url_kind: 'dynamic',
    },
  ],
  components:          [{ type: 'BODY', text: 'Escolha' }],
  parameters:          [],
  supported:           true,
  unsupported_reason:  null,
}

const TMPL_DYN_URL_QR: MetaWhatsAppTemplate = {
  ...TMPL_QR_DYN_URL,
  id:   'tpl-4c11-dyn-qr',
  name: 'lovoo_e2e_url_qr_dynamic',
  buttons: [
    {
      index: 0, type: 'URL', text: 'Abrir',
      url: 'https://example.com/test/{{1}}', url_kind: 'dynamic',
    },
    { index: 1, type: 'QUICK_REPLY', text: 'Sim' },
  ],
}

describe('MetaTemplatePicker — MVP4C.11 QR + URL dinâmica', () => {
  it('FE-QR-URL-01: QR + URL exibe sufixo no índice 1 e preview QR', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_QR_DYN_URL]))
    renderPicker()
    await waitFor(() => screen.getByText('lovoo_e2e_qr_url_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_qr_url_dynamic'))

    expect(screen.getByTestId('url-suffix-1')).toBeTruthy()
    expect(screen.getByLabelText('Sufixo do botão URL 1')).toHaveProperty('value', '')
    expect(screen.queryByTestId('url-suffix-0')).toBeNull()
    expect(screen.getByTestId('preview-url-prefix').textContent).toBe('https://example.com/test/')
    expect(screen.getByTestId('preview-button-0').textContent).toBe('Sim')
  })

  it('FE-QR-URL-02: URL + QR exibe sufixo no índice 0 e preview QR', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_DYN_URL_QR]))
    renderPicker()
    await waitFor(() => screen.getByText('lovoo_e2e_url_qr_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_qr_dynamic'))

    expect(screen.getByTestId('url-suffix-0')).toBeTruthy()
    expect(screen.getByLabelText('Sufixo do botão URL 0')).toHaveProperty('value', '')
    expect(screen.queryByTestId('url-suffix-1')).toBeNull()
    expect(screen.getByTestId('preview-button-1').textContent).toBe('Sim')
  })

  it('FE-QR-URL-03: sufixo vazio desabilita envio; preenchido envia url["1"]', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_QR_DYN_URL]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('lovoo_e2e_qr_url_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_qr_url_dynamic'))

    const send = () => screen.getByRole('button', { name: /enviar template/i })
    expect(send()).toHaveProperty('disabled', true)

    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 1'), { target: { value: '   ' } })
    expect(send()).toHaveProperty('disabled', true)

    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 1'), { target: { value: 'e2e-001' } })
    expect(send()).toHaveProperty('disabled', false)

    await act(async () => {
      fireEvent.click(send())
    })
    expect(onSend.mock.calls[0][1]).toEqual({ body: {}, url: { '1': 'e2e-001' } })
    expect(onSend.mock.calls[0][1]).not.toHaveProperty('buttons')
    expect(JSON.stringify(onSend.mock.calls[0][1])).not.toContain('payload')
  })

  it('FE-QR-URL-04: URL + QR envia url["0"]; sem payload', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_DYN_URL_QR]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('lovoo_e2e_url_qr_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_qr_dynamic'))
    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: 'campanha/123' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[0][1]).toEqual({ body: {}, url: { '0': 'campanha/123' } })
    expect(Object.keys(onSend.mock.calls[0][1].url ?? {})).toEqual(['0'])
  })

  it('FE-QR-URL-05: URL dinâmica única continua com url["0"]', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_URL_DYNAMIC]))
    renderPicker({ onSend })
    await waitFor(() => screen.getByText('lovoo_e2e_url_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_dynamic'))
    fireEvent.change(screen.getByLabelText('Sufixo do botão URL 0'), { target: { value: '12345' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[0][1]).toEqual({ body: {}, url: { '0': '12345' } })
  })

  it('FE-QR-URL-06: URL dinâmica + PHONE permanece com sufixo no índice 0', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_DYN_URL_PHONE]))
    renderPicker()
    await waitFor(() => screen.getByText('lovoo_e2e_url_phone_dynamic'))
    fireEvent.click(screen.getByText('lovoo_e2e_url_phone_dynamic'))
    expect(screen.getByTestId('url-suffix-0')).toBeTruthy()
    expect(screen.queryByTestId('preview-buttons')).toBeNull()
  })
})

describe('MetaTemplatePicker — variáveis no nó de automação', () => {
  it('abre a lista ao escolher o template, salva e reabre', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    mockListTemplates.mockResolvedValue(makeListResp([TMPL_NAMED]))
    const { unmount } = render(
      <MetaTemplatePicker
        companyId={COMPANY}
        instanceId={INSTANCE}
        open
        sending={false}
        onClose={vi.fn()}
        onSend={onSend}
        submitLabel="Usar neste nó"
        bindVariables
      />
    )
    await screen.findByText('order_confirmation')
    fireEvent.click(screen.getByText('order_confirmation'))

    const body = screen.getByText('Parâmetro Meta {{name}}').closest('fieldset') as HTMLElement
    expect(within(body).getByRole('button', { name: 'Nome do lead' })).toBeTruthy()
    expect(within(body).getByText('Lead')).toBeTruthy()
    expect(within(body).queryByRole('button', { name: 'Nome da empresa' })).toBeNull()
    fireEvent.click(within(body).getByRole('button', { name: 'Nome do lead' }))

    const header = screen.getByText('Parâmetro Meta {{order_id}}').closest('fieldset') as HTMLElement
    fireEvent.click(within(header).getByRole('button', { name: 'Valor fixo' }))
    fireEvent.change(within(header).getByRole('textbox'), { target: { value: 'PEDIDO' } })

    expect(screen.getByTestId('preview-body').textContent).toContain('[Nome do lead]')
    expect(screen.getByTestId('preview-header').textContent).toContain('PEDIDO')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /enviar template/i }))
    })
    expect(onSend.mock.calls[0][1]).toEqual({
      header: { order_id: 'PEDIDO' },
      body: { name: '{{lead.nome}}' },
    })

    unmount()
    render(
      <MetaTemplatePicker
        companyId={COMPANY}
        instanceId={INSTANCE}
        open
        sending={false}
        onClose={vi.fn()}
        onSend={vi.fn()}
        submitLabel="Usar neste nó"
        bindVariables
        initialTemplateName="order_confirmation"
        initialTemplateLanguage="pt_BR"
        initialParameterValues={{ header: { order_id: 'PEDIDO' }, body: { name: '{{lead.nome}}' } }}
      />
    )
    const reopened = await screen.findByText('Parâmetro Meta {{name}}')
    const reopenedBody = reopened.closest('fieldset') as HTMLElement
    expect(within(reopenedBody).getByRole('button', { name: 'Nome do lead', pressed: true })).toBeTruthy()
    expect(screen.getByDisplayValue('PEDIDO')).toBeTruthy()
  })

  it('o chat manual continua com campo de texto', async () => {
    mockListTemplates.mockResolvedValueOnce(makeListResp([TMPL_NAMED]))
    renderPicker()
    await screen.findByText('order_confirmation')
    fireEvent.click(screen.getByText('order_confirmation'))
    expect(screen.getByLabelText('Parâmetro BODY name')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Nome do lead' })).toBeNull()
  })
})
