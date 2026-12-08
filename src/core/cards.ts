import type { ISODate } from '@shared/dates'
import type {
  Card, CardFlow, CardPosition, CreditAllocation, CreditKind, Invoice, InvoiceCredit, InvoiceSums, InvoiceState, InvoiceView, MonthKey
} from '@shared/types'
import { invoiceMonthFor } from './cycle'

/** Ordem dos abatimentos dentro de uma fatura: estornos antes de pagamentos. */
const KIND_ORDER: Record<CreditKind, number> = { estorno: 0, pagamento: 1 }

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
 * A mesma conta diz para onde foi cada abatimento (`allocations`): os abatimentos entram em ordem de DATA
 * (o mais antigo primeiro; no mesmo dia, estornos antes de pagamentos, depois a fatura em que foram lançados,
 * a mais antiga primeiro, depois o id), e cada pedaço quita a fatura mais antiga que ainda deve. Assim um
 * lançamento de data posterior nunca tira de uma fatura o abatimento que a quitou: a história não muda.
 * `settledOn` (só nas fechadas) é a data do abatimento com que as compras contadas dela ficaram cobertas;
 * `unallocatedCents`, na fatura em que o abatimento foi lançado, o que a regra não usou em fatura nenhuma
 * (crédito do cartão). Sem `credits` (a lista com datas): por fatura, um estorno e um pagamento somados,
 * sem data, em ordem de fatura; `settledOn` fica null.
 *
 * Uma fechada que não é a mais recente e cuja seguinte (guardada) já fechou, com saldo no extrato, fica
 * `rolledOver`: o resto está no saldo anterior da seguinte; nunca `vencida`. Sem a seguinte guardada, não
 * é `rolledOver` (e ainda assim não é a pagar: `dueCents` 0 se não for a mais recente).
 */
export function invoiceViews(invoices: Invoice[], sums: InvoiceSums[], today: ISODate, credits?: InvoiceCredit[]): InvoiceView[] {
  return allocate(invoices, sums, today, credits).views
}

/** Para onde iria um pagamento ainda não feito: as faturas que ele abateria (em ordem de fatura) e o crédito que sobraria. */
export interface PaymentPreview { movements: { toMonth: MonthKey; cents: number }[]; unallocatedCents: number }

/**
 * A mesma regra de `invoiceViews` (dívida mais antiga primeiro, abatimentos em ordem de data) com um pagamento a
 * mais, de `payment.cents` na data `payment.date`, lançado na fatura `payment.invoiceId` (depois dos que já
 * existem no mesmo dia): devolve só o que ESSE pagamento abateria e o que dele ficaria de crédito. Nada é gravado.
 */
export function previewPayment(
  invoices: Invoice[], sums: InvoiceSums[], today: ISODate, credits: InvoiceCredit[], payment: { invoiceId: number; date: ISODate; cents: number }
): PaymentPreview {
  const extra: InvoiceCredit = { invoiceId: payment.invoiceId, kind: 'pagamento', date: payment.date, cents: payment.cents, id: Number.MAX_SAFE_INTEGER }
  const { traced } = allocate(invoices, sums, today, [...credits, extra], extra)
  return traced ?? { movements: [], unallocatedCents: payment.cents }
}

/** `invoiceViews` e, com `trace`, o caminho de um abatimento da lista (para `previewPayment`). */
function allocate(
  invoices: Invoice[], sums: InvoiceSums[], today: ISODate, credits?: InvoiceCredit[], trace?: InvoiceCredit
): { views: InvoiceView[]; traced: PaymentPreview | null } {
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

  // Abatimentos até hoje numa fila em ordem de data; no mesmo dia, estornos antes de pagamentos, depois a
  // fatura em que foram lançados (a mais antiga primeiro), depois o id. Sem a lista (`credits`), um estorno e
  // um pagamento somados por fatura, sem data, em ordem de fatura.
  type Queued = { kind: CreditKind; fromMonth: MonthKey; date: ISODate | null; left: number; key: number; takes?: { toMonth: MonthKey; cents: number }[] }
  const queue: Queued[] = []
  const position = new Map(ordered.map((inv, k) => [inv.id, k]))
  if (credits) {
    credits
      .filter((c) => c.cents > 0 && position.has(c.invoiceId))
      .map((c, n) => ({ c, n }))
      .sort((a, b) => (a.c.date < b.c.date ? -1 : a.c.date > b.c.date ? 1 : 0) || KIND_ORDER[a.c.kind] - KIND_ORDER[b.c.kind] ||
        position.get(a.c.invoiceId)! - position.get(b.c.invoiceId)! || (a.c.id ?? 0) - (b.c.id ?? 0) || a.n - b.n)
      .forEach(({ c }) => queue.push({
        kind: c.kind, fromMonth: ordered[position.get(c.invoiceId)!].closeMonth, date: c.date, left: c.cents, key: c.id ?? 0,
        takes: c === trace ? [] : undefined
      }))
  } else {
    ordered.forEach((inv) => {
      for (const [kind, cents] of [['estorno', sumOf(inv).creditsCents], ['pagamento', sumOf(inv).paymentsCents]] as const) {
        if (cents > 0) queue.push({ kind, fromMonth: inv.closeMonth, date: null, left: cents, key: 0 })
      }
    })
  }

  // Aplicados da fatura mais antiga para a mais nova (as fechadas e a aberta contam só as compras até hoje).
  const movements: CreditAllocation[] = []
  const settled: (ISODate | null)[] = []
  let head = 0
  const counted = ordered.map((inv, k) => {
    const s = sumOf(inv)
    return openIdx === -1 || k <= openIdx ? s.purchasesCents - s.laterPurchasesCents : s.purchasesCents
  })
  const own = ordered.map((inv, k) => {
    let need = counted[k]
    let last: ISODate | null = null
    while (need > 0 && head < queue.length) {
      const c = queue[head]
      const take = Math.min(need, c.left)
      need -= take
      c.left -= take
      last = c.date // em ordem de data: o último pedaço é o que completou a cobertura
      const same = movements.find((m) => m.kind === c.kind && m.fromMonth === c.fromMonth && m.toMonth === inv.closeMonth)
      if (same) same.cents += take
      else movements.push({ kind: c.kind, fromMonth: c.fromMonth, toMonth: inv.closeMonth, cents: take })
      if (c.takes && take > 0) c.takes.push({ toMonth: inv.closeMonth, cents: take })
      if (c.left === 0) head++
    }
    // "Paga em" só nas fechadas: a aberta (ou uma futura) coberta agora pode voltar a dever com a próxima compra.
    settled.push(counted[k] > 0 && need === 0 && today >= inv.closingDate ? last : null)
    return Math.max(0, need)
  })
  const unallocated = new Map<MonthKey, number>()
  for (const c of queue) if (c.left > 0) unallocated.set(c.fromMonth, (unallocated.get(c.fromMonth) ?? 0) + c.left)
  const closedDue = own.slice(0, lastClosed + 1).reduce((n, c) => n + c, 0)

  const tracedEntry = queue.find((c) => c.takes !== undefined)
  const traced = tracedEntry ? { movements: tracedEntry.takes!, unallocatedCents: tracedEntry.left } : null

  let previousCents = 0
  const views = ordered.map((inv, k) => {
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
      countedPurchasesCents: counted[k],
      laterPurchasesCents: purchasesCents - counted[k],
      allocations: movements.filter((m) => m.fromMonth === inv.closeMonth || m.toMonth === inv.closeMonth).map((m) => ({ ...m })),
      settledOn: settled[k],
      unallocatedCents: unallocated.get(inv.closeMonth) ?? 0,
      laterCreditsCents: byId.get(inv.id)?.laterCreditsCents ?? 0,
      rolledOver, rolledToMonth: rolledOver ? next.closeMonth : null,
      state
    }
    previousCents = remainingCents
    return view
  })
  return { views, traced }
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
