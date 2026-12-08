export type ISODate = string // 'YYYY-MM-DD', sempre na data local
export type PeriodKind = 'dia' | 'semana' | 'mes'

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

function fmt(y: number, m: number, d: number): ISODate {
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`
}

function parts(d: ISODate): [number, number, number] {
  return [Number(d.slice(0, 4)), Number(d.slice(5, 7)), Number(d.slice(8, 10))]
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/** Data local de `now` (nunca UTC). */
export function todayLocal(now: Date = new Date()): ISODate {
  return fmt(now.getFullYear(), now.getMonth() + 1, now.getDate())
}

/** Data local da véspera de `now`. */
export function yesterdayLocal(now: Date = new Date()): ISODate {
  return todayLocal(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
}

/** Meia-noite local do dia `d` (para formatar com Intl ou comparar com `Date`). */
export function localDate(d: ISODate): Date {
  const [y, m, day] = parts(d)
  return new Date(y, m - 1, day)
}

/** Aceita só datas reais no formato YYYY-MM-DD. */
export function isISODate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = parts(s)
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m)
}

/** Faixa aceita para a data de um lançamento (o campo de data e a validação usam a mesma). */
export const TX_DATE_MIN: ISODate = '1900-01-01'
export const TX_DATE_MAX: ISODate = '2999-12-31'

/** Data real dentro da faixa de lançamentos. */
export function isTxDate(s: string): boolean {
  return isISODate(s) && s >= TX_DATE_MIN && s <= TX_DATE_MAX
}

/** Soma meses preservando o dia, preso ao último dia do mês de destino. */
export function addMonths(d: ISODate, n: number): ISODate {
  const [y, m, day] = parts(d)
  const idx = y * 12 + (m - 1) + n
  const ny = Math.floor(idx / 12)
  const nm = (idx % 12 + 12) % 12 + 1
  return fmt(ny, nm, Math.min(day, daysInMonth(ny, nm)))
}

/** Soma dias a uma data de calendário (texto, sem fuso). */
export function addDays(d: ISODate, n: number): ISODate {
  const [y, m, day] = parts(d)
  const t = new Date(Date.UTC(y, m - 1, day + n))
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate())
}

/** Intervalo do dia, da semana (domingo a sábado) ou do mês que contém `ref`. */
export function periodRange(kind: PeriodKind, ref: ISODate): { from: ISODate; to: ISODate } {
  if (kind === 'dia') return { from: ref, to: ref }
  const [y, m, day] = parts(ref)
  if (kind === 'mes') return { from: fmt(y, m, 1), to: fmt(y, m, daysInMonth(y, m)) }
  const dow = new Date(Date.UTC(y, m - 1, day)).getUTCDay()
  const from = addDays(ref, -dow)
  return { from, to: addDays(from, 6) }
}

export function monthKey(d: ISODate): string {
  return d.slice(0, 7)
}
