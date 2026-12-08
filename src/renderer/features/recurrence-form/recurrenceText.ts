import { addDays, localDate, type ISODate } from '@shared/dates'
import type { Recurrence, RecurrenceState } from '@shared/types'
import { occurrences } from '@core/recurrence'
import { relativeDay } from '../../dueText'

// Textos e contas de data das contas fixas, para a tela e o formulário (sem nada da api).

const WEEKDAY = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' })
const DAY_MONTH = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long' })

const dayOfMonth = (d: ISODate): number => Number(d.slice(8, 10))

/** "Todo mês, dia 10" · "Toda semana, terça" · "A cada 2 semanas" · "A cada 10 dias" · "Todo ano, 29/02" */
export function frequencyText(r: Pick<Recurrence, 'unit' | 'every' | 'startDate'>): string {
  const day = dayOfMonth(r.startDate)
  if (r.unit === 'mes') return r.every === 1 ? `Todo mês, dia ${day}` : `A cada ${r.every} meses, dia ${day}`
  if (r.unit === 'semana') {
    if (r.every !== 1) return `A cada ${r.every} semanas`
    return `Toda semana, ${WEEKDAY.format(localDate(r.startDate)).replace(/-feira$/, '')}`
  }
  if (r.unit === 'ano') {
    return r.every === 1 ? `Todo ano, ${r.startDate.slice(8, 10)}/${r.startDate.slice(5, 7)}` : `A cada ${r.every} anos`
  }
  return r.every === 1 ? 'Todo dia' : `A cada ${r.every} dias`
}

export const STATE_LABEL: Record<RecurrenceState, string> = { ativa: 'Ativa', pausada: 'Pausada', encerrada: 'Encerrada' }

/** "13 de dezembro"; com o ano quando não é o ano de hoje ("1 de março de 2027"). */
export function dateWords(d: ISODate, today: ISODate): string {
  const text = DAY_MONTH.format(localDate(d))
  return d.slice(0, 4) === today.slice(0, 4) ? text : `${text} de ${d.slice(0, 4)}`
}

/** "próxima em 5 dias · 13 de dezembro" (a mesma forma de dizer os dias que os vencimentos). */
export function nextChargeText(date: ISODate, today: ISODate): string {
  return `próxima ${relativeDay(date, today)} · ${dateWords(date, today)}`
}

/** Texto do campo de dia → número; o que não for 1 a 31 vira NaN. */
export function parseDay(text: string): number {
  const n = /^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN
  return n >= 1 && n <= 31 ? n : Number.NaN
}

/**
 * A primeira data a partir de `from` (inclusive) no dia `day` de um mês que tem esse dia. A conta fixa
 * guarda o dia pela data de início: começar num 30 de novembro faria dela uma conta do dia 30 para sempre,
 * então o dia 31 começa no primeiro mês que tem 31 (e depois cobra no último dia dos meses mais curtos).
 */
export function firstChargeOn(day: number, from: ISODate): ISODate {
  let y = Number(from.slice(0, 4))
  let m = Number(from.slice(5, 7))
  for (let n = 0; n < 24; n++) {
    const last = new Date(y, m, 0).getDate()
    const d = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    if (day <= last && d >= from) return d
    m += 1
    if (m > 12) (m = 1), (y += 1)
  }
  return from
}

/** Primeira data em que um valor novo pode valer: depois da última cobrança feita, e não antes do início. */
export function amountFloor(r: Pick<Recurrence, 'startDate' | 'generatedThrough'>): ISODate {
  const after = r.generatedThrough === null ? r.startDate : addDays(r.generatedThrough, 1)
  return after > r.startDate ? after : r.startDate
}

/** As datas de cobrança até `to` (inclusive), a partir do início. */
export function chargesThrough(r: Pick<Recurrence, 'unit' | 'every' | 'startDate' | 'endDate'>, from: ISODate, to: ISODate): ISODate[] {
  if (to < from) return []
  return occurrences({ unit: r.unit, every: r.every, startDate: r.startDate, endDate: r.endDate }, from, to)
}

/** "10 de outubro e 10 de novembro" · "de 10 de outubro a 10 de dezembro" · "10 de outubro". */
export function datesSpan(dates: ISODate[], today: ISODate): string {
  const first = dateWords(dates[0], today)
  if (dates.length === 1) return first
  const last = dateWords(dates[dates.length - 1], today)
  return dates.length === 2 ? `${first} e ${last}` : `de ${first} a ${last}`
}

/**
 * Quando cobra, para a frase de `repeatText`: nada no "todo mês" (a frase já diz o dia); nas outras
 * frequências, "toda semana, terça", "a cada 2 semanas", "todo ano, 29/02".
 */
export function whenWords(r: Pick<Recurrence, 'unit' | 'every' | 'startDate'>): string | undefined {
  if (r.unit === 'mes' && r.every === 1) return undefined
  const text = frequencyText(r)
  return text.charAt(0).toLowerCase() + text.slice(1)
}
