export type LeadTagMatchMode = 'and' | 'or'

export const DEFAULT_LEAD_TAG_MODE: LeadTagMatchMode = 'and'

/**
 * Última consulta confirmada da listagem de Leads.
 * Não inclui page, limit nem offset.
 * A exportação futura deve usar este objeto, não os rascunhos da tela.
 */
export interface AppliedLeadListCriteria {
  search: string
  status?: string
  origin?: string
  responsibleUserId?: string
  dateRange?: { start: string; end: string }
  tagIds: string[]
  tagMode: LeadTagMatchMode
}

let lastAppliedLeadListCriteria: AppliedLeadListCriteria | null = null

export function rememberAppliedLeadListCriteria(
  criteria: AppliedLeadListCriteria | null,
): void {
  lastAppliedLeadListCriteria = criteria
}

export function getAppliedLeadListCriteria(): AppliedLeadListCriteria | null {
  return lastAppliedLeadListCriteria
}

export function appliedLeadListHasConstraints(
  criteria: AppliedLeadListCriteria | null,
): boolean {
  if (!criteria) return false
  return Boolean(
    criteria.search
    || criteria.status
    || criteria.origin
    || criteria.responsibleUserId
    || criteria.dateRange
    || criteria.tagIds.length > 0
  )
}

export function sameLeadTagSelection(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const pending = new Set(right)
  return left.every((tagId) => pending.has(tagId))
}

export function leadTagFilterIsPending(
  draftTagIds: readonly string[],
  draftTagMode: LeadTagMatchMode,
  appliedTagIds: readonly string[],
  appliedTagMode: LeadTagMatchMode,
): boolean {
  return !sameLeadTagSelection(draftTagIds, appliedTagIds) || draftTagMode !== appliedTagMode
}

export function buildAppliedLeadListCriteria(input: {
  search: string
  status: string
  origin: string
  responsibleUserId: string
  dateRange?: { start: string; end: string }
  tagIds: readonly string[]
  tagMode: LeadTagMatchMode
}): AppliedLeadListCriteria {
  const tagIds = [...input.tagIds]
  return {
    search: input.search,
    status: input.status || undefined,
    origin: input.origin || undefined,
    responsibleUserId: input.responsibleUserId || undefined,
    dateRange: input.dateRange,
    tagIds,
    tagMode: tagIds.length > 0 ? input.tagMode : DEFAULT_LEAD_TAG_MODE,
  }
}
