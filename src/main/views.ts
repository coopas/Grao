import { addDays, periodRange, type ISODate, type PeriodKind } from '@shared/dates'
import { MAX_CENTS } from '@shared/money'
import { ValidationError } from '@shared/validate'
import type { CalendarEntry, CardSummary, Dashboard, InvoiceChoice, RecurrenceSummary } from '@shared/api'
import type { Card, InvoiceView, MonthKey, Transaction } from '@shared/types'
import { totalBalance } from '@core/balances'
import { cardPosition, cardsOwed, invoiceViews, isDue, previewPayment, type PaymentPreview } from '@core/cards'
import { addMonthsToKey, closingDate, dueDate, invoiceChoices, invoiceMonthFor } from '@core/cycle'
import {
  agenda, byAgendaOrder, forecast, monthFigures, netWorthSeries, pendingShown, periodSummary, spendingByCategory
} from '@core/summary'
import type { Db } from './db/connection'
import { listAccounts } from './repo/accounts'
import { cardFlows, ensureInvoice, getCard, invoiceCredits, invoiceSums, listCards, listInvoices } from './repo/cards'
import { listCategories } from './repo/categories'
import { ATTENTION_REASON, listRecurrences } from './repo/recurrences'
import { allTransactions, calendarRows, daySums } from './repo/transactions'

// O que as telas leem de uma vez (painel, cartões, calendário, recorrências), montado de agregados SQL e das
// regras puras de `core/`. Os totais de cartão vêm de `cardFlows`/`invoiceSums`, nunca das linhas.

/**
 * Para onde iria um pagamento de `cents` na data `date` (até hoje): a regra das faturas (`previewPayment`) com
 * as faturas e os abatimentos do cartão como estão, lançado na aberta (ou na mais recente). Só leitura: nada é
 * gravado (nem a fatura aberta que ainda não existe). Valor fora de 1..máximo → 'valor'; data depois de hoje → 'data'.
 */
export function cardPaymentPreview(db: Db, cardId: number, cents: number, date: ISODate, today: ISODate): PaymentPreview {
  const card = getCard(db, cardId)
  const errors: string[] = []
  if (!Number.isInteger(cents) || cents < 1 || cents > MAX_CENTS) errors.push('valor')
  if (date > today) errors.push('data')
  if (errors.length) throw new ValidationError(errors)
  const invoices = listInvoices(db, card.id)
  const open = invoiceMonthFor(today, card.closingDay, invoices)
  const into = invoices.find((i) => i.closeMonth === open) ?? invoices[invoices.length - 1]
  if (!into) return { movements: [], unallocatedCents: cents }
  return previewPayment(invoices, invoiceSums(db, card.id, today), today, invoiceCredits(db, card.id, today), { invoiceId: into.id, date, cents })
}

/**
 * Faturas do cartão, com saldo anterior, restante, o que pagar e estado de hoje. Cartão ativo garante uma
 * linha para cada mês da fatura mais antiga até a aberta (a que recebe as compras de hoje): a cadeia de
 * saldos nunca pula um mês que ninguém leu, e a aberta mostra o saldo que veio da anterior. Se essa
 * gravação falhar, a leitura segue com o que há (a falha vai para o log).
 */
export function cardInvoices(db: Db, card: Card, today: ISODate): InvoiceView[] {
  let invoices = listInvoices(db, card.id)
  if (!card.archived) {
    const open = invoiceMonthFor(today, card.closingDay, invoices)
    const have = new Set(invoices.map((i) => i.closeMonth))
    const first = invoices.length && invoices[0].closeMonth < open ? invoices[0].closeMonth : open
    const missing: MonthKey[] = []
    for (let m = first; m <= open; m = addMonthsToKey(m, 1)) if (!have.has(m)) missing.push(m)
    if (missing.length) {
      try {
        for (const m of missing) ensureInvoice(db, card.id, m)
      } catch (e) {
        console.error('faturas: não deu para gravar as faturas que faltavam; a leitura segue sem elas', e)
      }
      invoices = listInvoices(db, card.id)
    }
  }
  return invoiceViews(invoices, invoiceSums(db, card.id, today), today, invoiceCredits(db, card.id, today))
}

/**
 * Cartões (arquivados inclusive) com posição, fatura aberta e a fatura a pagar (a fechada mais recente com
 * saldo, que já traz o resto das anteriores). Arquivado: posição zerada e sem fatura aberta nem a pagar.
 */
export function cardSummaries(db: Db, today: ISODate): CardSummary[] {
  const flows = cardFlows(db, today)
  return listCards(db).map((card) => {
    if (card.archived) {
      const openMonth = invoiceMonthFor(today, card.closingDay, listInvoices(db, card.id))
      return {
        ...card, position: { owedCents: 0, committedCents: 0, availableCents: 0, openMonth }, current: null, due: null,
        unallocatedCents: 0, advanceCents: 0
      }
    }
    const views = cardInvoices(db, card, today)
    const position = cardPosition(card, views, flows, today)
    return {
      ...card, position,
      current: views.find((v) => v.closeMonth === position.openMonth) ?? null,
      due: views.find(isDue) ?? null,
      unallocatedCents: views.reduce((n, v) => n + v.unallocatedCents, 0),
      // Abatimentos que a regra já pôs em faturas depois da aberta (as futuras).
      advanceCents: views.filter((v) => v.closeMonth > position.openMonth)
        .reduce((n, v) => n + v.allocations.filter((m) => m.toMonth === v.closeMonth).reduce((k, m) => k + m.cents, 0), 0)
    }
  })
}

/** Fatura em que uma compra em `date` cai e as escolhas (anterior, regra, seguinte). Não grava nada. */
export function invoiceOptions(db: Db, cardId: number, date: ISODate): { rule: MonthKey; options: InvoiceChoice[] } {
  const card = getCard(db, cardId)
  const stored = listInvoices(db, cardId)
  const { previous, rule, next } = invoiceChoices(date, card.closingDay, stored)
  const options = [previous, rule, next].map((m): InvoiceChoice => {
    const s = stored.find((i) => i.closeMonth === m)
    return s
      ? { closeMonth: m, closingDate: s.closingDate, dueDate: s.dueDate }
      : { closeMonth: m, closingDate: closingDate(m, card.closingDay), dueDate: dueDate(m, card) }
  })
  return { rule, options }
}

/** Faturas dos cartões ativos, com o nome do cartão. */
function activeInvoices(db: Db, cards: Card[], today: ISODate): (InvoiceView & { cardName: string })[] {
  return cards.filter((c) => !c.archived).flatMap((c) => cardInvoices(db, c, today).map((v) => ({ ...v, cardName: c.name })))
}

/** Painel: lê os lançamentos uma vez (como antes); os cartões entram por agregados. */
export function dashboard(db: Db, kind: PeriodKind, ref: ISODate, today: ISODate): Dashboard {
  const range = periodRange(kind, ref)
  const txs = allTransactions(db) // já vem da mais recente para a mais antiga
  const accounts = listAccounts(db)
  const cards = listCards(db)
  const invoices = activeInvoices(db, cards, today)
  const owedAt = (d: ISODate) => cardsOwed(cards, invoices, cardFlows(db, d), d)
  const cardsNow = owedAt(today)
  const accountsCents = totalBalance(accounts, txs, today)
  const recurrences = listRecurrences(db, today)
  // Pendentes de contas arquivadas não contam como "a pagar" (nem no contador, nem na agenda).
  const hiddenAccounts = new Set(accounts.filter((a) => a.archived).map((a) => a.id))
  const shown = txs.filter((t) => t.status !== 'pendente' || pendingShown(t, hiddenAccounts))
  const month = monthFigures({ txs, recurrences, invoices, today, hiddenAccounts })
  return {
    totalCents: accountsCents - cardsNow.owedCents,
    accountsCents,
    cardsOwedCents: cardsNow.owedCents,
    cardsCommittedCents: cardsNow.committedCents,
    ...periodSummary(txs, range),
    byCategory: spendingByCategory(txs, listCategories(db), range),
    netWorth: netWorthSeries(accounts, txs, 6, today, (d) => owedAt(d).owedCents),
    recent: txs.filter((t) => t.status === 'pago' && t.date <= today).slice(0, 6),
    pendingCount: shown.filter((t) => t.status === 'pendente').length,
    agenda: agenda({ txs, recurrences, invoices, today, days: 30, limit: 6, hiddenAccounts }),
    monthToPayCents: month.toPayCents,
    overdueBeforeMonthCents: month.payOverdueBeforeMonthCents,
    monthToReceiveCents: month.toReceiveCents,
    receiveOverdueBeforeMonthCents: month.receiveOverdueBeforeMonthCents
  }
}

/** Ocorrências de recorrência (`id|data`) que já têm linha, com a data da ocorrência em [from, to]. */
function takenBetween(db: Db, from: ISODate, to: ISODate): Set<string> {
  const rows = db.all<{ id: number; d: string }>(
    `SELECT recurrence_id AS id, recurrence_date AS d FROM transactions
     WHERE recurrence_id IS NOT NULL AND recurrence_date BETWEEN ? AND ?`,
    from, to
  )
  return new Set(rows.map((r) => `${r.id}|${r.d}`))
}

const CALENDAR_ORDER: Record<CalendarEntry['type'], number> = { dia: 0, lancamento: 1, previsto: 2, fechamento: 3, fatura: 4 }
const calendarKey = (i: CalendarEntry): number =>
  i.type === 'lancamento' ? i.tx.id : i.type === 'previsto' ? i.recurrenceId : i.type === 'dia' ? 0 : i.invoiceId

/** Uma fatura sem nada (nem saldo anterior) não marca o calendário. */
const hasActivity = (v: InvoiceView): boolean =>
  v.previousCents !== 0 || v.purchasesCents !== 0 || v.creditsCents !== 0 || v.paymentsCents !== 0

/**
 * Itens dos dias de `from` a `to`: pendentes (menos os de contas arquivadas) e cobranças de recorrência já lançadas, ocorrências previstas
 * (de amanhã em diante), o fechamento e o vencimento das faturas dos cartões ativos e, com `days`, o total
 * de cada dia até hoje (`DayItem`). Consultas limitadas à faixa (só as linhas que viram item; o resto do dia
 * vem somado no SQL), mais a agenda pura das recorrências.
 */
export function calendar(db: Db, from: ISODate, to: ISODate, today: ISODate, options: { days?: boolean } = {}): CalendarEntry[] {
  const items: CalendarEntry[] = []
  // Pendente de conta arquivada não é algo a pagar ou receber (como na agenda e nos números do mês).
  const hidden = new Set(listAccounts(db).filter((a) => a.archived).map((a) => a.id))
  for (const tx of calendarRows(db, from, to)) {
    if (tx.status === 'pendente' && !pendingShown(tx, hidden)) continue
    // Paga antes do dia, com o pagamento fora da faixa: entra no dia da ocorrência ("paga em …").
    const date = tx.date >= from && tx.date <= to ? tx.date : (tx.recurrence?.date ?? tx.date)
    items.push({ type: 'lancamento', date, tx, amountCents: tx.amountCents })
  }
  if (options.days && from <= today) {
    for (const d of daySums(db, from, to < today ? to : today)) items.push({ type: 'dia', ...d, amountCents: d.spentCents })
  }
  const tomorrow = addDays(today, 1)
  items.push(...forecast(listRecurrences(db, today), takenBetween(db, from, to), from > tomorrow ? from : tomorrow, to))
  for (const v of activeInvoices(db, listCards(db), today)) {
    if (!hasActivity(v)) continue
    const card = { cardId: v.cardId, cardName: v.cardName, invoiceId: v.id }
    // Até fechar, o fechamento leva quanto a fatura tem até agora: o mesmo valor do vencimento dela.
    const soFarCents = today >= v.closingDate ? null : v.dueCents > 0 ? v.dueCents : Math.max(0, v.ownRemainingCents)
    if (v.closingDate >= from && v.closingDate <= to) {
      items.push({ type: 'fechamento', date: v.closingDate, ...card, soFarCents, amountCents: soFarCents ?? 0 })
    }
    // Vencimento com o que pagar por ela, nunca contando duas vezes: a fechada a pagar e a aberta com o seu
    // `dueCents`; as futuras com as próprias compras; uma fechada antiga só como "paga". A que passou o resto
    // para a seguinte não marca vencimento: o que falta vence com a seguinte.
    if (v.dueDate < from || v.dueDate > to || v.rolledOver) continue
    const closed = today >= v.closingDate
    if (closed && v.dueCents === 0 && v.state !== 'paga') continue
    const future = !closed && v.dueCents === 0
    const amountCents = future ? Math.max(0, v.ownRemainingCents) : v.dueCents
    items.push({ type: 'fatura', date: v.dueDate, ...card, amountCents, state: v.state })
  }
  // Em ordem de data (o calendário não põe vencidos na frente).
  return items.sort(byAgendaOrder<CalendarEntry>('0000-00-00', calendarKey, (i) => CALENDAR_ORDER[i.type]))
}

/** Recorrências com o total do mês de hoje (o que já foi lançado nele e o que ainda cai nele) e se pedem reparo. */
export function recurrenceSummaries(db: Db, today: ISODate): RecurrenceSummary[] {
  const { from, to } = periodRange('mes', today)
  const charged = new Map(db.all<{ id: number; cents: number }>(
    `SELECT recurrence_id AS id, SUM(amount_cents) AS cents FROM transactions
     WHERE recurrence_id IS NOT NULL AND recurrence_date BETWEEN ? AND ? GROUP BY recurrence_id`,
    from, to
  ).map((r) => [r.id, r.cents]))
  const taken = takenBetween(db, from, to)
  const rest = addDays(today, 1)
  return listRecurrences(db, today).map((r) => ({
    ...r,
    attention: r.pausedReason === ATTENTION_REASON,
    monthCents: (charged.get(r.id) ?? 0) + forecast([r], taken, rest, to).reduce((n, f) => n + f.amountCents, 0)
  }))
}
