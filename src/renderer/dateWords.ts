import { localDate, type ISODate } from '@shared/dates'

// Datas por extenso, iguais no app inteiro. O primeiro dia do mês vai como ordinal: "1º de março".

const MONTH_LONG = new Intl.DateTimeFormat('pt-BR', { month: 'long' })
const WEEKDAY_LONG = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' })
const WEEKDAY_SHORT = new Intl.DateTimeFormat('pt-BR', { weekday: 'short' })

/** Dia do mês por extenso: "1º", "2"… "31". */
export const dayNumber = (day: number): string => (day === 1 ? '1º' : String(day))

/** "3 de dezembro" · "1º de março". */
export function dayMonth(d: ISODate): string {
  return `${dayNumber(Number(d.slice(8, 10)))} de ${MONTH_LONG.format(localDate(d))}`
}

/** "3 de dezembro de 2026" · "1º de março de 2027". */
export const dayMonthYear = (d: ISODate): string => `${dayMonth(d)} de ${d.slice(0, 4)}`

/** "1º de março", com o ano quando não é o ano de `today` ("1º de março de 2027"). */
export const dayMonthNear = (d: ISODate, today: ISODate): string => (d.slice(0, 4) === today.slice(0, 4) ? dayMonth(d) : dayMonthYear(d))

/** "terça-feira" (ou "ter." com `short`). */
export const weekdayName = (d: ISODate, short = false): string => (short ? WEEKDAY_SHORT : WEEKDAY_LONG).format(localDate(d))
