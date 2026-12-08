import { localDate, type ISODate } from '@shared/dates'
import type { Invoice, InvoiceState } from '@shared/types'

const MONTH_LONG = new Intl.DateTimeFormat('pt-BR', { month: 'long' })

/** Nome da fatura pelo mês do vencimento: "Fatura de janeiro" (com o ano se não for o ano de `today`). */
export function invoiceTitle(inv: Pick<Invoice, 'dueDate'>, today: ISODate): string {
  const month = MONTH_LONG.format(localDate(inv.dueDate))
  const year = inv.dueDate.slice(0, 4)
  return year === today.slice(0, 4) ? `Fatura de ${month}` : `Fatura de ${month} de ${year}`
}

export const STATE_TEXT: Record<InvoiceState, string> = {
  aberta: 'Aberta',
  fechada: 'Fechada',
  paga: 'Paga',
  vencida: 'Vencida'
}

/** Dias de `from` até `to` (negativo se `to` vem antes). */
export function daysBetween(from: ISODate, to: ISODate): number {
  const utc = (d: ISODate) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))
  return Math.round((utc(to) - utc(from)) / 86_400_000)
}

/** "vence hoje", "vence em 3 dias", "vencida há 3 dias"… */
export function dueWords(dueDate: ISODate, today: ISODate): string {
  const days = daysBetween(today, dueDate)
  if (days === 0) return 'vence hoje'
  if (days === 1) return 'vence amanhã'
  if (days > 1) return `vence em ${days} dias`
  if (days === -1) return 'vencida desde ontem'
  return `vencida há ${-days} dias`
}

/** Dia do mês de uma data, sem zero à esquerda. */
export const dayOf = (d: ISODate): number => Number(d.slice(8, 10))
