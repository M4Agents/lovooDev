import {
  TEMPLATE_CREATE_LANGUAGES,
  TEMPLATE_CREATE_LIMITS,
  buildGraphCreatePayload,
  listTemplateCreateVariables,
} from '../../../api/lib/meta-whatsapp/templateCreate.js'

export { TEMPLATE_CREATE_LANGUAGES, TEMPLATE_CREATE_LIMITS, listTemplateCreateVariables }

export const CREATE_ERROR_MESSAGES: Record<string, string> = {
  invalid_template_name: 'Use só letras minúsculas, números e underline, sem espaços.',
  invalid_template_language: 'Selecione um idioma válido.',
  invalid_template_category: 'Escolha Utilidade ou Marketing.',
  invalid_template_body: 'O texto da mensagem é obrigatório e deve ter até 1024 caracteres.',
  invalid_template_header: 'O cabeçalho deve ter até 60 caracteres e no máximo uma variável.',
  invalid_template_footer: 'O rodapé deve ter até 60 caracteres e não pode ter variáveis.',
  invalid_template_variables: 'As variáveis precisam ser {{1}}, {{2}}... em ordem, ou nomes como {{nome_cliente}}.',
  invalid_template_examples: 'Preencha um exemplo para cada variável do texto.',
  authentication_not_supported: 'Modelos de autenticação não podem ser criados nesta etapa.',
  buttons_not_supported: 'Não envie a estrutura interna do modelo.',
  invalid_template_buttons: 'Revise os botões: quantidade, ordem, texto, URL, telefone ou código.',
  copy_code_marketing_only: 'Código promocional só pode ser usado na categoria Marketing.',
  media_not_supported: 'Este tipo de cabeçalho não pode ser criado nesta etapa.',
  media_sample_required: 'Selecione o arquivo de exemplo do cabeçalho.',
  media_asset_not_found: 'O arquivo não foi encontrado nesta empresa.',
  media_asset_too_large: 'O arquivo passa do limite: imagem 5 MB, vídeo 16 MB ou documento 30 MB.',
  media_asset_type_unsupported: 'Use JPEG ou PNG, MP4 ou PDF, conforme o tipo do cabeçalho.',
  media_asset_type_mismatch: 'O arquivo não corresponde ao tipo de cabeçalho escolhido.',
  media_asset_type_unknown: 'Não foi possível identificar o tipo do arquivo.',
  media_asset_download_failed: 'Não foi possível ler o arquivo da biblioteca.',
  sample_upload_session_failed: 'A Meta não abriu o envio do arquivo de exemplo. O modelo não foi criado.',
  sample_upload_failed: 'A Meta não recebeu o arquivo de exemplo. O modelo não foi criado.',
  sample_upload_timeout: 'O envio do arquivo de exemplo expirou. O modelo não foi criado. Tente novamente.',
  instance_not_found: 'Conta Meta não encontrada.',
  instance_not_connected: 'Conecte a Cloud API antes de enviar um modelo.',
  provider_unavailable: 'Não foi possível confirmar a resposta da Meta. Atualize a lista antes de tentar novamente — o modelo pode já ter sido recebido.',
  provider_error: 'A Meta recusou este modelo. Revise o conteúdo e tente novamente.',
  invalid_request: 'Não foi possível enviar o modelo. Verifique os campos e tente novamente.',
}

export function createErrorMessage(code: string): string {
  return CREATE_ERROR_MESSAGES[code] ?? code
}

export type CreateErrorField = 'name' | 'language' | 'category' | 'header' | 'body' | 'footer' | 'examples' | 'buttons' | 'form'

export function fieldForCreateError(code: string): CreateErrorField {
  if (code === 'invalid_template_name') return 'name'
  if (code === 'invalid_template_language') return 'language'
  if (code === 'invalid_template_category') return 'category'
  if (
    code === 'invalid_template_header'
    || code === 'media_sample_required'
    || code === 'media_asset_not_found'
    || code === 'media_asset_too_large'
    || code === 'media_asset_type_unsupported'
    || code === 'media_asset_type_mismatch'
    || code === 'media_asset_type_unknown'
  ) return 'header'
  if (code === 'invalid_template_body' || code === 'invalid_template_variables') return 'body'
  if (code === 'invalid_template_footer') return 'footer'
  if (code === 'invalid_template_examples') return 'examples'
  if (code === 'invalid_template_buttons' || code === 'copy_code_marketing_only') return 'buttons'
  return 'form'
}

export function validateCreateDraft(input: {
  name: string
  language: string
  category: 'UTILITY' | 'MARKETING'
  header_text: string
  body_text: string
  footer_text: string
  header_format?: string
  header_media_asset_id?: string
  buttons?: Array<Record<string, unknown>>
  examples?: { header?: Record<string, string>; body?: Record<string, string> }
}): { ok: true } | { ok: false; error: string } {
  const format = (input.header_format ?? '').toUpperCase()
  if (format === 'IMAGE' || format === 'VIDEO' || format === 'DOCUMENT') {
    if (input.header_text.trim()) return { ok: false, error: 'invalid_template_header' }
    if (!input.header_media_asset_id) return { ok: false, error: 'media_sample_required' }
    const textual = buildGraphCreatePayload({ ...input, header_format: 'NONE', header_text: '' })
    return textual.ok ? { ok: true } : { ok: false, error: textual.error }
  }
  const result = buildGraphCreatePayload(input)
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}
