import { localDate, type ISODate } from '@shared/dates'
import type { MonthKey } from '@shared/types'

const MONTH_LONG = new Intl.DateTimeFormat('pt-BR', { month: 'long' })

/** "dezembro", ou "janeiro de 2027" fora do ano de hoje (o Calendário e o Início). */
export function monthWords(month: MonthKey, today: ISODate): string {
  const name = MONTH_LONG.format(localDate(`${month}-01`))
  return month.slice(0, 4) === today.slice(0, 4) ? name : `${name} de ${month.slice(0, 4)}`
}
