import { describe, expect, it, vi } from 'vitest'
import {
  classifyKnownWebhookError,
  createCorrelationId,
  logWebhook,
  sanitizeWebhookLog,
} from '../safeLog.js'

const SECRET = 'synthetic-token-ALPHA'
const ALLOWED = new Set([
  'correlationId',
  'eventType',
  'direction',
  'messageCategory',
  'stage',
  'result',
  'errorCategory',
  'httpStatus',
  'durationMs',
  'hasMedia',
  'deduplicated',
  'tokenCompatibility',
  'instanceId',
])

describe('sanitizeWebhookLog', () => {
  it('descarta segredos, objetos aninhados e campos desconhecidos', () => {
    const safe = sanitizeWebhookLog({
      token: SECRET,
      authorization: 'Bearer synthetic-authorization-BETA',
      apiKey: 'synthetic-apikey-GAMMA',
      phone: '5511900001111',
      name: 'Nome Sintetico Delta',
      content: 'conteudo secreto epsilon',
      mediaUrl: 'https://media.example/secret-zeta',
      req: { headers: { authorization: SECRET }, body: { text: SECRET } },
      res: { data: SECRET },
      error: { message: SECRET, stack: SECRET },
      nested: { stage: 'rpc' },
      stage: 'rpc',
      result: 'success',
      hasMedia: false,
    })

    expect(safe).toEqual({ stage: 'rpc', result: 'success', hasMedia: false })
    expect(JSON.stringify(safe)).not.toContain(SECRET)
  })

  it('rejeita valores fora dos enums e números inválidos', () => {
    expect(sanitizeWebhookLog({
      eventType: 'messages\nforjado',
      direction: 'inbound\rsecreto',
      stage: 'rpc secreto',
      httpStatus: '200\ninjetado',
      durationMs: 12.5,
      hasMedia: 'true',
      correlationId: 'id-do-provedor',
    })).toEqual({})
  })

  it('preserva metadados válidos e o identificador local', () => {
    const correlationId = createCorrelationId()
    const safe = sanitizeWebhookLog({
      correlationId,
      eventType: 'messages',
      direction: 'inbound',
      messageCategory: 'text',
      stage: 'handler',
      result: 'success',
      errorCategory: 'invalid_request',
      httpStatus: 200,
      durationMs: 15,
      hasMedia: true,
      deduplicated: false,
      tokenCompatibility: 'match',
      instanceId: '33333333-3333-4333-8333-333333333333',
      token: SECRET,
    })

    expect(safe.correlationId).toBe(correlationId)
    expect(safe).toMatchObject({
      eventType: 'messages',
      direction: 'inbound',
      messageCategory: 'text',
      stage: 'handler',
      result: 'success',
      errorCategory: 'invalid_request',
      httpStatus: 200,
      durationMs: 15,
      hasMedia: true,
      deduplicated: false,
      tokenCompatibility: 'match',
      instanceId: '33333333-3333-4333-8333-333333333333',
    })
    expect(JSON.stringify(safe)).not.toContain(SECRET)
    expect(Object.keys(safe).every((key) => ALLOWED.has(key))).toBe(true)
  })

  it('classifica erros conhecidos e desconhecidos', () => {
    expect(classifyKnownWebhookError('invalid_request')).toBe('invalid_request')
    expect(classifyKnownWebhookError('instance_not_found')).toBe('instance_not_found')
    expect(classifyKnownWebhookError('rpc_failure')).toBe('rpc_failure')
    expect(classifyKnownWebhookError('admin_client_unavailable')).toBe('admin_client_unavailable')
    expect(classifyKnownWebhookError('provider_request_failed')).toBe('provider_request_failed')
    expect(classifyKnownWebhookError('segredo ' + SECRET)).toBe('unexpected_error')
    expect(classifyKnownWebhookError(new Error(SECRET))).toBe('unexpected_error')
  })

  it('não imprime a mensagem nem a stack de um erro', () => {
    const lines = []
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((line) => lines.push(String(line)))
    const failure = new Error(SECRET)
    failure.stack = `stack ${SECRET}`

    logWebhook('error', {
      stage: 'handler',
      result: 'error',
      errorCategory: 'unexpected_error',
      error: failure,
      message: failure.message,
      stack: failure.stack,
    })

    errorSpy.mockRestore()
    expect(lines.join('\n')).not.toContain(SECRET)
    expect(JSON.parse(lines[0]).errorCategory).toBe('unexpected_error')
  })

  it('não propaga falha do console e não volta a imprimir o objeto original', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {
      throw new Error(SECRET)
    })
    vi.spyOn(console, 'error').mockImplementation(() => {
      throw new Error(SECRET)
    })

    expect(() => logWebhook('info', {
      stage: 'handler',
      result: 'success',
      token: SECRET,
      req: { body: SECRET },
    })).not.toThrow()
  })
})
