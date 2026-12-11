import { addDays, addMonths, isISODate, type ISODate } from '@shared/dates'
import type { AmountStep, MonthKey, RecurrenceUnit } from '@shared/types'
import { businessDayOf, validRule } from './businessDays'

export interface Schedule {
  unit: RecurrenceUnit; every: number; startDate: ISODate; endDate: ISODate | null
  /** Mensal num dia útil: o N-ésimo do mês (1 a 20) ou o último (-1). Só vale com 'mes'. */
  businessDay?: number | null
}

const dayNumber = (d: ISODate): number => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000
const monthNumber = (d: ISODate): number => +d.slice(0, 4) * 12 + +d.slice(5, 7) - 1

const UNITS: readonly string[] = ['dia', 'semana', 'mes', 'ano']

/** Agenda utilizável: frequência conhecida, `every` inteiro >= 1, datas reais e fim não antes do início. */
function validSchedule(s: Schedule): boolean {
  return UNITS.includes(s.unit) && Number.isInteger(s.every) && s.every >= 1
    && typeof s.startDate === 'string' && isISODate(s.startDate)
    && (s.endDate === null || (typeof s.endDate === 'string' && isISODate(s.endDate) && s.endDate >= s.startDate))
}
const validDate = (d: unknown): d is ISODate => typeof d === 'string' && isISODate(d)

/** A k-ésima data (k >= 0); mês e ano contam a partir do início, sem acumular o dia preso. */
function nth(s: Schedule, k: number): ISODate {
  if (s.unit === 'mes') {
    const d = addMonths(s.startDate, k * s.every)
    // Num dia útil: o mês da k-ésima, o dia pela regra.
    return s.businessDay != null && validRule(s.businessDay) ? businessDayOf(d.slice(0, 7), s.businessDay) : d
  }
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
  if (!validSchedule(s) || !validDate(from) || !validDate(to)) return []
  const last = s.endDate !== null && s.endDate < to ? s.endDate : to
  const out: ISODate[] = []
  // segunda barreira: `every >= 1`, então nunca há mais datas que dias na janela
  const cap = Math.max(0, dayNumber(last) - dayNumber(from)) + 3
  for (let k = firstIndex(s, from), n = 0; n < cap; k++, n++) {
    const d = nth(s, k)
    if (d > last) break
    // Num dia útil, a do mês do início pode cair antes dele: não conta. (Sem a regra, nunca acontece.)
    if (d >= from && d >= s.startDate) out.push(d)
  }
  return out
}

/** Próxima data estritamente depois de `after`, ou null se a data final já passou. */
export function nextOccurrence(s: Schedule, after: ISODate): ISODate | null {
  if (!validSchedule(s) || !validDate(after)) return null
  for (let k = firstIndex(s, after), n = 0; n < 1000; k++, n++) {
    const d = nth(s, k)
    if (s.endDate !== null && d > s.endDate) return null
    if (d > after && d >= s.startDate) return d
  }
  return null
}

/** O passo mais recente com fromDate <= date (a lista pode vir fora de ordem; em empate de data vale o último da lista; antes do primeiro, vale o primeiro). */
export function amountOn(amounts: AmountStep[], date: ISODate): number {
  let best: AmountStep | null = null
  let first: AmountStep | null = null
  for (const a of amounts) {
    if (first === null || a.fromDate <= first.fromDate) first = a
    if (a.fromDate <= date && (best === null || a.fromDate >= best.fromDate)) best = a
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
  if (cursor !== null && !validDate(cursor)) return { create: [], through: today }
  if (cursor !== null && today < cursor) return { create: [], through: cursor }
  if (r.paused || r.blocked) return { create: [], through: today }
  const from = cursor === null ? r.schedule.startDate : addDays(cursor, 1)
  return { create: occurrences(r.schedule, from, today), through: today }
}

/** Soma das ocorrências do mês, para as recorrências ativas dadas. */
export function monthlyTotal(items: { schedule: Schedule; amounts: AmountStep[]; active: boolean }[], month: MonthKey): number {
  if (!/^\d{4}-\d{2}$/.test(month) || !isISODate(`${month}-01`)) return 0
  const from = `${month}-01`
  const to = addDays(addMonths(from, 1), -1)
  let total = 0
  for (const it of items) {
    if (!it.active) continue
    for (const d of occurrences(it.schedule, from, to)) total += amountOn(it.amounts, d)
  }
  return total
}
