import { addDays, type ISODate } from '@shared/dates'
import type { Recurrence, RecurrenceState } from '@shared/types'
import { addMonthsToKey, dayInMonth } from '@core/cycle'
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
 *
 * Só a antiga mensal (todo mês) tem "o mês que ainda ia cobrar" (`monthly`; ver `moveStart`). Nas outras
 * frequências a mudança é simples: a antiga faz o que cobra até hoje e para (`lastDate` = hoje), e a nova
 * começa na primeira cobrança depois de hoje (`floor` = amanhã) — nunca uma cobrança atrasada num mês que a
 * antiga já cobriu do jeito dela.
 */
export function movePlan(r: Schedule, today: ISODate) {
  const charged = r.generatedThrough !== null && r.generatedThrough >= r.startDate
  const todayIn = charged && chargedToday(r, today)
  const monthly = r.unit === 'mes' && r.every === 1
  if (charged && !monthly) return { charged, chargedToday: todayIn, monthly, lastDate: today, floor: addDays(today, 1) }
  const lastDate = todayIn ? today : addDays(today, -1)
  const floor = charged ? addDays(lastDate, 1) : today
  return { charged, chargedToday: todayIn, monthly, lastDate, floor }
}

const monthOf = (d: ISODate) => d.slice(0, 7)
const nextMonthStart = (month: string) => `${addMonthsToKey(month, 1)}-01`

/**
 * A primeira cobrança da nova, todo mês no dia `day`, sem nunca cobrar um mês duas vezes nem pular um mês calado.
 * O mês é o da próxima cobrança da antiga (o que ainda não foi cobrado). No dia do mês (preso ao último dia,
 * como a agenda faz: `dayInMonth`):
 * - o dia existe e ainda não passou: a nova começa nele;
 * - o dia existe e já passou (dia 25 → dia 5, no dia 12): `earlier` é a data daquele mês, que entraria agora com
 *   data passada, e `start` é o mês seguinte; a tela pergunta;
 * - o mês não tem o dia (`shortMonth`) (dia 20 → 31 em novembro): a nova não pode começar nele, porque a agenda tira o dia da
 *   data de início (começar em 30/11 a faria cobrar no dia 30 para sempre). Então a antiga ainda faz a cobrança
 *   desse mês (`keepUntil`, a data dela) e a nova começa no mês seguinte, no dia certo. Só para a antiga ativa;
 *   pausada, ela não cobraria esse mês e a nova começa no seguinte.
 */
export function moveStart(
  r: Pick<Recurrence, 'startDate'> & { nextDate: ISODate | null; state?: RecurrenceState; attention?: boolean },
  day: number,
  floor: ISODate
): { start: ISODate; earlier: ISODate | null; keepUntil: ISODate | null; shortMonth: string | null } {
  const month = monthOf(r.nextDate && r.nextDate >= floor ? r.nextDate : floor)
  const candidate = dayInMonth(month, day)
  if (Number(candidate.slice(8, 10)) !== day) {
    const active = (r.state ?? 'ativa') === 'ativa' && !r.attention
    const keepUntil = active && r.nextDate && monthOf(r.nextDate) === month && r.nextDate >= floor ? r.nextDate : null
    return { start: firstChargeOn(day, nextMonthStart(month)), earlier: null, keepUntil, shortMonth: month }
  }
  if (candidate >= floor) return { start: candidate, earlier: null, keepUntil: null, shortMonth: null }
  // Antes de agora, mas no mês que a antiga ainda ia cobrar: dá para cobrá-lo agora, com a data dele.
  if (candidate > r.startDate) {
    const later = firstChargeOn(day, floor)
    // Começar no mês seguinte só é escolha se esse mês tem o dia (31/01 → dia 29: fevereiro não tem, e "depois"
    // pularia dois meses). Sem ele, a nova começa na data atrasada, que entra agora: nenhum mês fica sem cobrança.
    if (monthOf(later) !== addMonthsToKey(month, 1)) return { start: candidate, earlier: null, keepUntil: null, shortMonth: null }
    return { start: later, earlier: candidate, keepUntil: null, shortMonth: null }
  }
  return { start: firstChargeOn(day, `${month}-01` > floor ? `${month}-01` : floor), earlier: null, keepUntil: null, shortMonth: null }
}
