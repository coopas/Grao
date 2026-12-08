import { TX_DATE_MAX, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { AmountStep, Recurrence } from '@shared/types'
import { amountOn, nextOccurrence, occurrences } from '@core/recurrence'
import { dateWords, datesSpan } from './recurrenceText'

// O prazo de uma conta fixa com fim ("3 vezes", "até março"): quantas cobranças ela faz, qual é cada uma
// ("2 de 3") e quanto falta. Tudo sai da agenda (`occurrences`/`nextOccurrence`), nunca de contas de data à parte.

type Schedule = Pick<Recurrence, 'unit' | 'every' | 'startDate' | 'endDate'>

/** Quantas vezes, no máximo, o campo "Número de vezes" aceita (30 anos de uma conta mensal). */
export const TERM_TIMES_MAX = 360

/** A posição de uma cobrança no prazo: a `index`-ésima de `total`. */
export interface TermInfo {
  index: number
  total: number
}

/** Todas as datas de cobrança de uma conta com fim, do início ao fim; `null` sem data final. */
export function termDates(bill: Schedule): ISODate[] | null {
  if (bill.endDate === null) return null
  return occurrences(bill, bill.startDate, bill.endDate)
}

/** Qual cobrança é a de `date` ("2 de 3"); `null` sem data final ou se `date` não é uma cobrança dela. */
export function termInfo(bill: Schedule, date: ISODate): TermInfo | null {
  const dates = termDates(bill)
  if (!dates) return null
  const at = dates.indexOf(date)
  return at < 0 ? null : { index: at + 1, total: dates.length }
}

/** "2 de 3". */
export const termWords = (t: TermInfo): string => `${t.index} de ${t.total}`

/**
 * A data da `n`-ésima cobrança contando a partir de `startDate` (a primeira é a 1ª), na agenda sem fim;
 * `null` se `n` não é um inteiro de 1 a `TERM_TIMES_MAX`, a agenda é inválida ou a data passaria de 2999.
 */
export function nthCharge(s: Omit<Schedule, 'endDate'>, n: number): ISODate | null {
  if (!Number.isInteger(n) || n < 1 || n > TERM_TIMES_MAX) return null
  const open = { ...s, endDate: null }
  let date: ISODate | null = occurrences(open, s.startDate, s.startDate)[0] ?? null
  for (let k = 1; k < n && date !== null; k++) date = nextOccurrence(open, date)
  return date !== null && date <= TX_DATE_MAX ? date : null
}

/**
 * As cobranças que ainda faltam: as que a geração não fez (depois de `generatedThrough`; sem ele, todas).
 * `null` sem data final.
 */
export function termLeft(bill: Schedule & Pick<Recurrence, 'generatedThrough'>): ISODate[] | null {
  const dates = termDates(bill)
  if (!dates) return null
  const cursor = bill.generatedThrough
  return cursor === null ? dates : dates.filter((d) => d > cursor)
}

/** Quanto somam as cobranças `dates`, com o valor de cada data (as mudanças de valor marcadas valem). */
export function termTotal(amounts: AmountStep[], dates: ISODate[]): number {
  return dates.reduce((sum, d) => sum + amountOn(amounts, d), 0)
}

/** Até quantas datas a frase lista uma a uma; mais que isso, "de … a …". */
const LISTED_MAX = 4

/**
 * A prévia do prazo no formulário: "3 cobranças: 10 de janeiro, 10 de fevereiro e 10 de março. R$ 1.500,00 no
 * total." · "Uma cobrança só, em 10 de janeiro." · "12 cobranças, de 10 de janeiro a 10 de dezembro. R$ 6.000,00
 * no total." (`totalCents`: a soma das cobranças; sem valor preenchido, `null` e a frase fica sem o total).
 */
export function termPreview(dates: ISODate[], totalCents: number | null, today: ISODate): string {
  if (dates.length === 0) return ''
  if (dates.length === 1) return `Uma cobrança só, em ${dateWords(dates[0], today)}.`
  const words = dates.map((d) => dateWords(d, today))
  const list =
    dates.length <= LISTED_MAX
      ? `${dates.length} cobranças: ${words.slice(0, -1).join(', ')} e ${words[words.length - 1]}`
      : `${dates.length} cobranças, ${datesSpan(dates, today)}`
  const total = totalCents !== null && totalCents > 0 ? ` ${formatBRL(totalCents)} no total.` : ''
  return `${list}.${total}`
}

/**
 * A linha do prazo no detalhe: "Faltam 2 de 3 · R$ 1.000,00 até 10 de março" · "Falta a última (3 de 3) ·
 * R$ 500,00 em 10 de março" · "3 cobranças · R$ 1.500,00 até 10 de março" (nenhuma feita ainda). `null` sem data
 * final ou sem nada pela frente.
 */
export function termLeftText(
  bill: Schedule & Pick<Recurrence, 'generatedThrough' | 'amounts'>, today: ISODate
): string | null {
  const all = termDates(bill)
  const left = termLeft(bill)
  if (!all || !left || left.length === 0) return null
  const money = formatBRL(termTotal(bill.amounts, left))
  const last = dateWords(left[left.length - 1], today)
  if (left.length === all.length) return `${all.length === 1 ? '1 cobrança' : `${all.length} cobranças`} · ${money} ${all.length === 1 ? 'em' : 'até'} ${last}`
  if (left.length === 1) return `Falta a última (${all.length} de ${all.length}) · ${money} em ${last}`
  return `Faltam ${left.length} de ${all.length} · ${money} até ${last}`
}

/**
 * Como terminou uma conta com fim que já não cobra: "Terminou em 10 de março (3 de 3)"; "A de hoje foi a última
 * (3 de 3)". `null` sem data final, sem nenhuma cobrança no prazo ou com o fim ainda por vir sem cobrança hoje
 * (encerrada para hoje: a tela diz "Nada mais é cobrado depois de hoje").
 */
export function termEndedText(bill: Schedule, today: ISODate): string | null {
  const dates = termDates(bill)
  if (!dates || dates.length === 0 || bill.endDate === null) return null
  const last = dates[dates.length - 1]
  const count = `(${dates.length} de ${dates.length})`
  if (last === today) return `A de hoje foi a última ${count}`
  return bill.endDate >= today ? null : `Terminou em ${dateWords(last, today)} ${count}`
}

/** "Qual cobrança é esta?" por conta fixa e data: `null` quando a conta não tem fim (ou não é dela a data). */
export type TermLookup = (recurrenceId: number, date: ISODate) => TermInfo | null

/** A consulta de `termInfo` para uma lista de contas fixas, com as datas de cada uma contadas uma vez só. */
export function termLookup(bills: readonly (Schedule & Pick<Recurrence, 'id'>)[]): TermLookup {
  const byId = new Map<number, ISODate[]>()
  for (const b of bills) {
    const dates = termDates(b)
    if (dates) byId.set(b.id, dates)
  }
  return (id, date) => {
    const dates = byId.get(id)
    const at = dates ? dates.indexOf(date) : -1
    return dates && at >= 0 ? { index: at + 1, total: dates.length } : null
  }
}
