import { addMonths, type ISODate } from '@shared/dates'
import type { MonthSummary, Position } from '@shared/invest'
import type { MonthKey } from '@shared/types'

// Contas pequenas das telas de caixinhas, em inteiros e sem DOM. As contas de rendimento, imposto e livre para gastar
// são do backend (`grao-data/src/invest`); aqui só se combina o que ele já entregou.

/** `part` de `whole` em centésimos de ponto percentual (1234 = 12,34%), para o mais perto; `null` sem base. */
export function shareBp(part: number, whole: number): number | null {
  if (!(whole > 0)) return null
  const n = Math.floor((Math.abs(part) * 20_000 + whole) / (2 * whole))
  return part < 0 ? -n : n
}

/** Quanto a posição rendeu sobre o que foi aplicado, em centésimos de ponto; `null` sem o principal. */
export function gainBp(p: Pick<Position, 'grossCents' | 'principalCents'>): number | null {
  return p.principalCents === null ? null : shareBp(p.grossCents - p.principalCents, p.principalCents)
}

/**
 * O livre para gastar depois de um aporte: o que estava planejado e ainda faltava já tinha sido descontado, então só
 * o que passa disso diminui o livre. Uma origem fora das contas do dia a dia não mexe no saldo delas.
 */
export function freeAfterContribution(month: MonthSummary, accountId: number, sourceId: number | null, amountCents: number): number {
  const remaining = month.contributions.filter((c) => c.accountId === accountId).reduce((n, c) => n + c.remainingCents, 0)
  const leaves = sourceId !== null && month.cash.some((c) => c.accountId === sourceId) ? amountCents : 0
  return month.freeTodayCents - leaves + Math.min(remaining, amountCents)
}

/** Os meses de `from` em diante, `count` ao todo. */
export function monthsFrom(from: MonthKey, count: number): MonthKey[] {
  return Array.from({ length: count }, (_, i) => addMonths(`${from}-01`, i).slice(0, 7))
}

/** "13,65" ou "13.65%" → "13.65" (o formato do backend); ilegível: `null`. */
export function parseAnnual(text: string): string | null {
  const m = /^(\d{1,3})(?:[.,](\d{1,4}))?$/.exec(text.trim().replace(/%$/, '').trim())
  return m ? (m[2] ? `${m[1]}.${m[2]}` : m[1]) : null
}

/** Um identificador para um pedido: repetir o mesmo envio não grava de novo. Sem `crypto.randomUUID` no celular (HTTP). */
export function requestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** "2027-05-09" → "09/05" (com o ano quando não é o de `today`). */
export function shortDate(date: ISODate, today: ISODate): string {
  const dm = `${date.slice(8, 10)}/${date.slice(5, 7)}`
  return date.slice(0, 4) === today.slice(0, 4) ? dm : `${dm}/${date.slice(0, 4)}`
}
