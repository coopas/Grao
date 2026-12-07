import { todayLocal, type ISODate } from '@shared/dates'
import type { Transaction } from '@shared/types'
import { yesterdayLocal } from '../transaction-form/DateField'

export interface DayGroup {
  date: ISODate
  rows: Transaction[]
  /** Receitas pagas menos despesas pagas do dia; transferências não entram. */
  netCents: number
}

/** Agrupa a lista (já em ordem de data decrescente) por dia. */
export function groupByDay(rows: Transaction[]): DayGroup[] {
  const groups: DayGroup[] = []
  for (const tx of rows) {
    let group = groups[groups.length - 1]
    if (!group || group.date !== tx.date) {
      group = { date: tx.date, rows: [], netCents: 0 }
      groups.push(group)
    }
    group.rows.push(tx)
    if (tx.status === 'pago') {
      if (tx.kind === 'receita') group.netCents += tx.amountCents
      else if (tx.kind === 'despesa') group.netCents -= tx.amountCents
    }
  }
  return groups
}

const DAY = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: 'numeric', month: 'long' })
const DAY_YEAR = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })

/** "Hoje", "Ontem" ou "sex., 4 de dezembro" (com o ano, se não for o atual). */
export function dayLabel(date: ISODate, now: Date = new Date()): string {
  if (date === todayLocal(now)) return 'Hoje'
  if (date === yesterdayLocal(now)) return 'Ontem'
  const [y, m, d] = [Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10))]
  const local = new Date(y, m - 1, d)
  return (y === now.getFullYear() ? DAY : DAY_YEAR).format(local)
}

const MONTH = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' })

/** "Dezembro de 2026" */
export function monthLabel(firstDay: ISODate): string {
  const text = MONTH.format(new Date(Number(firstDay.slice(0, 4)), Number(firstDay.slice(5, 7)) - 1, 1))
  return text.charAt(0).toUpperCase() + text.slice(1)
}
