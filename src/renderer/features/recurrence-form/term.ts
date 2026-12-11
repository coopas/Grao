import { addDays, isISODate, TX_DATE_MAX, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { AmountStep, Recurrence, RecurrenceView } from '@shared/types'
import { amountOn, nextOccurrence, occurrences } from '@core/recurrence'
import { dateWords, datesSpan } from './recurrenceText'

// O prazo de uma conta fixa ("3 vezes"): quantas cobranças ela faz, qual é cada uma ("2 de 3") e quanto falta.
// Tudo sai da agenda (`occurrences`/`nextOccurrence`), nunca de contas de data à parte.

type Schedule = Pick<Recurrence, 'unit' | 'every' | 'startDate' | 'endDate'> & { businessDay?: number | null }

/** Quantas vezes, no máximo, o campo "Número de vezes" aceita (30 anos de uma conta mensal). */
export const TERM_TIMES_MAX = 360

/** A posição de uma cobrança no prazo: a `index`-ésima de `total`. */
export interface TermInfo {
  index: number
  total: number
}

/**
 * Uma conta com prazo: a data final é uma das cobranças dela (o que "Número de vezes" grava, ou "Até uma data" num
 * dia de cobrança). Um fim que não cai num dia de cobrança (o "Encerrar" de uma data qualquer, ou "Até uma data"
 * fora do dia) é um limite de data, não um número de vezes: sem "2 de 3". Olha só a data final, sem listar o prazo.
 */
export function isTerm(bill: Schedule): boolean {
  return bill.endDate !== null && occurrences(bill, bill.endDate, bill.endDate).length === 1
}

/** Todas as datas de cobrança de uma conta com prazo, do início ao fim; `null` se ela não tem prazo (`isTerm`). */
export function termDates(bill: Schedule): ISODate[] | null {
  if (bill.endDate === null || !isTerm(bill)) return null
  return occurrences(bill, bill.startDate, bill.endDate)
}

/** Qual cobrança é a de `date` ("2 de 3"); `null` sem prazo ou se `date` não é uma cobrança dela. */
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
 * Onde a geração parou, como a api conta a próxima cobrança (`nextDate`): o cursor (sem ele, a véspera do
 * início); parada (pausada ou bloqueada), nunca antes de ontem, porque o período parado não é cobrado.
 */
export function generatedUntil(bill: Pick<RecurrenceView, 'generatedThrough' | 'startDate' | 'state'>, today: ISODate): ISODate {
  const yesterday = addDays(today, -1)
  const after = bill.generatedThrough ?? addDays(bill.startDate, -1)
  return !isISODate(after) || (bill.state === 'pausada' && after < yesterday) ? yesterday : after
}

/**
 * As cobranças que ainda vão entrar: depois de onde a geração parou (`generatedUntil`) e sem lançamento ainda
 * (`taken`: as ocorrências que já têm linha, como as pagas antes do dia, quantas e em que ordem forem). Uma paga
 * antes do dia e depois apagada volta a contar: sem linha, a geração a cobra. `null` sem prazo.
 */
export function termLeft(
  bill: Schedule & Pick<RecurrenceView, 'generatedThrough' | 'state'>, taken: ReadonlySet<ISODate>, today: ISODate
): ISODate[] | null {
  const dates = termDates(bill)
  if (!dates) return null
  const after = generatedUntil(bill, today)
  return dates.filter((d) => d > after && !taken.has(d))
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
 * no total." (`totalCents`: a soma das cobranças; sem valor preenchido, `null` e a frase fica sem o total;
 * `totalNote`: o que segue o valor, "no total (desde a 1ª)" na edição). Só as datas que a frase mostra são
 * escritas por extenso (um prazo diário pode ter milhares).
 */
export function termPreview(dates: ISODate[], totalCents: number | null, today: ISODate, totalNote = 'no total'): string {
  if (dates.length === 0) return ''
  if (dates.length === 1) return `Uma cobrança só, em ${dateWords(dates[0], today)}.`
  const last = dates[dates.length - 1]
  const list =
    dates.length <= LISTED_MAX
      ? `${dates.length} cobranças: ${dates.slice(0, -1).map((d) => dateWords(d, today)).join(', ')} e ${dateWords(last, today)}`
      : `${dates.length} cobranças, ${datesSpan([dates[0], dates[1], last], today)}`
  const total = totalCents !== null && totalCents > 0 ? ` ${formatBRL(totalCents)} ${totalNote}.` : ''
  return `${list}.${total}`
}

/**
 * A linha do prazo no detalhe: "Faltam 2 de 3 · R$ 1.000,00 até 10 de março" · "Falta a última (3 de 3) ·
 * R$ 500,00 em 10 de março" · "3 cobranças · R$ 1.500,00 até 10 de março" (nenhuma feita ainda). `null` sem prazo
 * ou sem nada pela frente.
 */
export function termLeftText(
  bill: Schedule & Pick<RecurrenceView, 'generatedThrough' | 'amounts' | 'state'>, taken: ReadonlySet<ISODate>, today: ISODate
): string | null {
  const all = termDates(bill)
  const left = termLeft(bill, taken, today)
  if (!all || !left || left.length === 0) return null
  const money = formatBRL(termTotal(bill.amounts, left))
  const last = dateWords(left[left.length - 1], today)
  if (left.length === all.length) return `${all.length === 1 ? '1 cobrança' : `${all.length} cobranças`} · ${money} ${all.length === 1 ? 'em' : 'até'} ${last}`
  if (left.length === 1) return `Falta a última (${termWords({ index: all.indexOf(left[0]) + 1, total: all.length })}) · ${money} em ${last}`
  return `Faltam ${left.length} de ${all.length} · ${money} até ${last}`
}

/**
 * Como terminou uma conta com prazo que já não cobra: "Terminou em 10 de março (3 de 3)"; "A de hoje foi a última
 * (3 de 3)". `null` sem prazo ou com o fim ainda por vir sem cobrança hoje (encerrada para hoje: a tela diz "Nada
 * mais é cobrado depois de hoje").
 */
export function termEndedText(bill: Schedule, today: ISODate): string | null {
  const dates = termDates(bill)
  if (!dates || dates.length === 0 || bill.endDate === null) return null
  const last = dates[dates.length - 1]
  const count = `(${dates.length} de ${dates.length})`
  if (last === today) return `A de hoje foi a última ${count}`
  return bill.endDate >= today ? null : `Terminou em ${dateWords(last, today)} ${count}`
}

/** "Qual cobrança é esta?" por conta fixa e data: `null` quando a conta não tem prazo (ou não é dela a data). */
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
