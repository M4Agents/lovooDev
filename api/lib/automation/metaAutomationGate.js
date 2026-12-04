// Guarda global da automação Meta. Só existe com CRON_ENABLED=true (PROD).
// A exceção exige company_id e flow_id. Limpar qualquer uma desliga a passagem.

export function metaGuardActive() {
  return process.env.CRON_ENABLED === 'true'
}

export function metaAutomationException() {
  const companyId = String(process.env.META_AUTOMATION_COMPANY_ID || '').trim()
  const flowId = String(process.env.META_AUTOMATION_FLOW_ID || '').trim()
  if (!companyId || !flowId) return null
  return { companyId, flowId }
}

export function metaExecutionPermitted(companyId, flowId) {
  if (!metaGuardActive()) return true
  const exception = metaAutomationException()
  if (!exception) return false
  return exception.companyId === companyId && exception.flowId === flowId
}

export function productionBlocksMeta({ triggerData, node, companyId, flowId }) {
  if (!metaGuardActive()) return false
  const meta = triggerData?.channel === 'meta' || node?.data?.config?.provider === 'meta'
  if (!meta) return false
  return !metaExecutionPermitted(companyId, flowId)
}
