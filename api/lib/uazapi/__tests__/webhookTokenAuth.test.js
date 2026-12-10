import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { authorizeInstanceWebhook, tokensMatch } from '../webhookTokenAuth.js'

const TOKEN = 'token-de-instancia-com-32-chars'
const COMPANY = '11111111-1111-4111-8111-111111111111'

function instance(overrides = {}) {
  return { company_id: COMPANY, provider_token: TOKEN, ...overrides }
}

test('compara o token sem aceitar vazio, tipo diferente ou valor diferente', () => {
  assert.equal(tokensMatch(TOKEN, TOKEN), true)
  assert.equal(tokensMatch(TOKEN, `${TOKEN}x`), false)
  assert.equal(tokensMatch('a', 'b'), false)
  assert.equal(tokensMatch('', TOKEN), false)
  assert.equal(tokensMatch(TOKEN, ''), false)
  assert.equal(tokensMatch(null, TOKEN), false)
})

test('exige a empresa da instância e o token do evento de mensagem', () => {
  const payload = { EventType: 'messages', token: TOKEN }
  assert.deepEqual(
    authorizeInstanceWebhook({ payload, instance: instance() }),
    { ok: true },
  )
  assert.deepEqual(
    authorizeInstanceWebhook({ payload, instance: instance(), routeCompanyId: COMPANY }),
    { ok: true },
  )
  assert.equal(
    authorizeInstanceWebhook({
      payload,
      instance: instance(),
      routeCompanyId: '22222222-2222-4222-8222-222222222222',
    }).status,
    401,
  )
  assert.equal(
    authorizeInstanceWebhook({ payload: { EventType: 'messages' }, instance: instance() }).status,
    401,
  )
  assert.equal(
    authorizeInstanceWebhook({ payload, instance: instance({ provider_token: 'outro-token-de-instancia-32c' }) }).status,
    401,
  )
  assert.equal(authorizeInstanceWebhook({ payload, instance: {} }).status, 401)
})

test('preserva eventos que o handler já ignora', () => {
  assert.deepEqual(
    authorizeInstanceWebhook({
      payload: { EventType: 'connection', token: 'qualquer' },
      instance: instance(),
    }),
    { ok: true, ignored: true },
  )
})

test('o resultado e os handlers não carregam o token', () => {
  const result = authorizeInstanceWebhook({
    payload: { EventType: 'messages', token: TOKEN },
    instance: instance(),
  })
  assert.equal(JSON.stringify(result).includes(TOKEN), false)
  const finalHandler = readFileSync(new URL('../../../uazapi-webhook-final.js', import.meta.url), 'utf8')
  const legacyHandler = readFileSync(new URL('../../../webhook/uazapi/[company_id].js', import.meta.url), 'utf8')
  assert.doesNotMatch(finalHandler, /webhookTokenAuth/)
  assert.doesNotMatch(legacyHandler, /webhookTokenAuth/)
  assert.doesNotMatch(finalHandler, /127\.0\.0\.1:/)
})
