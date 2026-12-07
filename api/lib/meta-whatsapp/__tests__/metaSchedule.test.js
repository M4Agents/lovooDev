import { beforeEach, describe, expect, it, vi } from 'vitest'
import { classifySendError } from '../metaScheduleReasons.js'
import { metaScheduleRuntime } from '../metaScheduleRuntime.js'
import { nextOccurrence, zonedLocalToUtc } from '../metaScheduleTime.js'

const sendTextMessage = vi.fn()
const listMessageTemplates = vi.fn()

vi.mock('../graphClient.js', () => ({
  sendTextMessage: (...args) => sendTextMessage(...args),
  sendTemplateMessage: vi.fn(),
  sendAudioMessage: vi.fn(),
  sendSessionMediaMessage: vi.fn(),
  uploadMedia: vi.fn(),
  listMessageTemplates: (...args) => listMessageTemplates(...args),
}))

vi.mock('../customerServiceWindow.js', () => ({
  loadLastInboundTimestamp: vi.fn(async () => ({ ok: true, lastInboundAt: '2026-12-05T10:00:00Z' })),
  resolveCustomerServiceWindow: vi.fn(() => ({ state: 'open' })),
}))

vi.mock('../leadWhatsAppConsent.js', () => ({
  decideMetaProactiveConsent: vi.fn(() => ({ ok: true })),
}))

vi.mock('../tokenCrypto.js', () => ({
  decryptMetaToken: vi.fn(() => 'token'),
}))

vi.mock('../awsDownload.js', () => ({
  downloadAwsBytes: vi.fn(async () => Buffer.from('file')),
}))

vi.mock('../updateConversationPreview.js', () => ({
  updateConversationPreview: vi.fn(async () => ({ ok: true })),
}))

vi.mock('../../../whatsapp/meta/messages/send.js', () => ({
  resolveSendScope: vi.fn(async () => ({ ok: true, scope: { visibility: 'company' } })),
  loadAuthorizedConversation: vi.fn(async () => ({
    ok: true,
    conversation: { id: '33333333-3333-4333-8333-333333333333' },
  })),
}))

const COMPANY = '11111111-1111-4111-8111-111111111111'
const INSTANCE = '22222222-2222-4222-8222-222222222222'
const CONVERSATION = '33333333-3333-4333-8333-333333333333'
const USER = '44444444-4444-4444-8444-444444444444'

function query(result) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    insert: () => builder,
    update: () => builder,
    maybeSingle: async () => result,
    single: async () => result,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  }
  return builder
}

function service(rpc, tables = {}) {
  const calls = []
  return {
    calls,
    rpc: async (name, args) => {
      calls.push({ name, args })
      return rpc(name, args)
    },
    from(table) {
      calls.push({ table })
      return query(tables[table] || { data: null, error: null })
    },
  }
}

const readyTables = {
  meta_whatsapp_instances: {
    data: { id: INSTANCE, status: 'connected', phone_number_id: '123456789012345', waba_id: '999', deleted_at: null },
    error: null,
  },
  meta_conversations: { data: { id: CONVERSATION, wa_id: '5511999999999', assigned_to: USER }, error: null },
  companies: { data: { meta_whatsapp_enabled: true, chat_visibility_by_assigned_to: false, parent_company_id: null }, error: null },
  company_users: { data: { role: 'admin', is_active: true }, error: null },
  meta_whatsapp_credentials: { data: { access_token_enc: 'enc' }, error: null },
  meta_messages: { data: { id: 'hist' }, error: null },
}

function row(extra = {}) {
  return {
    id: '55555555-5555-4555-8555-555555555555',
    series_id: '55555555-5555-4555-8555-555555555555',
    company_id: COMPANY,
    instance_id: INSTANCE,
    conversation_id: CONVERSATION,
    created_by: USER,
    runtime: 'dev',
    message_kind: 'text',
    body: 'Olá',
    timezone: 'America/Sao_Paulo',
    scheduled_local_date: '2026-12-06',
    scheduled_local_time: '10:00:00',
    recurring_type: 'none',
    recurring_config: {},
    cancel_requested: false,
    submission_started_at: null,
    ...extra,
  }
}

describe('agendamento Meta', () => {
  beforeEach(() => {
    sendTextMessage.mockReset()
    delete process.env.CRON_ENABLED
  })

  it('converte horário local e encerra a recorrência na data final', () => {
    const scheduled = zonedLocalToUtc('2026-12-06', '10:00', 'America/Sao_Paulo')
    expect(scheduled.toISOString()).toBe('2026-12-06T13:00:00.000Z')
    expect(nextOccurrence({
      recurring_type: 'daily',
      scheduled_local_date: '2026-12-06',
      scheduled_local_time: '10:00',
      timezone: 'America/Sao_Paulo',
      recurring_config: { end_date: '2026-12-06' },
    })).toBeNull()
  })

  it('separa recusa conhecida de resultado incerto', () => {
    expect(classifySendError({ code: 'send_failed', metaErrorCode: 131047 }).outcome).toBe('failed')
    expect(classifySendError({ code: 'send_timeout' }).outcome).toBe('uncertain')
    expect(classifySendError({ code: 'aws_object_not_found' }).failureCode).toBe('media_unavailable')
  })

  it('define o runtime pelo backend', () => {
    expect(metaScheduleRuntime()).toBe('dev')
    process.env.CRON_ENABLED = 'true'
    expect(metaScheduleRuntime()).toBe('prod')
  })

  it('não chama a Graph quando o cancelamento bloqueia a autorização', async () => {
    const { processMetaScheduledRow } = await import('../metaScheduleDispatch.js')
    const svc = service(async () => ({ data: 'blocked', error: null }), readyTables)
    const result = await processMetaScheduledRow(svc, row({ cancel_requested: true }))
    expect(result).toBe('cancelled')
    expect(sendTextMessage).not.toHaveBeenCalled()
  })

  it('grava envio confirmado e não repete a Graph em erro incerto', async () => {
    const { processMetaScheduledRow } = await import('../metaScheduleDispatch.js')
    sendTextMessage.mockResolvedValueOnce({ messageId: 'wamid.1' })
    const svc = service(async (name) => ({ data: name === 'authorize_meta_scheduled_submission' ? 'authorized' : 'sent', error: null }), readyTables)
    expect(await processMetaScheduledRow(svc, row())).toBe('sent')
    expect(sendTextMessage).toHaveBeenCalledTimes(1)

    sendTextMessage.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'send_timeout' }))
    const uncertain = service(async (name) => ({
      data: name === 'authorize_meta_scheduled_submission' ? 'authorized' : 'uncertain',
      error: null,
    }), readyTables)
    expect(await processMetaScheduledRow(uncertain, row())).toBe('uncertain')
    expect(uncertain.calls.some((call) => call.name === 'settle_meta_scheduled_message' && call.args.p_outcome === 'uncertain')).toBe(true)
    expect(uncertain.calls.some((call) => call.table === 'meta_messages')).toBe(false)
  })

  it('publica no chat somente o envio confirmado, sem duplicar', async () => {
    const { processMetaScheduledRow } = await import('../metaScheduleDispatch.js')
    const { createMetaSchedule } = await import('../metaScheduleStore.js')
    const writes = []
    const svc = {
      rpc: async (name) => ({ data: name === 'authorize_meta_scheduled_submission' ? 'authorized' : 'sent', error: null }),
      from(table) {
        const builder = {
          select: () => builder,
          eq: () => builder,
          insert(body) { writes.push({ table, body }); return builder },
          update(body) { writes.push({ table, body }); return builder },
          maybeSingle: async () => ({ data: table === 'meta_messages' ? null : readyTables[table]?.data ?? null, error: null }),
          then: (resolve, reject) => Promise.resolve({ data: { id: 'hist-1' }, error: null }).then(resolve, reject),
        }
        return builder
      },
    }
    sendTextMessage.mockResolvedValueOnce({ messageId: 'wamid.confirmado' })
    expect(await processMetaScheduledRow(svc, row())).toBe('sent')
    const chatInserts = writes.filter((item) => item.table === 'meta_messages' && item.body.direction === 'outbound')
    expect(chatInserts).toHaveLength(1)
    expect(chatInserts[0].body.meta_message_id).toBe('wamid.confirmado')
    expect(chatInserts[0].body.provider_timestamp).toEqual(expect.any(String))

    const createdTables = []
    const created = await createMetaSchedule({
      from(table) {
        createdTables.push(table)
        const builder = {
          insert: () => builder,
          then: (resolve, reject) => Promise.resolve({ error: null }).then(resolve, reject),
        }
        return builder
      },
    }, { companyId: COMPANY, userId: USER }, {
      conversationId: CONVERSATION,
      instanceId: INSTANCE,
      value: row(),
    })
    expect(created.ok).toBe(true)
    expect(createdTables).not.toContain('meta_messages')
  })

  it('cancela por resposta apenas no runtime do ambiente', async () => {
    const { cancelMetaScheduleOnReply, readScheduleInput } = await import('../metaScheduleStore.js')
    const svc = service(async () => ({ data: 1, error: null }))
    await cancelMetaScheduleOnReply(svc, { companyId: COMPANY, instanceId: INSTANCE, conversationId: CONVERSATION })
    expect(svc.calls[0].args.p_runtime).toBe('dev')
    const leaked = readScheduleInput({
      message_kind: 'text',
      body: 'Olá',
      template_language: 'pt_BR',
      scheduled_local_date: '2026-12-20',
      scheduled_local_time: '10:00',
    })
    expect(leaked.ok).toBe(true)
    expect(leaked.value.template_language).toBeNull()
    expect(leaked.value.template_name).toBeNull()
    expect(readScheduleInput({ message_kind: 'text', scheduled_local_date: '2026-12-20', scheduled_local_time: '10:00' }).message).toBe('Digite a mensagem.')
  })
})
