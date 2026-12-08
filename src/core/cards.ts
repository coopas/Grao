import type { ISODate } from '@shared/dates'
import type { Card, CardFlow, CardPosition, Invoice, InvoiceSums, InvoiceState, InvoiceView } from '@shared/types'
import { invoiceMonthFor } from './cycle'

/** A fatura que pede pagamento agora: fechada ou vencida, com saldo e sem ter passado o resto adiante. */
export function isDue(v: InvoiceView): boolean {
  return (v.state === 'fechada' || v.state === 'vencida') && v.remainingCents > 0 && !v.rolledOver
}

export function invoiceState(inv: Invoice, remainingCents: number, today: ISODate): InvoiceState {
  if (today < inv.closingDate) return 'aberta'
  if (remainingCents <= 0) return 'paga'
  return today <= inv.dueDate ? 'fechada' : 'vencida'
}

/**
 * Faturas de um cartão em ordem de fechamento; o que sobra (ou o crédito) de uma passa para a seguinte.
 * Uma fechada sem pagar tudo cuja seguinte já fechou fica `rolledOver` (o resto está no saldo anterior da
 * seguinte): continua `fechada`, nunca `vencida`. Só a fechada mais recente de cada cartão pode vencer.
 */
export function invoiceViews(invoices: Invoice[], sums: InvoiceSums[], today: ISODate): InvoiceView[] {
  const byId = new Map(sums.map((s) => [s.invoiceId, s]))
  const ordered = [...invoices].sort((a, b) => (a.closeMonth < b.closeMonth ? -1 : a.closeMonth > b.closeMonth ? 1 : 0))
  let previousCents = 0
  return ordered.map((inv, k) => {
    const s = byId.get(inv.id)
    const purchasesCents = s?.purchasesCents ?? 0
    const creditsCents = s?.creditsCents ?? 0
    const paymentsCents = s?.paymentsCents ?? 0
    const totalCents = previousCents + purchasesCents - creditsCents
    const remainingCents = totalCents - paymentsCents
    const next = ordered[k + 1]
    const rolledOver = remainingCents > 0 && today >= inv.closingDate && next !== undefined && today >= next.closingDate
    const state = invoiceState(inv, remainingCents, today)
    const view: InvoiceView = {
      ...inv, purchasesCents, creditsCents, paymentsCents, previousCents, totalCents, remainingCents,
      rolledOver, rolledToMonth: rolledOver ? next.closeMonth : null,
      state: rolledOver && state === 'vencida' ? 'fechada' : state
    }
    previousCents = remainingCents
    return view
  })
}

/**
 * Devido = faturas até a aberta atual (fluxos até `asOf`); comprometido = o resto (parcelas futuras).
 * Abatimento (pagamento ou estorno, fluxo negativo) já feito reduz sempre o devido, qualquer que seja a
 * fatura: pagar o cartão, mesmo adiantado para uma fatura futura, não muda o patrimônio. Por isso os
 * fluxos chegam com compras e abatimentos separados (`cardFlows`).
 */
export function cardPosition(card: Card, invoices: Invoice[], flows: CardFlow[], asOf: ISODate): CardPosition {
  const openMonth = invoiceMonthFor(asOf, card.closingDay, invoices.filter((i) => i.cardId === card.id))
  let owedCents = 0
  let committedCents = 0
  for (const f of flows) {
    if (f.cardId !== card.id) continue
    if (f.upToAsOf && (f.cents < 0 || f.closeMonth <= openMonth)) owedCents += f.cents
    // Estorno com data futura cai aqui e reduz o comprometido (pode deixá-lo ≤ 0: a tela mostra zero).
    else committedCents += f.cents
  }
  return {
    owedCents, committedCents, openMonth,
    availableCents: card.limitCents === 0 ? null : card.limitCents - owedCents - committedCents
  }
}

/** Soma dos cartões não arquivados. */
export function cardsOwed(cards: Card[], invoices: Invoice[], flows: CardFlow[], asOf: ISODate): { owedCents: number; committedCents: number } {
  let owedCents = 0
  let committedCents = 0
  for (const c of cards) {
    if (c.archived) continue
    const p = cardPosition(c, invoices, flows, asOf)
    owedCents += p.owedCents
    committedCents += p.committedCents
  }
  return { owedCents, committedCents }
}
