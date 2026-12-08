import { addDays, addMonths, localDate, type ISODate } from '@shared/dates'
import type { MonthKey } from '@shared/types'

// A grade do mês: semanas de domingo a sábado, como nos calendários brasileiros.

/** Primeiro dia do mês ('2026-12' → '2026-12-01'). */
export const firstOfMonth = (month: MonthKey): ISODate => `${month}-01`

/** O mês de uma data ('2026-12-15' → '2026-12'). */
export const monthOf = (date: ISODate): MonthKey => date.slice(0, 7)

/** O mês `n` meses depois (ou antes) de `month`. */
export const shiftMonth = (month: MonthKey, n: number): MonthKey => monthOf(addMonths(firstOfMonth(month), n))

/** 42 dias (6 semanas, domingo primeiro) que cobrem o mês de `month`. */
export function calendarGrid(month: MonthKey): ISODate[] {
  const first = firstOfMonth(month)
  const start = addDays(first, -localDate(first).getDay())
  return Array.from({ length: 42 }, (_, i) => addDays(start, i))
}

/** Quantas semanas da grade têm algum dia do mês: 4 (fevereiro começando no domingo), 5 ou 6. */
export function weeksIn(month: MonthKey): number {
  const grid = calendarGrid(month)
  let weeks = 6
  while (weeks > 1 && !grid.slice((weeks - 1) * 7, weeks * 7).some((d) => monthOf(d) === month)) weeks--
  return weeks
}

/** Os dias mostrados: só as semanas com algum dia do mês. */
export function shownDays(month: MonthKey): ISODate[] {
  return calendarGrid(month).slice(0, weeksIn(month) * 7)
}
