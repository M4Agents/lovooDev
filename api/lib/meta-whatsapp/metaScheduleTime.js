const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^\d{2}:\d{2}$/

export function assertScheduleZone(timezone) {
  if (typeof timezone !== 'string' || timezone.length < 1 || timezone.length > 64) return false
  if (timezone.includes('://') || /\s/.test(timezone)) return false
  try {
    Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date())
    return true
  } catch {
    return false
  }
}

export function zonedLocalToUtc(date, time, timeZone) {
  if (!DATE_RE.test(date) || !TIME_RE.test(time) || !assertScheduleZone(timeZone)) return null
  const [year, month, day] = date.split('-').map(Number)
  const [hour, minute] = time.split(':').map(Number)
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0)
  let instant = utcGuess
  for (let pass = 0; pass < 2; pass += 1) {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }).formatToParts(new Date(instant)).map((part) => [part.type, part.value]),
    )
    const zoned = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      parts.hour === '24' ? 0 : Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    )
    instant += utcGuess - zoned
  }
  const result = new Date(instant)
  return Number.isNaN(result.getTime()) ? null : result
}

function pad(value) {
  return String(value).padStart(2, '0')
}

export function addLocalDays(date, days) {
  const [year, month, day] = date.split('-').map(Number)
  const next = new Date(Date.UTC(year, month - 1, day + days))
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`
}

export function addLocalMonths(date, dayOfMonth) {
  const [year, month, day] = date.split('-').map(Number)
  const targetDay = dayOfMonth || day
  const next = new Date(Date.UTC(year, month, 1))
  const last = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate()
  next.setUTCDate(Math.min(targetDay, last))
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`
}

export function nextLocalDate(date, recurringType, config) {
  if (recurringType === 'daily') return addLocalDays(date, 1)
  if (recurringType === 'weekly') {
    const days = Array.isArray(config?.days_of_week)
      ? config.days_of_week.map(Number).filter((day) => day >= 0 && day <= 6)
      : []
    if (days.length === 0) return addLocalDays(date, 7)
    const current = new Date(`${date}T00:00:00Z`).getUTCDay()
    const ahead = days
      .map((day) => (day - current + 7) % 7)
      .filter((delta) => delta > 0)
      .sort((left, right) => left - right)[0]
    return addLocalDays(date, ahead || 7)
  }
  if (recurringType === 'monthly') return addLocalMonths(date, Number(config?.day_of_month) || 0)
  return null
}

export function nextOccurrence(row) {
  if (!row || row.recurring_type === 'none') return null
  const date = nextLocalDate(row.scheduled_local_date, row.recurring_type, row.recurring_config)
  if (!date) return null
  if (row.recurring_config?.end_date && date > row.recurring_config.end_date) return null
  const scheduledFor = zonedLocalToUtc(date, String(row.scheduled_local_time).slice(0, 5), row.timezone)
  if (!scheduledFor) return null
  return { date, time: String(row.scheduled_local_time).slice(0, 5), scheduledFor }
}
