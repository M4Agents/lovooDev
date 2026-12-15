const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const VERSION = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/
const SENSITIVE_KEY = /token|secret|phone|authorization|credential|lock_token|hash|password|provider/i

export const INSTANCE_STATUS_BROADCAST = 'instance_status'
export const DISCONNECTED_EVENT = 'whatsapp-instance-disconnected'
export const RECONNECTED_EVENT = 'whatsapp-instance-reconnected'
export const INSTANCE_DIRECTORY_CHANGED = 'lovoo:instance-directory-changed'

export function notifyInstanceDirectoryChanged(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(INSTANCE_DIRECTORY_CHANGED))
}

export interface InstanceStatusEvent {
  instanceId: string
  companyId: string
  status: string
  connectedAt: string | null
  instanceName: string | null
  version: string
}

export interface AppliedStatus {
  status: string
  version: string
}

export interface InstanceVisibility {
  flag?: boolean
  role?: string
  userId?: string
}

type Listener = (event: InstanceStatusEvent) => void

interface StatusChannel {
  on: (type: string, filter: { event: string }, callback: (message: { payload?: unknown }) => void) => StatusChannel
  subscribe: () => StatusChannel
}

interface StatusClient {
  channel: (topic: string, options: { config: { private: true } }) => StatusChannel
  removeChannel: (channel: StatusChannel) => void
}

const listeners = new Map<string, Set<Listener>>()
const channels = new Map<string, StatusChannel>()

export function instanceStatusTopic(companyId: string, instanceId: string): string {
  return `wi-status:${companyId}:${instanceId}`
}

export function resetInstanceStatusListeners(): void {
  listeners.clear()
  channels.clear()
}

export function parseInstanceStatusPayload(payload: unknown, expectedCompanyId: string): InstanceStatusEvent | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const row = payload as Record<string, unknown>
  for (const key of Object.keys(row)) {
    if (SENSITIVE_KEY.test(key)) return null
  }
  const { instanceId, companyId, status, version, connectedAt, instanceName } = row
  if (typeof instanceId !== 'string' || !UUID.test(instanceId)) return null
  if (typeof companyId !== 'string' || !UUID.test(companyId) || companyId !== expectedCompanyId) return null
  if (typeof status !== 'string' || status.length === 0 || status.length > 40) return null
  if (typeof version !== 'string' || !VERSION.test(version)) return null
  if (connectedAt != null && typeof connectedAt !== 'string') return null
  if (instanceName != null && typeof instanceName !== 'string') return null
  return {
    instanceId,
    companyId,
    status,
    version,
    connectedAt: typeof connectedAt === 'string' ? connectedAt : null,
    instanceName: typeof instanceName === 'string' ? instanceName.slice(0, 120) : null,
  }
}

export function reduceInstanceStatus(
  previous: AppliedStatus | undefined,
  event: InstanceStatusEvent,
): { accept: boolean; next: AppliedStatus } {
  if (previous && event.version < previous.version) return { accept: false, next: previous }
  if (previous && event.version === previous.version && event.status === previous.status) {
    return { accept: false, next: previous }
  }
  return { accept: true, next: { status: event.status, version: event.version } }
}

export function filterVisibleInstances<T extends {
  id: string
  assigned_user_id?: string | null
  available_to_all?: boolean | null
}>(rows: T[], visibility?: InstanceVisibility): T[] {
  if (visibility?.flag && visibility.role === 'seller') {
    return rows.filter((row) => (
      row.assigned_user_id === visibility.userId || row.available_to_all === true
    ))
  }
  return rows
}

export function subscriptionInstanceIds(
  rows: Array<{
    id: string
    provider_type?: string | null
    assigned_user_id?: string | null
    available_to_all?: boolean | null
  }>,
  visibility?: InstanceVisibility,
): string[] {
  const uazapi = rows.filter((row) => row.provider_type === 'uazapi')
  return filterVisibleInstances(uazapi, visibility).map((row) => row.id)
}

export function listenInstanceStatus(
  client: StatusClient,
  companyId: string,
  instanceId: string,
  listener: Listener,
): () => void {
  const topic = instanceStatusTopic(companyId, instanceId)
  let group = listeners.get(topic)
  if (!group) {
    group = new Set()
    listeners.set(topic, group)
    const channel = client.channel(topic, { config: { private: true } })
    channel.on('broadcast', { event: INSTANCE_STATUS_BROADCAST }, (message) => {
      const parsed = parseInstanceStatusPayload(message?.payload, companyId)
      if (!parsed || parsed.instanceId !== instanceId) return
      for (const current of listeners.get(topic) || []) current(parsed)
    })
    channel.subscribe()
    channels.set(topic, channel)
  }
  group.add(listener)
  return () => {
    const current = listeners.get(topic)
    if (!current) return
    current.delete(listener)
    if (current.size > 0) return
    const channel = channels.get(topic)
    if (channel) client.removeChannel(channel)
    channels.delete(topic)
    listeners.delete(topic)
  }
}
