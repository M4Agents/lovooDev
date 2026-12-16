export type StartProvider = 'uazapi' | 'meta'

export interface StartInstanceOption {
  key: string
  provider: StartProvider
  instanceId: string
  companyId: string
  label: string
}

const OFFICIAL_SUFFIX = ' — API Oficial'

export const OFFICIAL_ACCEPTED_NOT_OPENED =
  'O modelo foi aceito pela API Oficial. A entrega ainda não está confirmada e a conversa não pôde ser aberta agora.'

export function startOptionKey(provider: StartProvider, instanceId: string): string {
  return `${provider}:${instanceId}`
}

export function shouldSkipOfficialListing(
  company: { id?: string; meta_whatsapp_enabled?: boolean | null } | null | undefined,
  companyId: string,
): boolean {
  if (!company || company.id !== companyId) return false
  if (!Object.prototype.hasOwnProperty.call(company, 'meta_whatsapp_enabled')) return false
  return company.meta_whatsapp_enabled !== true
}

export function officialLoadFailureKind(error: unknown): 'denied' | 'failed' {
  const status = error && typeof error === 'object' && 'status' in error
    ? Number((error as { status?: unknown }).status)
    : NaN
  if (status === 401 || status === 403) return 'denied'
  if (error instanceof Error && error.message === 'Meta WhatsApp não habilitado para esta empresa') {
    return 'denied'
  }
  return 'failed'
}

export function connectedOfficialInstances<T extends { id?: string; status?: string }>(rows: T[]): T[] {
  return rows.filter((row) => row.status === 'connected' && Boolean(row.id))
}

function baseLabel(provider: StartProvider, name: string, phone: string | null): string {
  if (provider === 'uazapi') return name || phone || 'Instância'
  const visibleName = name || phone
  return visibleName ? `${visibleName}${OFFICIAL_SUFFIX}` : 'API Oficial'
}

export function buildStartInstanceOptions(input: {
  companyId: string
  uazapi: Array<{ id: string; instance_name?: string | null; phone_number?: string | null }>
  official: Array<{
    id: string
    display_name?: string | null
    verified_name?: string | null
    phone_number?: string | null
  }>
}): StartInstanceOption[] {
  const raw = [
    ...input.uazapi.map((row) => ({
      provider: 'uazapi' as const,
      instanceId: row.id,
      name: row.instance_name?.trim() || '',
      phone: row.phone_number?.trim() || null,
    })),
    ...input.official.map((row) => ({
      provider: 'meta' as const,
      instanceId: row.id,
      name: row.display_name?.trim() || row.verified_name?.trim() || '',
      phone: row.phone_number?.trim() || null,
    })),
  ]
  const bases = raw.map((row) => baseLabel(row.provider, row.name, row.phone))
  const counts = new Map<string, number>()
  for (const label of bases) counts.set(label, (counts.get(label) ?? 0) + 1)

  return raw.map((row, index) => {
    const base = bases[index]
    const duplicated = (counts.get(base) ?? 0) > 1
    return {
      key: startOptionKey(row.provider, row.instanceId),
      provider: row.provider,
      instanceId: row.instanceId,
      companyId: input.companyId,
      label: duplicated && row.phone ? `${base} (${row.phone})` : base,
    }
  })
}

export function resolveStartSelection(
  options: StartInstanceOption[],
  previousKey: string | null,
  officialStatus: 'ready' | 'failed',
): string {
  if (previousKey) return options.some((option) => option.key === previousKey) ? previousKey : ''
  if (officialStatus === 'ready' && options.length === 1) return options[0].key
  return ''
}

export function groupHasStartInstance(
  group: {
    companyId: string
    conversations: Array<{ id?: string; provider: string; instanceId: string; companyId: string }>
  } | null,
  companyId: string,
  instanceId: string,
): boolean {
  if (!group || group.companyId !== companyId) return false
  return group.conversations.some((row) => (
    row.companyId === companyId
    && row.provider === 'meta'
    && row.instanceId === instanceId
    && Boolean(row.id)
  ))
}
