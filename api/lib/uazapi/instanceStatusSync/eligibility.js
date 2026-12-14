export function isSyncEligible(instance, companyId) {
  return Boolean(instance)
    && instance.company_id === companyId
    && instance.status === 'connected'
    && instance.provider_type === 'uazapi'
    && instance.deleted_at == null
    && typeof instance.provider_token === 'string'
    && instance.provider_token.length > 0
}

export function isEngineEligible(instance) {
  return Boolean(instance)
    && instance.deleted_at == null
    && instance.provider_type === 'uazapi'
    && typeof instance.provider_token === 'string'
    && instance.provider_token.length > 0
    && ['connected', 'disconnected', 'connecting'].includes(instance.status)
}
