import { addDays, type ISODate } from '@shared/dates'
import type { Recurrence } from '@shared/types'
import { chargesThrough, firstChargeOn } from './recurrenceText'

type Schedule = Pick<Recurrence, 'unit' | 'every' | 'startDate' | 'endDate' | 'generatedThrough'>

/** Hoje é dia de cobrança e a de hoje já entrou (a geração passou por hoje). */
export function chargedToday(r: Schedule, today: ISODate): boolean {
  return (
    r.generatedThrough !== null && r.generatedThrough >= today && r.startDate <= today && chargesThrough(r, today, today).length > 0
  )
}

/**
 * "Mudar o dia ou onde cobra": a antiga para de cobrar em `lastDate` (ontem; hoje, se a de hoje já entrou, e
 * ela fica) e a nova começa a partir de `floor`. Sem nenhuma cobrança feita ainda, a mesma conta fixa só muda
 * (sem encerrar): `charged` é falso.
 */
export function movePlan(r: Schedule, today: ISODate) {
  const charged = r.generatedThrough !== null && r.generatedThrough >= r.startDate
  const todayIn = charged && chargedToday(r, today)
  const lastDate = todayIn ? today : addDays(today, -1)
  const floor = charged ? addDays(lastDate, 1) : today
  return { charged, chargedToday: todayIn, lastDate, floor }
}

const monthOf = (d: ISODate) => d.slice(0, 7)
const hasDay = (month: string, day: number) => day <= new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate()

/**
 * A primeira cobrança da nova, todo mês no dia `day`: no mês da próxima cobrança da antiga (o mês que ainda
 * não foi cobrado), sem nunca cobrar um mês duas vezes. Se esse dia já passou (dia 25 → dia 5, no dia 12),
 * `earlier` é a data daquele mês (que entraria agora, com data passada) e `start` é o mês seguinte: a tela
 * pergunta, nunca pula um mês calada.
 */
export function moveStart(
  r: Pick<Recurrence, 'startDate'> & { nextDate: ISODate | null }, day: number, floor: ISODate
): { start: ISODate; earlier: ISODate | null } {
  const month = monthOf(r.nextDate && r.nextDate >= floor ? r.nextDate : floor)
  if (hasDay(month, day)) {
    const candidate = `${month}-${String(day).padStart(2, '0')}`
    if (candidate >= floor) return { start: candidate, earlier: null }
    // Antes de agora, mas no mês que a antiga ainda ia cobrar: dá para cobrá-lo agora, com a data dele.
    if (candidate > r.startDate) return { start: firstChargeOn(day, floor), earlier: candidate }
  }
  return { start: firstChargeOn(day, `${month}-01` > floor ? `${month}-01` : floor), earlier: null }
}
