const PROVIDER_WIDE = new Set(['timeout', 'network', 'http_500'])

export function isProviderWideCode(code) {
  return PROVIDER_WIDE.has(code)
}

export function classifyProviderResult({ timedOut = false, network = false, httpStatus = 0, body = null } = {}) {
  if (timedOut) return { action: 'retry', code: 'timeout' }
  if (network) return { action: 'retry', code: 'network' }
  if (httpStatus === 429) return { action: 'retry', code: 'http_429' }
  if (httpStatus === 401 || httpStatus === 403) return { action: 'retry', code: 'invalid_token' }
  if (httpStatus === 404) return { action: 'retry', code: 'instance_not_found' }
  if (httpStatus >= 500 || (httpStatus > 0 && (httpStatus < 200 || httpStatus >= 300))) {
    return { action: 'retry', code: 'http_500' }
  }
  const connected = body?.status?.connected
  if (connected === true) return { action: 'status', status: 'connected' }
  if (connected === false) return { action: 'status', status: 'disconnected' }
  return { action: 'retry', code: 'invalid_response' }
}
