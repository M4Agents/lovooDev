// O motor automático só corre com as cinco travas. Valor ausente ou
// diferente de "true" permanece desligado e não consulta a tabela nova.
// Produção, neste projeto, é o deploy com CRON_ENABLED. O ambiente Vercel
// precisa ser production para um preview não varrer o banco compartilhado.

export function syncEngineDecision(env = {}) {
  if (env.UAZAPI_STATUS_SYNC_ENABLED !== 'true') {
    return { run: false, reason: 'disabled' }
  }
  if (env.CRON_ENABLED !== 'true') {
    return { run: false, reason: 'cron_disabled' }
  }
  if (typeof env.CRON_SECRET !== 'string' || env.CRON_SECRET.length === 0) {
    return { run: false, reason: 'missing_secret' }
  }
  if (env.VERCEL_ENV !== 'production') {
    return { run: false, reason: 'environment' }
  }
  return { run: true, reason: 'enabled' }
}

export function manualEngineEnabled(env = {}) {
  return env.UAZAPI_STATUS_SYNC_ENABLED === 'true'
}
