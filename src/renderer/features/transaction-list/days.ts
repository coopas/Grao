import { localDate, todayLocal, yesterdayLocal, type ISODate } from '@shared/dates'
import type { Transaction } from '@shared/types'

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

const DAY = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: 'numeric', month: 'long' })
const DAY_YEAR = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })

/** "Hoje", "Ontem" ou "sex., 4 de dezembro" (com o ano, se não for o atual). */
export function dayLabel(date: ISODate, now: Date = new Date()): string {
  if (date === todayLocal(now)) return 'Hoje'
  if (date === yesterdayLocal(now)) return 'Ontem'
  const local = localDate(date)
  return (local.getFullYear() === now.getFullYear() ? DAY : DAY_YEAR).format(local)
}

const DAY_MONTH = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long' })
const DAY_MONTH_YEAR = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' })

/** "8 de dezembro", "6 a 12 de dezembro", "29 de novembro a 5 de dezembro" (com o ano se cruzar o ano). */
export function rangeLabel({ from, to }: { from: ISODate; to: ISODate }): string {
  const [a, b] = [localDate(from), localDate(to)]
  if (from === to) return DAY_MONTH.format(a)
  if (a.getFullYear() !== b.getFullYear()) return `${DAY_MONTH_YEAR.format(a)} a ${DAY_MONTH_YEAR.format(b)}`
  if (a.getMonth() === b.getMonth()) return `${a.getDate()} a ${DAY_MONTH.format(b)}`
  return `${DAY_MONTH.format(a)} a ${DAY_MONTH.format(b)}`
}

const MONTH = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' })

/** "Dezembro de 2026" */
export function monthLabel(firstDay: ISODate): string {
  const text = MONTH.format(localDate(firstDay))
  return text.charAt(0).toUpperCase() + text.slice(1)
}
