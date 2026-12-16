// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { PeriodFilter } from '../PeriodFilter'
import type { PeriodFilter as PeriodValue } from '../../types/analytics'

const labels: Record<string, string> = {
  'groups.shortTerm': 'Curto prazo',
  'groups.monthly': 'Mensal',
  'groups.longTerm': 'Longo prazo',
  'periods.all': 'Todo período',
  'periods.today': 'Hoje',
  'periods.yesterday': 'Ontem',
  'periods.7days': 'Últimos 7 dias',
  'periods.15days': 'Últimos 15 dias',
  'periods.30days': 'Últimos 30 dias',
  'periods.this_month': 'Este mês',
  'periods.last_month': 'Mês passado',
  'periods.90days': 'Últimos 90 dias',
  'periods.this_quarter': 'Este trimestre',
  'periods.this_year': 'Ano atual',
  'periods.custom': 'Período personalizado',
  'custom.title': 'Período personalizado',
  'custom.startDate': 'Data de início',
  'custom.endDate': 'Data de término',
  'custom.apply': 'Aplicar período',
  'custom.placeholder': 'dd/mm/aaaa',
  'validation.startBeforeEnd': 'A data de início deve ser anterior à data de término.',
  'autoRefresh': 'Atualização automática',
}

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => labels[key] ?? key,
  }),
}))

const ALL: PeriodValue = { type: 'all', label: 'Todo período' }
const PRESETS: Array<[PeriodValue['type'], string]> = [
  ['all', 'Todo período'],
  ['today', 'Hoje'],
  ['yesterday', 'Ontem'],
  ['7days', 'Últimos 7 dias'],
  ['15days', 'Últimos 15 dias'],
  ['30days', 'Últimos 30 dias'],
  ['this_month', 'Este mês'],
  ['last_month', 'Mês passado'],
  ['90days', 'Últimos 90 dias'],
  ['this_quarter', 'Este trimestre'],
  ['this_year', 'Ano atual'],
]

function appliedCustom(): PeriodValue {
  return {
    type: 'custom',
    label: 'Período personalizado',
    startDate: new Date(2026, 2, 1, 0, 0, 0),
    endDate: new Date(2026, 2, 5, 23, 59, 59),
  }
}

function renderFilter(period: PeriodValue = ALL, showAll = true) {
  const onPeriodChange = vi.fn()
  render(
    <PeriodFilter
      selectedPeriod={period}
      onPeriodChange={onPeriodChange}
      showAll={showAll}
    />
  )
  return { onPeriodChange }
}

function open(name: string) {
  fireEvent.click(screen.getAllByRole('button', { name })[0])
}

function startInput() {
  return screen.getByLabelText('Data de início') as HTMLInputElement
}

function endInput() {
  return screen.getByLabelText('Data de término') as HTMLInputElement
}

function typeDate(input: HTMLInputElement, value: string) {
  fireEvent.focus(input)
  fireEvent.input(input, { target: { value } })
  fireEvent.change(input, { target: { value } })
}

function applyButton() {
  return screen.getByRole('button', { name: 'Aplicar período' }) as HTMLButtonElement
}

function clickOption(name: string) {
  const matches = screen.getAllByRole('button', { name })
  fireEvent.click(matches[matches.length - 1])
}

function expectClosed() {
  expect(screen.queryByLabelText('Data de início')).toBeNull()
}

describe('PeriodFilter período personalizado', () => {
  beforeEach(() => {
    cleanup()
  })

  it('não aplica ao preencher somente a data inicial', () => {
    const { onPeriodChange } = renderFilter()
    open('Todo período')
    typeDate(startInput(), '2026-01-10')
    expect(onPeriodChange).not.toHaveBeenCalled()
    expect(startInput().value).toBe('2026-01-10')
    expect(applyButton().disabled).toBe(true)
  })

  it('não aplica ao preencher somente a data final', () => {
    const { onPeriodChange } = renderFilter()
    open('Todo período')
    typeDate(endInput(), '2026-01-20')
    expect(onPeriodChange).not.toHaveBeenCalled()
    expect(endInput().value).toBe('2026-01-20')
    expect(applyButton().disabled).toBe(true)
  })

  it('não aplica ao preencher as duas datas por digitação ou calendário', () => {
    const { onPeriodChange } = renderFilter()
    open('Todo período')
    typeDate(startInput(), '2026-01-10')
    typeDate(endInput(), '2026-01-20')
    expect(onPeriodChange).not.toHaveBeenCalled()
    expect(screen.getAllByRole('button', { name: 'Todo período' }).length).toBeGreaterThan(0)
    expect(endInput().value).toBe('2026-01-20')
    expect(applyButton().disabled).toBe(false)
  })

  it('não aplica ao editar um período personalizado já confirmado', () => {
    const { onPeriodChange } = renderFilter(appliedCustom())
    open('Período personalizado')
    expect(startInput().value).toBe('2026-03-01')
    expect(endInput().value).toBe('2026-03-05')
    typeDate(endInput(), '2026-03-20')
    expect(onPeriodChange).not.toHaveBeenCalled()
    expect(screen.getAllByRole('button', { name: 'Período personalizado' }).length).toBeGreaterThan(0)
  })

  it('aplica o intervalo uma única vez ao confirmar', () => {
    const { onPeriodChange } = renderFilter()
    open('Todo período')
    typeDate(startInput(), '2026-01-10')
    typeDate(endInput(), '2026-01-20')
    fireEvent.click(applyButton())

    expect(onPeriodChange).toHaveBeenCalledTimes(1)
    const next = onPeriodChange.mock.calls[0][0] as PeriodValue
    expect(next.type).toBe('custom')
    expect(next.startDate?.getFullYear()).toBe(2026)
    expect(next.startDate?.getMonth()).toBe(0)
    expect(next.startDate?.getDate()).toBe(10)
    expect(next.startDate?.getHours()).toBe(0)
    expect(next.startDate?.getMinutes()).toBe(0)
    expect(next.endDate?.getDate()).toBe(20)
    expect(next.endDate?.getHours()).toBe(23)
    expect(next.endDate?.getMinutes()).toBe(59)
    expect(next.endDate?.getSeconds()).toBe(59)
    expectClosed()
  })

  it('aceita um único dia', () => {
    const { onPeriodChange } = renderFilter()
    open('Todo período')
    typeDate(startInput(), '2026-04-01')
    typeDate(endInput(), '2026-04-01')
    expect(applyButton().disabled).toBe(false)
    fireEvent.click(applyButton())
    expect(onPeriodChange).toHaveBeenCalledTimes(1)
    const next = onPeriodChange.mock.calls[0][0] as PeriodValue
    expect(next.startDate?.getDate()).toBe(1)
    expect(next.endDate?.getDate()).toBe(1)
    expect(next.startDate && next.endDate && next.startDate < next.endDate).toBe(true)
  })

  it('fecha sem nova atualização quando o intervalo confirmado é o mesmo', () => {
    const { onPeriodChange } = renderFilter(appliedCustom())
    open('Período personalizado')
    fireEvent.click(applyButton())
    expect(onPeriodChange).not.toHaveBeenCalled()
    expectClosed()
  })

  it('mantém o botão desabilitado e explica quando o início é posterior ao fim', () => {
    const { onPeriodChange } = renderFilter()
    open('Todo período')
    typeDate(startInput(), '2026-05-20')
    typeDate(endInput(), '2026-05-01')
    expect(applyButton().disabled).toBe(true)
    expect(screen.getByText('A data de início deve ser anterior à data de término.').textContent)
      .toBe('A data de início deve ser anterior à data de término.')
    fireEvent.click(applyButton())
    expect(onPeriodChange).not.toHaveBeenCalled()
  })

  it('descarta o rascunho no primeiro clique fora, mesmo com o campo focado', () => {
    const { onPeriodChange } = renderFilter(appliedCustom())
    open('Período personalizado')
    const end = endInput()
    typeDate(end, '2026-03-28')
    end.focus()
    expect(document.activeElement).toBe(end)
    const outside = document.createElement('button')
    outside.type = 'button'
    outside.textContent = 'Área externa'
    document.body.appendChild(outside)
    fireEvent.mouseDown(outside)
    outside.remove()
    expect(onPeriodChange).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Data de término')).toBeNull()
    open('Período personalizado')
    expect(endInput().value).toBe('2026-03-05')
  })

  it('descarta o rascunho ao pressionar Escape', () => {
    const { onPeriodChange } = renderFilter()
    open('Todo período')
    typeDate(startInput(), '2026-02-01')
    typeDate(endInput(), '2026-02-10')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onPeriodChange).not.toHaveBeenCalled()
    expectClosed()
    open('Todo período')
    expect(startInput().value).toBe('')
    expect(endInput().value).toBe('')
  })

  it('descarta o rascunho ao fechar pelo próprio seletor', () => {
    const { onPeriodChange } = renderFilter(appliedCustom())
    open('Período personalizado')
    typeDate(startInput(), '2026-06-01')
    fireEvent.click(screen.getAllByRole('button', { name: 'Período personalizado' })[0])
    expect(onPeriodChange).not.toHaveBeenCalled()
    open('Período personalizado')
    expect(startInput().value).toBe('2026-03-01')
    expect(endInput().value).toBe('2026-03-05')
  })

  it('mantém o rascunho na seleção e na navegação do calendário nativo', () => {
    const { onPeriodChange } = renderFilter()
    open('Todo período')
    const start = startInput()
    fireEvent.focus(start)
    fireEvent.change(start, { target: { value: '2026-08-03' } })
    fireEvent.mouseDown(start)
    fireEvent.keyDown(start, { key: 'PageUp' })
    expect(onPeriodChange).not.toHaveBeenCalled()
    expect(start.value).toBe('2026-08-03')
    expect(screen.queryByLabelText('Data de término')).not.toBeNull()
  })

  it('alterna entre a data inicial e a final sem aplicar nem fechar', () => {
    const { onPeriodChange } = renderFilter()
    open('Todo período')
    typeDate(startInput(), '2026-09-01')
    fireEvent.mouseDown(endInput())
    typeDate(endInput(), '2026-09-12')
    expect(onPeriodChange).not.toHaveBeenCalled()
    expect(startInput().value).toBe('2026-09-01')
    expect(endInput().value).toBe('2026-09-12')
    expect(applyButton().disabled).toBe(false)
  })

  it('aplica o período pronto e descarta o rascunho personalizado', () => {
    const { onPeriodChange } = renderFilter()
    open('Todo período')
    typeDate(startInput(), '2026-01-01')
    typeDate(endInput(), '2026-01-31')
    fireEvent.click(screen.getByRole('button', { name: 'Hoje' }))
    expect(onPeriodChange).toHaveBeenCalledTimes(1)
    expect(onPeriodChange.mock.calls[0][0].type).toBe('today')
    expectClosed()
    open('Todo período')
    expect(startInput().value).toBe('')
    expect(endInput().value).toBe('')
  })

  it('aplica imediatamente cada período predefinido', () => {
    const { onPeriodChange } = renderFilter()
    PRESETS.forEach(([type, name], index) => {
      open('Todo período')
      clickOption(name)
      expect(onPeriodChange).toHaveBeenCalledTimes(index + 1)
      expect(onPeriodChange.mock.calls[index][0].type).toBe(type)
      expectClosed()
    })
  })
})
