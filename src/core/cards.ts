import type { ISODate } from '@shared/dates'
import type { Card, CardFlow, CardPosition, Invoice, InvoiceSums, InvoiceState, InvoiceView } from '@shared/types'
import { invoiceMonthFor } from './cycle'

/** A fatura que pede pagamento agora: a fechada mais recente do cartão, com `dueCents` > 0. */
export function isDue(v: InvoiceView): boolean {
  return (v.state === 'fechada' || v.state === 'vencida') && v.dueCents > 0
}

export function invoiceState(inv: Invoice, remainingCents: number, today: ISODate): InvoiceState {
  if (today < inv.closingDate) return 'aberta'
  if (remainingCents <= 0) return 'paga'
  return today <= inv.dueDate ? 'fechada' : 'vencida'
}

/**
 * Faturas de um cartão em ordem de fechamento; o que sobra (ou o crédito) de uma passa para a seguinte
 * (`previousCents`, `totalCents`, `remainingCents`: o extrato de cada uma).
 *
 * O que pagar vem de outra conta, a mesma do devido (`cardPosition`): abatimentos (pagamentos e estornos
 * até hoje, em qualquer fatura) quitam primeiro a dívida mais antiga. Cada fatura tem as suas compras
 * (nas fechadas e na aberta, só as com data até hoje; nas futuras, todas), e `ownRemainingCents` é o que
 * delas ainda falta depois dos abatimentos aplicados da mais antiga para a mais nova. `dueCents`:
 * - fechada mais recente (L): o que falta de todas as fechadas (as anteriores já passaram o resto para ela);
 * - aberta (O): o que falta das compras dela;
 * - as outras: 0.
 * Assim `dueCents(L) + dueCents(O)` é o devido do cartão (quando ele é positivo), sem contar nada duas vezes.
 * L com `dueCents` 0 lê `paga` (um pagamento feito na aberta quita primeiro o saldo da fechada).
 *
 * Uma fechada que não é a mais recente e cuja seguinte (guardada) já fechou, com saldo no extrato, fica
 * `rolledOver`: o resto está no saldo anterior da seguinte; nunca `vencida`. Sem a seguinte guardada, não
 * é `rolledOver` (e ainda assim não é a pagar: `dueCents` 0 se não for a mais recente).
 */
export function invoiceViews(invoices: Invoice[], sums: InvoiceSums[], today: ISODate): InvoiceView[] {
  const byId = new Map(sums.map((s) => [s.invoiceId, s]))
  const ordered = [...invoices].sort((a, b) => (a.closeMonth < b.closeMonth ? -1 : a.closeMonth > b.closeMonth ? 1 : 0))
  const openIdx = ordered.findIndex((i) => today < i.closingDate)
  const lastClosed = (openIdx === -1 ? ordered.length : openIdx) - 1
  const sumOf = (inv: Invoice) => {
    const s = byId.get(inv.id)
    return {
      purchasesCents: s?.purchasesCents ?? 0, creditsCents: s?.creditsCents ?? 0, paymentsCents: s?.paymentsCents ?? 0,
      laterPurchasesCents: s?.laterPurchasesCents ?? 0
    }
  }

  // Abatimentos até hoje, aplicados da fatura mais antiga para a mais nova.
  let pool = ordered.reduce((n, inv) => n + sumOf(inv).creditsCents + sumOf(inv).paymentsCents, 0)
  const own = ordered.map((inv, k) => {
    const s = sumOf(inv)
    const charges = openIdx === -1 || k <= openIdx ? s.purchasesCents - s.laterPurchasesCents : s.purchasesCents
    const applied = Math.max(0, Math.min(charges, pool))
    pool -= applied
    return charges - applied
  })
  const closedDue = own.slice(0, lastClosed + 1).reduce((n, c) => n + c, 0)

  let previousCents = 0
  return ordered.map((inv, k) => {
    const { purchasesCents, creditsCents, paymentsCents } = sumOf(inv)
    const totalCents = previousCents + purchasesCents - creditsCents
    const remainingCents = totalCents - paymentsCents
    const next = ordered[k + 1]
    const rolledOver = k < lastClosed && remainingCents > 0 && next !== undefined && today >= next.closingDate
    const dueCents = k === lastClosed ? Math.max(0, closedDue) : k === openIdx ? Math.max(0, own[k]) : 0
    let state = invoiceState(inv, remainingCents, today)
    if (rolledOver && state === 'vencida') state = 'fechada'
    if (k === lastClosed) state = dueCents > 0 ? invoiceState(inv, dueCents, today) : 'paga'
    const view: InvoiceView = {
      ...inv, purchasesCents, creditsCents, paymentsCents, previousCents, totalCents, remainingCents,
      ownRemainingCents: own[k], dueCents,
      rolledOver, rolledToMonth: rolledOver ? next.closeMonth : null,
      state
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
