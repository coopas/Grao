import { localDate, todayLocal, yesterdayLocal, type ISODate } from '@shared/dates'
import type { Transaction } from '@shared/types'
import { dayMonth, dayMonthYear, dayNumber, weekdayName } from '../../dateWords'

export interface DayGroup {
  date: ISODate
  rows: Transaction[]
  /** Receitas pagas menos despesas pagas do dia; transferências não entram. */
  netCents: number
  /** Há alguma receita ou despesa paga no dia (senão o total não é mostrado). */
  counted: boolean
}

/** Agrupa a lista (já em ordem de data decrescente) por dia. */
export function groupByDay(rows: Transaction[]): DayGroup[] {
  const groups: DayGroup[] = []
  for (const tx of rows) {
    let group = groups[groups.length - 1]
    if (!group || group.date !== tx.date) {
      group = { date: tx.date, rows: [], netCents: 0, counted: false }
      groups.push(group)
    }
    group.rows.push(tx)
    if (tx.status === 'pago' && tx.kind !== 'transferencia') group.counted = true
    if (tx.status === 'pago') {
      if (tx.kind === 'receita') group.netCents += tx.amountCents
      else if (tx.kind === 'despesa') group.netCents -= tx.amountCents
    }
  }
  return groups
}


/** "Hoje", "Ontem" ou "sex., 4 de dezembro" (com o ano, se não for o atual). */
export function dayLabel(date: ISODate, now: Date = new Date()): string {
  if (date === todayLocal(now)) return 'Hoje'
  if (date === yesterdayLocal(now)) return 'Ontem'
  const sameYear = Number(date.slice(0, 4)) === now.getFullYear()
  return `${weekdayName(date, true)}, ${sameYear ? dayMonth(date) : dayMonthYear(date)}`
}

/** "8 de dezembro", "6 a 12 de dezembro", "29 de novembro a 5 de dezembro" (com o ano se cruzar o ano). */
export function rangeLabel({ from, to }: { from: ISODate; to: ISODate }): string {
  if (from === to) return dayMonth(from)
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${dayMonthYear(from)} a ${dayMonthYear(to)}`
  if (from.slice(0, 7) === to.slice(0, 7)) return `${dayNumber(Number(from.slice(8, 10)))} a ${dayMonth(to)}`
  return `${dayMonth(from)} a ${dayMonth(to)}`
}

const MONTH = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' })

/** "Dezembro de 2026" */
export function monthLabel(firstDay: ISODate): string {
  const text = MONTH.format(localDate(firstDay))
  return text.charAt(0).toUpperCase() + text.slice(1)
}
