// O motor automático só corre com todas as travas. Valor ausente ou
// diferente de "true" permanece desligado e não consulta a tabela nova.
// VERCEL_ENV=production também existe no projeto lovoo-dev. A identidade
// do repositório vem das variáveis automáticas da Vercel e não de empresa.

const PRODUCTION_REPO_OWNER = 'm4agents'
const PRODUCTION_REPO_SLUG = 'loovocrm'

function normalized(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function isProductionSyncProject(env = {}) {
  return normalized(env.VERCEL_GIT_REPO_OWNER) === PRODUCTION_REPO_OWNER
    && normalized(env.VERCEL_GIT_REPO_SLUG) === PRODUCTION_REPO_SLUG
}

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
  if (!isProductionSyncProject(env)) {
    return { run: false, reason: 'project' }
  }
  return { run: true, reason: 'enabled' }
}

export function manualEngineEnabled(env = {}) {
  return env.UAZAPI_STATUS_SYNC_ENABLED === 'true'
}
