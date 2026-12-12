// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { MetaTemplateCreateForm } from '../MetaTemplateCreateForm'
import { metaWhatsAppApi } from '../../../services/metaWhatsAppApi'
import { mediaLibraryApi } from '../../../services/mediaLibraryApi'
import { uploadLibraryMedia } from '../../../services/libraryMediaUpload'

vi.mock('../../../services/metaWhatsAppApi', () => ({
  metaWhatsAppApi: { createTemplate: vi.fn(), getMediaPicker: vi.fn() },
}))

vi.mock('../../../services/mediaLibraryApi', () => ({
  mediaLibraryApi: { getCompanyFolders: vi.fn() },
}))

vi.mock('../../../services/libraryMediaUpload', () => ({
  uploadLibraryMedia: vi.fn(),
}))

const mockCreate = metaWhatsAppApi.createTemplate as ReturnType<typeof vi.fn>

afterEach(cleanup)

beforeEach(() => {
  vi.clearAllMocks()
  mockCreate.mockResolvedValue({
    id: '594425479261596',
    name: 'pedido_enviado',
    language: 'pt_BR',
    status: 'PENDING',
    category: 'UTILITY',
  })
})

function fillRequired() {
  fireEvent.change(screen.getByPlaceholderText('pedido_enviado'), { target: { value: 'pedido_enviado' } })
  fireEvent.change(screen.getByLabelText('Mensagem', { exact: true }), {
    target: { value: 'Olá {{1}}, pedido {{2}} enviado.' },
  })
}

describe('MetaTemplateCreateForm', () => {
  it('MTC-01: abre com prévia e fecha sem enviar', () => {
    const onCancel = vi.fn()
    render(
      <MetaTemplateCreateForm
        companyId="company-1"
        instanceId="inst-1"
        onCancel={onCancel}
        onCreated={vi.fn()}
      />,
    )
    expect(screen.getByText('Criar modelo Meta')).toBeTruthy()
    expect(screen.getByText('Prévia da mensagem')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /voltar à lista/i }))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('MTC-02: validação local impede envio sem body', () => {
    render(
      <MetaTemplateCreateForm
        companyId="company-1"
        instanceId="inst-1"
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    fireEvent.change(screen.getByPlaceholderText('pedido_enviado'), { target: { value: 'pedido_enviado' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar para aprovação da Meta' }))
    expect(mockCreate).not.toHaveBeenCalled()
    expect(screen.getByText(/texto da mensagem é obrigatório/i)).toBeTruthy()
  })

  it('MTC-03: prévia preserva texto integral e variáveis', () => {
    render(
      <MetaTemplateCreateForm
        companyId="company-1"
        instanceId="inst-1"
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    fireEvent.change(screen.getByLabelText('Cabeçalho (opcional)'), { target: { value: 'Olá {{1}} 😀' } })
    fireEvent.change(screen.getByLabelText('Mensagem'), { target: { value: 'Linha 1\nLinha 2 {{pedido}}' } })
    fireEvent.change(screen.getByLabelText('Rodapé (opcional)'), { target: { value: 'Lovoo' } })
    expect(screen.getAllByText('Olá {{1}} 😀').length).toBeGreaterThan(0)
    expect(document.body.textContent).toContain('Linha 2 {{pedido}}')
    expect(screen.getAllByText('Lovoo').length).toBeGreaterThan(0)
  })

  it('MTC-04: exemplos das variáveis e sucesso não afirma aprovação', async () => {
    const onCreated = vi.fn()
    render(
      <MetaTemplateCreateForm
        companyId="company-1"
        instanceId="inst-1"
        onCancel={vi.fn()}
        onCreated={onCreated}
      />,
    )
    fillRequired()
    await waitFor(() => expect(screen.getByLabelText('Mensagem · {{1}}')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Mensagem · {{1}}'), { target: { value: 'João' } })
    fireEvent.change(screen.getByLabelText('Mensagem · {{2}}'), { target: { value: 'ORD-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar para aprovação da Meta' }))
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1))
    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      companyId: 'company-1',
      instanceId: 'inst-1',
      name: 'pedido_enviado',
      body_text: 'Olá {{1}}, pedido {{2}} enviado.',
      examples: { body: { '1': 'João', '2': 'ORD-1' } },
    })
    expect(mockCreate.mock.calls[0][0].waba_id).toBeUndefined()
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ status: 'PENDING' }))
  })

  it('MTC-05: loading e duplo clique enviam uma vez; erro preserva o formulário', async () => {
    let resolveCreate: (value: unknown) => void = () => {}
    mockCreate.mockImplementation(() => new Promise((resolve) => { resolveCreate = resolve }))
    render(
      <MetaTemplateCreateForm
        companyId="company-1"
        instanceId="inst-1"
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    fillRequired()
    await waitFor(() => expect(screen.getByLabelText('Mensagem · {{1}}')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Mensagem · {{1}}'), { target: { value: 'João' } })
    fireEvent.change(screen.getByLabelText('Mensagem · {{2}}'), { target: { value: 'ORD-1' } })
    const submit = screen.getByRole('button', { name: 'Enviar para aprovação da Meta' })
    fireEvent.click(submit)
    fireEvent.click(submit)
    expect(mockCreate).toHaveBeenCalledTimes(1)
    expect((submit as HTMLButtonElement).disabled).toBe(true)
    mockCreate.mockRejectedValueOnce(new Error('provider_error'))
    resolveCreate(Promise.reject(new Error('provider_error')))
    await waitFor(() => expect(screen.getByText(/A Meta recusou este modelo/)).toBeTruthy())
    expect((screen.getByPlaceholderText('pedido_enviado') as HTMLInputElement).value).toBe('pedido_enviado')
  })

  it('MTC-07: timeout pede atualizar a lista e não afirma rejeição', async () => {
    mockCreate.mockReset()
    mockCreate.mockRejectedValue(new Error('provider_unavailable'))
    render(
      <MetaTemplateCreateForm
        companyId="company-1"
        instanceId="inst-1"
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    expect(screen.getByText('A Meta pode reclassificar a categoria na análise.')).toBeTruthy()
    fillRequired()
    await waitFor(() => expect(screen.getByLabelText('Mensagem · {{1}}')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Mensagem · {{1}}'), { target: { value: 'João' } })
    fireEvent.change(screen.getByLabelText('Mensagem · {{2}}'), { target: { value: 'ORD-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar para aprovação da Meta' }))
    await waitFor(() => expect(screen.getByText(/Atualize a lista antes de tentar novamente/)).toBeTruthy())
    expect(document.body.textContent).not.toMatch(/recusou/i)
    expect((screen.getByPlaceholderText('pedido_enviado') as HTMLInputElement).value).toBe('pedido_enviado')
  })

  it('MTC-08: exemplos existentes são preservados e o novo campo aparece', async () => {
    render(
      <MetaTemplateCreateForm
        companyId="company-1"
        instanceId="inst-1"
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    const body = screen.getByLabelText('Mensagem', { exact: true }) as HTMLTextAreaElement
    fireEvent.change(body, { target: { value: 'Olá {{1}} ', selectionStart: 10, selectionEnd: 10 } })
    await waitFor(() => expect(screen.getByLabelText('Mensagem · {{1}}')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Mensagem · {{1}}'), { target: { value: 'João' } })
    body.setSelectionRange(10, 10)
    fireEvent.click(screen.getAllByRole('button', { name: 'Consultar variáveis' })[1])
    fireEvent.click(screen.getByRole('option', { name: /Próxima variável posicional/ }))
    await waitFor(() => expect(screen.getByLabelText('Mensagem · {{2}}')).toBeTruthy())
    expect((screen.getByLabelText('Mensagem · {{1}}') as HTMLInputElement).value).toBe('João')
  })

  it('MTC-09: prévia continua integral após inserir variável', async () => {
    render(
      <MetaTemplateCreateForm
        companyId="company-1"
        instanceId="inst-1"
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    const body = screen.getByLabelText('Mensagem', { exact: true }) as HTMLTextAreaElement
    fireEvent.change(body, { target: { value: 'Linha 1\n{{', selectionStart: 10, selectionEnd: 10 } })
    fireEvent.click(screen.getByRole('option', { name: /\{\{nome\}\}/ }))
    await waitFor(() => expect(body.value).toContain('{{nome}}'))
    expect(document.body.textContent).toContain('Linha 1')
    expect(document.body.textContent).toContain('{{nome}}')
    expect(screen.getByText('Prévia da mensagem')).toBeTruthy()
  })

  it('MTC-10: payload de criação permanece compatível após o seletor', async () => {
    render(
      <MetaTemplateCreateForm
        companyId="company-1"
        instanceId="inst-1"
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    fireEvent.change(screen.getByPlaceholderText('pedido_enviado'), { target: { value: 'pedido_enviado' } })
    const body = screen.getByLabelText('Mensagem', { exact: true }) as HTMLTextAreaElement
    fireEvent.change(body, { target: { value: '{{', selectionStart: 2, selectionEnd: 2 } })
    fireEvent.click(screen.getByRole('option', { name: /\{\{nome\}\}/ }))
    await waitFor(() => expect(screen.getByLabelText('Mensagem · {{nome}}')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Mensagem · {{nome}}'), { target: { value: 'João' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar para aprovação da Meta' }))
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1))
    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      name: 'pedido_enviado',
      body_text: '{{nome}}',
      examples: { body: { nome: 'João' } },
    })
    expect(mockCreate.mock.calls[0][0].waba_id).toBeUndefined()
  })

  it('MTC-06: sem instanceId o envio fica bloqueado', () => {
    render(
      <MetaTemplateCreateForm
        companyId="company-1"
        instanceId=""
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    expect((screen.getByRole('button', { name: 'Enviar para aprovação da Meta' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('MTC-11: imagem exige arquivo, mostra prévia e envia só o id da biblioteca', async () => {
    const assetId = '11111111-1111-1111-1111-111111111111'
    vi.mocked(mediaLibraryApi.getCompanyFolders).mockResolvedValue([
      { id: '22222222-2222-2222-2222-222222222222', company_id: 'company-1', name: 'Templates', path: '/templates', icon: '', created_at: '' },
    ])
    vi.mocked(uploadLibraryMedia).mockResolvedValue({
      ok: true,
      data: {
        id: assetId,
        company_id: 'company-1',
        folder_id: '22222222-2222-2222-2222-222222222222',
        operation_id: 'op',
        s3_key: 'key',
        file_type: 'image',
        mime_type: 'image/png',
        file_size: 4,
        original_filename: 'foto.png',
        preview_url: 'https://cdn.example.test/foto.png',
      },
    })
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:foto', revokeObjectURL: () => {} })
    render(
      <MetaTemplateCreateForm companyId="company-1" instanceId="inst-1" onCancel={vi.fn()} onCreated={vi.fn()} />,
    )
    fireEvent.change(screen.getByLabelText('Tipo de cabeçalho'), { target: { value: 'image' } })
    fillRequired()
    fireEvent.change(await screen.findByLabelText('Mensagem · {{1}}'), { target: { value: 'João' } })
    fireEvent.change(screen.getByLabelText('Mensagem · {{2}}'), { target: { value: 'ORD-1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar para aprovação da Meta' }))
    expect(await screen.findByText(/Selecione o arquivo de exemplo/)).toBeTruthy()
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File([Uint8Array.from([1, 2, 3, 4])], 'foto.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [file] } })
    expect(await screen.findByText('Arquivo selecionado: foto.png')).toBeTruthy()
    expect(document.querySelector('img')?.getAttribute('src')).toBe('blob:foto')
    fireEvent.click(screen.getByRole('button', { name: 'Enviar para aprovação da Meta' }))
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1))
    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      header_format: 'IMAGE',
      header_text: '',
      header_media_asset_id: assetId,
    })
    expect(mockCreate.mock.calls[0][0].header_handle).toBeUndefined()
  })

  it('MTC-12: trocar o tipo limpa o arquivo e a biblioteca só oferece a empresa', async () => {
    vi.mocked(metaWhatsAppApi.getMediaPicker).mockResolvedValue({
      items: [
        {
          picker_id: 'cml:33333333-3333-3333-3333-333333333333',
          source: 'company_media_library',
          filename: 'video.mp4',
          media_type: 'VIDEO',
          mime_type: 'video/mp4',
          file_size: 10,
          preview_url: null,
        },
        {
          picker_id: 'lmu:44444444-4444-4444-4444-444444444444',
          source: 'lead_media_unified',
          filename: 'outro.mp4',
          media_type: 'VIDEO',
          mime_type: 'video/mp4',
          file_size: 10,
          preview_url: null,
        },
      ],
      truncated: false,
    })
    render(
      <MetaTemplateCreateForm companyId="company-1" instanceId="inst-1" onCancel={vi.fn()} onCreated={vi.fn()} />,
    )
    fireEvent.change(screen.getByLabelText('Tipo de cabeçalho'), { target: { value: 'video' } })
    fireEvent.click(screen.getByRole('button', { name: 'Biblioteca' }))
    fireEvent.click(await screen.findByRole('button', { name: 'video.mp4' }))
    expect(screen.getByText('Arquivo selecionado: video.mp4')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'outro.mp4' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remover' }))
    expect(screen.queryByText(/Arquivo selecionado/)).toBeNull()
    fireEvent.change(screen.getByLabelText('Tipo de cabeçalho'), { target: { value: 'text' } })
    expect(screen.getByLabelText('Cabeçalho (opcional)')).toBeTruthy()
    expect(screen.queryByText(/Arquivo selecionado/)).toBeNull()
  })
})
