import { addDays, addMonths, type ISODate } from '@shared/dates'

// Dias úteis bancários: segunda a sexta, menos os feriados bancários nacionais (1/1, Carnaval — segunda e terça —,
// Sexta-feira Santa, 21/4, 1/5, Corpus Christi, 7/9, 12/10, 2/11, 15/11, 20/11 a partir de 2024, 25/12 e 31/12, sem
// expediente bancário ao público). O par em Rust é `core::business_days`, com os mesmos vetores de teste.

/** O "último dia útil do mês" na regra da conta fixa. */
export const LAST_BUSINESS_DAY = -1
/** O maior N-ésimo dia útil aceito (acima do que o mês tem, vale o último). */
export const BUSINESS_DAY_MAX = 20

/** A regra é aceita: o último (-1) ou o N-ésimo de 1 a 20. */
export const validRule = (n: number): boolean => n === LAST_BUSINESS_DAY || (Number.isInteger(n) && n >= 1 && n <= BUSINESS_DAY_MAX)

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/** O domingo de Páscoa (gregoriano), pelo algoritmo de Meeus/Butcher. */
export function easter(year: number): ISODate {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`
}

/** Os feriados bancários nacionais do ano, em ordem de data. */
export function bankHolidays(year: number): ISODate[] {
  const e = easter(year)
  const out = ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '12-25', '12-31'].map((md) => `${pad(year, 4)}-${md}`)
  if (year >= 2024) out.push(`${pad(year, 4)}-11-20`)
  for (const offset of [-48, -47, -2, 60]) out.push(addDays(e, offset))
  return out.sort()
}

/** 0 = domingo. */
const weekday = (d: ISODate): number => new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10))).getUTCDay()

/** Segunda a sexta e não é feriado bancário. */
export function isBusinessDay(d: ISODate): boolean {
  const w = weekday(d)
  return w !== 0 && w !== 6 && !bankHolidays(+d.slice(0, 4)).includes(d)
}

/** O N-ésimo dia útil do mês `AAAA-MM` (acima do que o mês tem, o último) ou o último (-1). */
export function businessDayOf(month: string, n: number): ISODate {
  const year = +month.slice(0, 4)
  const last = new Date(Date.UTC(year, +month.slice(5, 7), 0)).getUTCDate()
  const holidays = bankHolidays(year)
  const days: ISODate[] = []
  for (let d = 1; d <= last; d++) {
    const date = `${month}-${pad(d)}`
    const w = weekday(date)
    if (w !== 0 && w !== 6 && !holidays.includes(date)) days.push(date)
  }
  const lastDay = days[days.length - 1] ?? `${month}-01`
  if (n === LAST_BUSINESS_DAY) return lastDay
  return days[n - 1] ?? lastDay
}

/**
 * A primeira cobrança pela regra de `from` em diante: a do mês de `from`, ou a do mês seguinte da agenda (`every`
 * meses depois) se a do mês já passou. A mesma conta do Rust (`first_on_rule`, ao criar a conta fixa).
 */
export function firstOnRule(from: ISODate, every: number, rule: number): ISODate {
  const here = businessDayOf(from.slice(0, 7), rule)
  if (here >= from) return here
  return businessDayOf(addMonths(`${from.slice(0, 7)}-01`, Math.max(1, every)).slice(0, 7), rule)
}

/** "5º dia útil" · "último dia útil". */
export const ruleWords = (n: number): string => (n === LAST_BUSINESS_DAY ? 'último dia útil' : `${n}º dia útil`)
