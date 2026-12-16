import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  filterVisibleInstances,
  listenInstanceStatus,
  parseAuthorizedStatusRow,
  readAuthorizedInstanceStatus,
  reduceInstanceStatus,
  resetInstanceStatusListeners,
  subscriptionInstanceIds,
} from '../instanceStatusBroadcast'

const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const INSTANCE = '10000000-0000-4000-8000-000000000001'
const SELLER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

function event(status: string, version: string, companyId = COMPANY) {
  return {
    instanceId: INSTANCE,
    companyId,
    status,
    connectedAt: status === 'connected' ? '2026-12-14T20:00:00.000000Z' : null,
    instanceName: 'Atendimento',
    version,
  }
}

function fakeClient() {
  const created: Array<{ topic: string; private: boolean; emit: (payload: unknown) => void }> = []
  const removed: string[] = []
  return {
    created,
    removed,
    client: {
      channel(topic: string, options: { config: { private: true } }) {
        const handlers: Array<(message: { payload?: unknown }) => void> = []
        const channel = {
          on(_type: string, _filter: { event: string }, callback: (message: { payload?: unknown }) => void) {
            handlers.push(callback)
            return channel
          },
          subscribe() {
            return channel
          },
        }
        created.push({
          topic,
          private: options.config.private,
          emit(payload: unknown) {
            for (const handler of handlers) handler({ payload })
          },
        })
        return channel
      },
      removeChannel(channel: { topic?: string }) {
        const found = created.find((item) => item.emit && !removed.includes(item.topic) && channel)
        if (found) removed.push(found.topic)
      },
    },
  }
}

describe('broadcast privado de status', () => {
  beforeEach(() => resetInstanceStatusListeners())

  it('aceita conexão, desconexão e rejeita duplicado ou evento antigo', () => {
    const connected = reduceInstanceStatus(undefined, event('connected', '2026-12-14T20:00:00.000000Z'))
    expect(connected.accept).toBe(true)
    const duplicate = reduceInstanceStatus(connected.next, event('connected', '2026-12-14T20:00:00.000000Z'))
    expect(duplicate.accept).toBe(false)
    const disconnected = reduceInstanceStatus(connected.next, event('disconnected', '2026-12-14T20:05:00.000000Z'))
    expect(disconnected.accept).toBe(true)
    const late = reduceInstanceStatus(disconnected.next, event('connected', '2026-12-14T20:01:00.000000Z'))
    expect(late.accept).toBe(false)
    expect(late.next.status).toBe('disconnected')
  })

  it('aceita a leitura autorizada e descarta dado sensível ou versão inválida', () => {
    const row = {
      status: 'disconnected',
      connected_at: null,
      instance_name: 'Atendimento',
      version: '2026-12-14T20:05:00.000000Z',
    }
    expect(parseAuthorizedStatusRow(row, COMPANY, INSTANCE)).toMatchObject({
      companyId: COMPANY,
      instanceId: INSTANCE,
      status: 'disconnected',
      instanceName: 'Atendimento',
    })
    expect(parseAuthorizedStatusRow(row, OTHER, INSTANCE)?.companyId).toBe(OTHER)
    expect(parseAuthorizedStatusRow({ ...row, phone: '5511999999999' }, COMPANY, INSTANCE)).toBeNull()
    expect(parseAuthorizedStatusRow({ ...row, provider_token: 'segredo' }, COMPANY, INSTANCE)).toBeNull()
    expect(parseAuthorizedStatusRow({ ...row, version: 'agora' }, COMPANY, INSTANCE)).toBeNull()
    expect(parseAuthorizedStatusRow(row, 'empresa', INSTANCE)).toBeNull()
  })

  it('não usa o payload quando a leitura autorizada vem vazia ou falha', async () => {
    const denied = await readAuthorizedInstanceStatus({
      rpc: async () => ({ data: [], error: null }),
    }, COMPANY, INSTANCE)
    const failed = await readAuthorizedInstanceStatus({
      rpc: async () => ({ data: null, error: { message: 'negado' } }),
    }, COMPANY, INSTANCE)
    const allowed = await readAuthorizedInstanceStatus({
      rpc: async (fn, args) => {
        expect(fn).toBe('read_whatsapp_instance_status_signal')
        expect(args).toEqual({ p_company_id: COMPANY, p_instance_id: INSTANCE })
        return {
          data: [{
            status: 'connected',
            connected_at: '2026-12-14T20:00:00',
            instance_name: 'Atendimento',
            version: '2026-12-14T20:06:00.000000Z',
          }],
          error: null,
        }
      },
    }, COMPANY, INSTANCE)
    expect(denied).toBeNull()
    expect(failed).toBeNull()
    expect(allowed?.status).toBe('connected')
    expect(allowed?.instanceName).toBe('Atendimento')
  })

  it('separa seller, instância Meta e outra empresa na inscrição', () => {
    const rows = [
      { id: INSTANCE, provider_type: 'uazapi', assigned_user_id: SELLER, available_to_all: false },
      { id: '10000000-0000-4000-8000-000000000002', provider_type: 'uazapi', assigned_user_id: OTHER, available_to_all: false },
      { id: '10000000-0000-4000-8000-000000000003', provider_type: 'meta', assigned_user_id: SELLER, available_to_all: true },
    ]
    const seller = { flag: true, role: 'seller', userId: SELLER }
    expect(subscriptionInstanceIds(rows, seller)).toEqual([INSTANCE])
    expect(filterVisibleInstances(rows, { flag: true, role: 'admin', userId: SELLER })).toHaveLength(3)
    expect(subscriptionInstanceIds(rows, undefined)).toEqual([
      INSTANCE,
      '10000000-0000-4000-8000-000000000002',
    ])
  })

  it('duas inscrições compartilham o canal privado e o cleanup remove os listeners', () => {
    const first = fakeClient()
    const seenA: number[] = []
    const seenB: number[] = []
    const stopA = listenInstanceStatus(first.client, COMPANY, INSTANCE, () => { seenA.push(1) })
    const stopB = listenInstanceStatus(first.client, COMPANY, INSTANCE, () => { seenB.push(1) })
    expect(first.created).toHaveLength(1)
    expect(first.created[0].private).toBe(true)
    first.created[0].emit(event('disconnected', '2026-12-14T20:05:00.000000Z'))
    first.created[0].emit({ ...event('connected', '2026-12-14T20:06:00.000000Z'), provider_token: 'x' })
    expect(seenA).toEqual([1, 1])
    expect(seenB).toEqual([1, 1])
    stopA()
    expect(first.removed).toEqual([])
    stopB()
    expect(first.removed).toEqual([`wi-status:${COMPANY}:${INSTANCE}`])
    const strict = listenInstanceStatus(first.client, COMPANY, INSTANCE, () => {})
    strict()
    const restored = listenInstanceStatus(first.client, COMPANY, INSTANCE, () => {})
    expect(first.created).toHaveLength(3)
    restored()

    resetInstanceStatusListeners()
    const second = fakeClient()
    const seenC: number[] = []
    const stopC = listenInstanceStatus(second.client, COMPANY, INSTANCE, () => { seenC.push(1) })
    second.created[0].emit(event('connected', '2026-12-14T20:07:00.000000Z'))
    expect(seenC).toEqual([1])
    stopC()
    expect(second.removed).toEqual([`wi-status:${COMPANY}:${INSTANCE}`])
  })

  it('o chat não recarrega conversas nem chama o provedor pelo broadcast', () => {
    const chat = readFileSync(resolve(import.meta.dirname, '../../../hooks/chat/useChatData.ts'), 'utf8')
    const client = readFileSync(resolve(import.meta.dirname, '../instanceStatusBroadcast.ts'), 'utf8')
    const hook = readFileSync(resolve(import.meta.dirname, '../../../hooks/chat/useInstanceStatusBroadcast.ts'), 'utf8')
    expect(chat).not.toContain("table: 'whatsapp_life_instances'")
    expect(chat).toContain('listConnectedInstances')
    expect(chat).toContain('whatsapp-instance-disconnected')
    expect(chat).toContain('whatsapp-instance-reconnected')
    expect(chat).not.toContain('fetchConversationsRef')
    expect(client).not.toContain('.send(')
    expect(client).not.toContain('fetch(')
    expect(client).toContain('read_whatsapp_instance_status_signal')
    expect(client).not.toContain('message?.payload')
    expect(hook).toContain('readAuthorizedInstanceStatus')
    expect(hook).toContain("'online'")
    expect(hook).toContain('visibilitychange')
    expect(hook).toContain('SIGNED_OUT')
    expect(hook).toContain('directoryKey')
    expect(hook).not.toContain('setInterval')
    expect(hook).not.toContain('sync_all_instances_status')
  })
})
