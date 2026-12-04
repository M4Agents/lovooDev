// Dono da execução: o ambiente que a criou, não o provedor do gatilho ou do nó.
// PROD é o projeto com CRON_ENABLED=true. DEV é o restante.
// O cron publicado de PROD só lê a fila legada. O DEV grava meta_delay_* para
// ficar fora dela. Espera de resposta da API Oficial permanece em
// meta_delay_response_timeout: o claim da Uazapi exige o marcador legado e,
// quando falha, marca o schedule como processado.

const META_QUEUE = new Set(['meta_delay_resume', 'meta_delay_response_timeout'])

export function executionRuntime() {
  return process.env.CRON_ENABLED === 'true' ? 'prod' : 'dev'
}

export function ownedDelayEntityType(kind, replyChannel) {
  if (kind === 'response' && replyChannel === 'meta') return 'meta_delay_response_timeout'
  const prod = executionRuntime() === 'prod'
  if (kind === 'resume') return prod ? 'delay_resume' : 'meta_delay_resume'
  return prod ? 'delay_response_timeout' : 'meta_delay_response_timeout'
}

export function scheduleBelongsToRuntime(schedule) {
  const runtime = schedule?.trigger_data?.runtime
  const entityType = schedule?.entity_type
  const mine = executionRuntime()
  if (runtime === 'prod' || runtime === 'dev') return runtime === mine
  if (!entityType) return true
  return META_QUEUE.has(entityType) ? mine === 'dev' : mine === 'prod'
}

export function executionBelongsToRuntime(triggerData) {
  const runtime = triggerData?.runtime
  if (runtime === 'prod' || runtime === 'dev') return runtime === executionRuntime()
  return executionRuntime() === 'dev'
}
