export const SCHEDULE_REASONS = {
  window_closed: 'A janela de 24 horas está fechada. A mensagem livre não foi enviada.',
  opt_out: 'O contato recusou mensagens proativas.',
  template_unavailable: 'O template não está disponível para envio.',
  instance_disconnected: 'A conexão do WhatsApp Oficial não está ativa.',
  media_unavailable: 'O arquivo da biblioteca não está disponível.',
  permission_denied: 'Você não tem permissão para enviar esta mensagem.',
  provider_rejected: 'O WhatsApp recusou o envio.',
  delivery_unconfirmed: 'Não foi possível confirmar o envio. Ele não será repetido.',
  cancelled: 'Agendamento cancelado antes da confirmação do envio.',
}

const UNKNOWN_CODES = new Set([
  'send_timeout',
  'send_network_error',
  'send_invalid_response',
  'send_audio_timeout',
  'send_audio_network_error',
  'send_audio_invalid_response',
  'send_media_timeout',
  'send_media_network_error',
  'send_media_invalid_response',
  'send_template_timeout',
  'send_template_network_error',
  'send_template_invalid_response',
  'graph_timeout',
  'graph_network_error',
  'graph_invalid_response',
])

export function classifySendError(error) {
  const code = error?.code
  if (code === 'send_failed' && error?.metaErrorCode === 131047) {
    return { outcome: 'failed', failureCode: 'window_closed', reason: SCHEDULE_REASONS.window_closed }
  }
  if (code === 'aws_object_not_found' || code === 'upload_media_invalid_input') {
    return { outcome: 'failed', failureCode: 'media_unavailable', reason: SCHEDULE_REASONS.media_unavailable }
  }
  if (
    code === 'aws_credentials_unavailable'
    || code === 'aws_stream_error'
    || code === 'aws_download_failed'
    || code === 'upload_media_timeout'
    || code === 'upload_media_network_error'
    || code === 'upload_media_invalid_response'
  ) {
    return { outcome: 'uncertain', failureCode: 'delivery_unconfirmed', reason: SCHEDULE_REASONS.delivery_unconfirmed }
  }
  if (UNKNOWN_CODES.has(code)) {
    return { outcome: 'uncertain', failureCode: 'delivery_unconfirmed', reason: SCHEDULE_REASONS.delivery_unconfirmed }
  }
  return { outcome: 'failed', failureCode: 'provider_rejected', reason: SCHEDULE_REASONS.provider_rejected }
}
