import { addMonths, monthKey, type ISODate } from '@shared/dates'
import type { MonthKey } from '@shared/types'

export interface CardDays { closingDay: number; dueDay: number }
export interface StoredCycle { closeMonth: MonthKey; closingDate: ISODate }

const pad2 = (n: number): string => String(n).padStart(2, '0')

export function addMonthsToKey(m: MonthKey, n: number): MonthKey {
  return monthKey(addMonths(`${m}-01`, n))
}

/** Dia `day` do mês `m`, preso ao último dia do mês. */
export function dayInMonth(m: MonthKey, day: number): ISODate {
  const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate()
  return `${m}-${pad2(Math.min(day, last))}`
}

export function closingDate(m: MonthKey, closingDay: number): ISODate {
  return dayInMonth(m, closingDay)
}

/** Primeiro `dueDay` (preso ao fim do mês) estritamente depois do fechamento de `m`. */
export function dueDate(m: MonthKey, days: CardDays): ISODate {
  const sameMonth = dayInMonth(m, days.dueDay)
  return sameMonth > closingDate(m, days.closingDay) ? sameMonth : dayInMonth(addMonthsToKey(m, 1), days.dueDay)
}

/** Antes do fechamento do próprio mês → esse mês; no dia ou depois → o seguinte. */
export function invoiceMonthByRule(date: ISODate, closingDay: number): MonthKey {
  const m = monthKey(date)
  return date < closingDate(m, closingDay) ? m : addMonthsToKey(m, 1)
}

/** Fechamento de `m`: o guardado, se houver; senão o da regra. */
function closingOf(m: MonthKey, closingDay: number, stored: StoredCycle[]): ISODate {
  return stored.find((s) => s.closeMonth === m)?.closingDate ?? closingDate(m, closingDay)
}

/** Igual, mas um mês com fatura guardada usa o fechamento guardado: a primeira entre regra−1, regra e regra+1 cujo fechamento é depois de `date`. */
export function invoiceMonthFor(date: ISODate, closingDay: number, stored: StoredCycle[]): MonthKey {
  const rule = invoiceMonthByRule(date, closingDay)
  for (const m of [addMonthsToKey(rule, -1), rule]) {
    if (closingOf(m, closingDay, stored) > date) return m
  }
  return addMonthsToKey(rule, 1)
}

/** Fatura anterior, a da regra e a seguinte (o "mover" do formulário). */
export function invoiceChoices(
  date: ISODate, closingDay: number, stored: StoredCycle[]
): { previous: MonthKey; rule: MonthKey; next: MonthKey } {
  const rule = invoiceMonthFor(date, closingDay, stored)
  return { previous: addMonthsToKey(rule, -1), rule, next: addMonthsToKey(rule, 1) }
}

/** Véspera de `d`, em aritmética de texto. */
function dayBefore(d: ISODate): ISODate {
  const m = monthKey(d)
  const day = Number(d.slice(8, 10))
  return day > 1 ? `${m}-${pad2(day - 1)}` : dayInMonth(addMonthsToKey(m, -1), 31)
}

/** Compras de `from` (fechamento anterior) a `to` (véspera do fechamento). */
export function cycleRange(m: MonthKey, closingDay: number, stored: StoredCycle[]): { from: ISODate; to: ISODate } {
  return {
    from: closingOf(addMonthsToKey(m, -1), closingDay, stored),
    to: dayBefore(closingOf(m, closingDay, stored))
  }
}
