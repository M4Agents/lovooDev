import { describe, expect, it } from 'vitest'
import {
  appliedLeadListHasConstraints,
  buildAppliedLeadListCriteria,
  DEFAULT_LEAD_TAG_MODE,
  getAppliedLeadListCriteria,
  leadTagFilterIsPending,
  rememberAppliedLeadListCriteria,
  sameLeadTagSelection,
} from './appliedLeadFilters'

describe('critérios aplicados da listagem de leads', () => {
  it('não marca pendência quando a seleção e o operador coincidem', () => {
    expect(sameLeadTagSelection(['b', 'a'], ['a', 'b'])).toBe(true)
    expect(leadTagFilterIsPending(['a', 'b'], 'and', ['b', 'a'], 'and')).toBe(false)
  })

  it('marca pendência ao trocar tags ou operador', () => {
    expect(leadTagFilterIsPending(['a'], 'and', [], 'and')).toBe(true)
    expect(leadTagFilterIsPending(['a', 'b'], 'or', ['a', 'b'], 'and')).toBe(true)
  })

  it('monta um único critério reutilizável e volta o operador para E sem tags', () => {
    const criteria = buildAppliedLeadListCriteria({
      search: 'ana',
      status: 'novo',
      origin: '',
      responsibleUserId: 'joao',
      dateRange: { start: '2026-01-01', end: '2026-01-31' },
      tagIds: ['cliente', 'interessado'],
      tagMode: 'or',
    })

    expect(criteria).toEqual({
      search: 'ana',
      status: 'novo',
      origin: undefined,
      responsibleUserId: 'joao',
      dateRange: { start: '2026-01-01', end: '2026-01-31' },
      tagIds: ['cliente', 'interessado'],
      tagMode: 'or',
    })

    expect(buildAppliedLeadListCriteria({
      search: '',
      status: '',
      origin: '',
      responsibleUserId: '',
      tagIds: [],
      tagMode: 'or',
    }).tagMode).toBe(DEFAULT_LEAD_TAG_MODE)
  })

  it('guarda a última consulta sem page, limit ou offset', () => {
    const criteria = buildAppliedLeadListCriteria({
      search: 'ana',
      status: 'novo',
      origin: 'manual',
      responsibleUserId: 'unassigned',
      dateRange: { start: '2026-02-01T00:00:00.000Z', end: '2026-02-10T23:59:59.000Z' },
      tagIds: ['cliente'],
      tagMode: 'and',
    })

    rememberAppliedLeadListCriteria(criteria)

    expect(getAppliedLeadListCriteria()).toEqual(criteria)
    expect(criteria).not.toHaveProperty('page')
    expect(criteria).not.toHaveProperty('limit')
    expect(criteria).not.toHaveProperty('offset')
    expect(Object.keys(criteria).sort()).toEqual([
      'dateRange',
      'origin',
      'responsibleUserId',
      'search',
      'status',
      'tagIds',
      'tagMode',
    ])
    expect(appliedLeadListHasConstraints(criteria)).toBe(true)
    expect(appliedLeadListHasConstraints(null)).toBe(false)
    expect(appliedLeadListHasConstraints(buildAppliedLeadListCriteria({
      search: '',
      status: '',
      origin: '',
      responsibleUserId: '',
      tagIds: [],
      tagMode: 'and',
    }))).toBe(false)
  })
})
