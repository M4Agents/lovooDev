import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { authorizeInstanceWebhook, gatePilotWebhook, isPilotInstance, observationLogFields, observeWebhookToken, tokensMatch } from '../webhookTokenAuth.js'

const TOKEN = 'token-de-instancia-com-32-chars'
const COMPANY = '11111111-1111-4111-8111-111111111111'
const INSTANCE_ID = '33333333-3333-4333-8333-333333333333'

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
  assert.match(finalHandler, /gatePilotWebhook/)
  assert.match(legacyHandler, /gatePilotWebhook/)
  assert.match(legacyHandler, /req\.query\?\.company_id/)
  const pilotStop = finalHandler.indexOf('} else if (isPilotInstance(instanceName))')
  const phoneWrite = finalHandler.indexOf('tentando por phone_number')
  assert.ok(pilotStop > 0 && pilotStop < phoneWrite)
  assert.doesNotMatch(finalHandler, /127\.0\.0\.1:/)
})

test('observação passiva distingue o token sem bloquear nem devolver a credencial', async () => {
  let lookups = 0
  const dormant = await observeWebhookToken({
    payload: { EventType: 'messages', instanceName: 'instancia-a', token: TOKEN, message: { fromMe: false } },
    findInstance: async () => { lookups += 1; return null },
    env: {},
  })
  assert.deepEqual(dormant, { observed: false })
  assert.equal(lookups, 0)

  const env = { UAZAPI_WEBHOOK_AUTH_OBSERVE: '1' }
  const found = { id: INSTANCE_ID, company_id: COMPANY }
  const mismatch = await observeWebhookToken({
    payload: { EventType: 'messages', instanceName: 'instancia-a', token: 'outro-token-de-instancia-32c', message: { fromMe: true } },
    findInstance: async () => found,
    readToken: async () => TOKEN,
    env,
  })
  assert.deepEqual(mismatch, {
    observed: true,
    tokenCompatibility: 'mismatch',
    direction: 'outbound',
    instanceId: INSTANCE_ID,
  })
  const matched = await observeWebhookToken({
    payload: { EventType: 'messages', instanceName: 'instancia-a', token: TOKEN, message: { fromMe: false } },
    findInstance: async () => found,
    readToken: async () => TOKEN,
    env,
  })
  assert.deepEqual(matched, {
    observed: true,
    tokenCompatibility: 'match',
    direction: 'inbound',
    instanceId: INSTANCE_ID,
  })
  let reads = 0
  const absent = await observeWebhookToken({
    payload: { EventType: 'messages', instanceName: 'instancia-a', message: { fromMe: false } },
    findInstance: async () => found,
    readToken: async () => { reads += 1; return TOKEN },
    env,
  })
  assert.equal(absent.tokenCompatibility, 'absent')
  assert.equal(reads, 0)
  const unknown = await observeWebhookToken({
    payload: { EventType: 'messages', instanceName: 'instancia-a', token: TOKEN, message: { fromMe: false } },
    findInstance: async () => null,
    readToken: async () => { throw new Error('nao deveria ler') },
    env,
  })
  assert.deepEqual(unknown, { observed: true, tokenCompatibility: 'unknown_instance', direction: 'inbound' })
  const failed = await observeWebhookToken({
    payload: { EventType: 'messages', instanceName: 'instancia-a', token: TOKEN },
    findInstance: async () => { throw new Error(TOKEN) },
    env,
  })
  assert.deepEqual(failed, { observed: false })
  assert.equal(JSON.stringify(failed).includes(TOKEN), false)
  assert.equal(JSON.stringify(observationLogFields(matched)).includes(TOKEN), false)
  assert.equal(observationLogFields(failed), null)
  const otherEvent = await observeWebhookToken({
    payload: { EventType: 'connection', instanceName: 'instancia-a', token: TOKEN },
    findInstance: async () => { throw new Error('nao deveria consultar') },
    env,
  })
  assert.deepEqual(otherEvent, { observed: false })
})

test('lista piloto vazia não consulta instância nem token', async () => {
  let lookups = 0
  const result = await gatePilotWebhook({
    payload: { EventType: 'messages', instanceName: 'instancia-a', token: TOKEN },
    findInstance: async () => { lookups += 1; return null },
    readToken: async () => TOKEN,
    env: {},
  })
  assert.deepEqual(result, { proceed: true })
  assert.equal(lookups, 0)
  assert.equal(isPilotInstance('instancia-a', {}), false)
})

test('piloto rejeita token divergente, outra empresa e fallback ausente', async () => {
  const env = { UAZAPI_WEBHOOK_AUTH_PILOT: 'instancia-a' }
  const found = { id: 'inst-1', company_id: COMPANY }
  let reads = 0
  const rejected = await gatePilotWebhook({
    payload: { EventType: 'messages', instanceName: 'instancia-a', token: 'outro-token-de-instancia-32c' },
    routeCompanyId: COMPANY,
    findInstance: async () => found,
    readToken: async () => { reads += 1; return TOKEN },
    env,
  })
  assert.equal(rejected.status, 401)
  assert.equal(JSON.stringify(rejected).includes(TOKEN), false)
  assert.equal(reads, 1)
  const otherCompany = await gatePilotWebhook({
    payload: { EventType: 'messages', instanceName: 'instancia-a', token: TOKEN },
    routeCompanyId: '22222222-2222-4222-8222-222222222222',
    findInstance: async () => found,
    readToken: async () => TOKEN,
    env,
  })
  assert.equal(otherCompany.status, 401)
  const missing = await gatePilotWebhook({
    payload: { EventType: 'messages', instanceName: 'instancia-a', token: TOKEN },
    findInstance: async () => null,
    readToken: async () => TOKEN,
    env,
  })
  assert.equal(missing.status, 401)
  const ignored = await gatePilotWebhook({
    payload: { EventType: 'connection', instanceName: 'instancia-a', token: 'qualquer' },
    findInstance: async () => { throw new Error('nao deveria consultar') },
    env,
  })
  assert.deepEqual(ignored, { proceed: true })
})
