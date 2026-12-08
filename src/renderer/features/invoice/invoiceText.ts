import { localDate, type ISODate } from '@shared/dates'
import type { Invoice, InvoiceState, InvoiceView, MonthKey } from '@shared/types'
import { dueText } from '../../dueText'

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

/** "vence hoje", "vence em 3 dias", "venceu há 3 dias"… (a mesma forma do Início, de `dueText`). */
export function dueWords(dueDate: ISODate, today: ISODate): string {
  return dueText(dueDate, today).text
}

/** Dia do mês de uma data, sem zero à esquerda. */
export const dayOf = (d: ISODate): number => Number(d.slice(8, 10))

const DAY_MONTH = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long' })

/** "3 de dezembro" */
export const dayMonth = (d: ISODate): string => DAY_MONTH.format(localDate(d))

/** "fechou em 3 de dezembro · vence em 15 de dezembro" (no passado quando a data já chegou). */
export function invoiceDates(inv: Pick<Invoice, 'closingDate' | 'dueDate'>, today: ISODate): string {
  const closing = `${today >= inv.closingDate ? 'fechou' : 'fecha'} em ${dayMonth(inv.closingDate)}`
  const due =
    inv.dueDate === today ? 'vence hoje' : `${today > inv.dueDate ? 'venceu' : 'vence'} em ${dayMonth(inv.dueDate)}`
  return `${closing} · ${due}`
}

const MONTH_ABBR = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

/** Mês do vencimento abreviado ("jan"), para a faixa de faturas. */
export const dueMonthAbbr = (inv: Pick<Invoice, 'dueDate'>): string => MONTH_ABBR[Number(inv.dueDate.slice(5, 7)) - 1]

/** "fatura de janeiro" (o título em minúscula, para o meio de uma frase). */
export const invoiceName = (inv: Pick<Invoice, 'dueDate'>, today: ISODate): string =>
  invoiceTitle(inv, today).replace(/^Fatura/, 'fatura')

/**
 * Papel de cada fatura na tela: a aberta de hoje, a fechada mais recente (a única que pode estar a pagar),
 * as fechadas mais antigas e as futuras ("previstas", com parcelas).
 */
export type InvoiceRole = 'antiga' | 'fechada' | 'aberta' | 'prevista'

export function invoiceRole(inv: InvoiceView, all: InvoiceView[], openMonth: MonthKey): InvoiceRole {
  if (inv.closeMonth > openMonth) return 'prevista'
  if (inv.closeMonth === openMonth) return 'aberta'
  const latestClosed = all.filter((v) => v.closeMonth < openMonth).reduce<InvoiceView | null>(
    (best, v) => (!best || v.closeMonth > best.closeMonth ? v : best),
    null
  )
  return latestClosed?.id === inv.id ? 'fechada' : 'antiga'
}

/** Faturas que se pagam desta tela: a fechada mais recente enquanto deve e a aberta. */
export function payableInvoices(all: InvoiceView[], openMonth: MonthKey): InvoiceView[] {
  return all.filter((v) => {
    const role = invoiceRole(v, all, openMonth)
    return role === 'aberta' || (role === 'fechada' && v.dueCents > 0)
  })
}
