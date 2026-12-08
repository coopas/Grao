import { addDays, addMonths, type ISODate } from '@shared/dates'
import type { AmountStep, MonthKey, RecurrenceUnit } from '@shared/types'

export interface Schedule { unit: RecurrenceUnit; every: number; startDate: ISODate; endDate: ISODate | null }

const dayNumber = (d: ISODate): number => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000
const monthNumber = (d: ISODate): number => +d.slice(0, 4) * 12 + +d.slice(5, 7) - 1

/** A k-ésima data (k >= 0); mês e ano contam a partir do início, sem acumular o dia preso. */
function nth(s: Schedule, k: number): ISODate {
  if (s.unit === 'mes') return addMonths(s.startDate, k * s.every)
  if (s.unit === 'ano') return addMonths(s.startDate, k * s.every * 12)
  return addDays(s.startDate, k * s.every * (s.unit === 'semana' ? 7 : 1))
}

/** Um k seguro (nunca depois) de onde começar a procurar a data `from`. */
function firstIndex(s: Schedule, from: ISODate): number {
  if (from <= s.startDate) return 0
  const step = s.every * (s.unit === 'ano' ? 12 : s.unit === 'semana' ? 7 : 1)
  const span = s.unit === 'mes' || s.unit === 'ano' ? monthNumber(from) - monthNumber(s.startDate) : dayNumber(from) - dayNumber(s.startDate)
  return Math.max(0, Math.floor(span / step) - 1)
}

/** Datas em [from, to], ambas inclusivas. Mês e ano contam a partir de startDate (k·every), sem acumular o dia preso. */
export function occurrences(s: Schedule, from: ISODate, to: ISODate): ISODate[] {
  const last = s.endDate !== null && s.endDate < to ? s.endDate : to
  const out: ISODate[] = []
  for (let k = firstIndex(s, from); ; k++) {
    const d = nth(s, k)
    if (d > last) break
    if (d >= from) out.push(d)
  }
  return out
}

/** Próxima data estritamente depois de `after`, ou null se a data final já passou. */
export function nextOccurrence(s: Schedule, after: ISODate): ISODate | null {
  for (let k = firstIndex(s, after); ; k++) {
    const d = nth(s, k)
    if (s.endDate !== null && d > s.endDate) return null
    if (d > after) return d
  }
}

/** O passo mais recente com fromDate <= date (a lista pode vir fora de ordem; antes do primeiro, vale o primeiro). */
export function amountOn(amounts: AmountStep[], date: ISODate): number {
  let best: AmountStep | null = null
  let first: AmountStep | null = null
  for (const a of amounts) {
    if (first === null || a.fromDate < first.fromDate) first = a
    if (a.fromDate <= date && (best === null || a.fromDate > best.fromDate)) best = a
  }
  return (best ?? first)?.amountCents ?? 0
}

/**
 * O que gerar hoje. Ativa: as ocorrências em (generatedThrough, min(today, endDate)] (sem cursor, desde startDate).
 * Pausada ou bloqueada (conta/cartão/categoria arquivados): nada, e o cursor avança — o período nunca é cobrado depois.
 * Relógio voltado (today < cursor): nada, e o cursor não volta.
 */
export function dueForGeneration(
  r: { schedule: Schedule; generatedThrough: ISODate | null; paused: boolean; blocked: boolean }, today: ISODate
): { create: ISODate[]; through: ISODate } {
  const cursor = r.generatedThrough
  if (cursor !== null && today < cursor) return { create: [], through: cursor }
  if (r.paused || r.blocked) return { create: [], through: today }
  const from = cursor === null ? r.schedule.startDate : addDays(cursor, 1)
  return { create: occurrences(r.schedule, from, today), through: today }
}

/** Soma das ocorrências do mês, para as recorrências ativas dadas. */
export function monthlyTotal(items: { schedule: Schedule; amounts: AmountStep[]; active: boolean }[], month: MonthKey): number {
  const from = `${month}-01`
  const to = addDays(addMonths(from, 1), -1)
  let total = 0
  for (const it of items) {
    if (!it.active) continue
    for (const d of occurrences(it.schedule, from, to)) total += amountOn(it.amounts, d)
  }
  return total
}
