import { addDays, addMonths, monthKey, periodRange, type ISODate } from '@shared/dates'
import type { Account, Category, InvoiceView, RecurrenceView, Transaction } from '@shared/types'
import type { AgendaItem, CalendarEntry } from '@shared/api'
import { totalBalance } from './balances'
import { amountOn, occurrences } from './recurrence'
import { isDue } from './cards'

export interface Range { from: ISODate; to: ISODate }

const inRange = (t: Transaction, r: Range): boolean => t.status === 'pago' && t.date >= r.from && t.date <= r.to

/**
 * Estorno (ou crédito) no cartão: receita no cartão. Não é entrada: abate as Saídas, e o gasto da categoria de
 * despesa dele, no mês e no dia da data dele (um estorno maior que as compras deixa o gasto abaixo de zero).
 * O saldo, o devido e as faturas não mudam por isto: ele continua abatendo a fatura.
 */
export const isRefund = (t: Pick<Transaction, 'kind' | 'cardId'>): boolean => t.kind === 'receita' && t.cardId !== null

/** Entradas e Saídas pagas no período; o estorno no cartão abate as Saídas (`isRefund`), que podem ficar abaixo de zero. */
export function periodSummary(txs: Transaction[], r: Range): { incomeCents: number; expenseCents: number } {
  let incomeCents = 0
  let expenseCents = 0
  for (const t of txs) {
    if (!inRange(t, r)) continue
    if (isRefund(t)) expenseCents -= t.amountCents
    else if (t.kind === 'receita') incomeCents += t.amountCents
    else if (t.kind === 'despesa') expenseCents += t.amountCents
  }
  return { incomeCents, expenseCents }
}

/**
 * Despesas pagas por categoria, menos os estornos no cartão (`isRefund`); a subcategoria soma na mãe. Categoria
 * ausente da lista vira "Sem categoria" (id 0), e também a de receita de um estorno antigo. Uma categoria só com
 * estorno no período fica abaixo de zero.
 */
export function spendingByCategory(
  txs: Transaction[], cats: Category[], r: Range
): { categoryId: number; name: string; artKey: string | null; cents: number }[] {
  const byId = new Map(cats.map(c => [c.id, c]))
  const totals = new Map<number, number>()
  for (const t of txs) {
    const refund = isRefund(t)
    if ((t.kind !== 'despesa' && !refund) || !inRange(t, r)) continue
    const found = t.categoryId === null ? undefined : byId.get(t.categoryId)
    const own = found && found.kind === 'despesa' ? found : undefined
    const id = own ? (own.parentId !== null && byId.has(own.parentId) ? own.parentId : own.id) : 0
    totals.set(id, (totals.get(id) ?? 0) + (refund ? -t.amountCents : t.amountCents))
  }
  return [...totals]
    .filter(([, cents]) => cents !== 0)
    .map(([id, cents]) => {
      const c = byId.get(id)
      return { categoryId: id, name: c ? c.name : 'Sem categoria', artKey: c ? c.artKey : null, cents }
    })
    .sort((a, b) => b.cents - a.cents)
}

/** `months` pontos (menos o devido em cartões na data, se `owedAt` vier), do mais antigo ao mês de `asOf`; cada um no último dia do mês (o último usa `asOf`). */
export function netWorthSeries(accounts: Account[], txs: Transaction[], months: number, asOf: ISODate,
  owedAt?: (date: ISODate) => number
): { month: string; cents: number }[] {
  const series: { month: string; cents: number }[] = []
  for (let back = months - 1; back >= 0; back--) {
    const ref = addMonths(asOf, -back)
    const date = back === 0 ? asOf : periodRange('mes', ref).to
    series.push({ month: monthKey(ref), cents: totalBalance(accounts, txs, date) - (owedAt ? owedAt(date) : 0) })
  }
  return series
}

type Forecast = Extract<AgendaItem, { type: 'previsto' }>

/**
 * Ocorrências ainda não lançadas das recorrências ativas em [from, to]: as que já têm linha (`taken`, chaves
 * `id|data` da ocorrência; inclui as pagas antes do dia) ficam de fora. Em cartão é sempre automática.
 */
export function forecast(recurrences: RecurrenceView[], taken: Set<string>, from: ISODate, to: ISODate): Forecast[] {
  const out: Forecast[] = []
  if (from > to) return out
  for (const r of recurrences) {
    if (r.state !== 'ativa') continue
    for (const date of occurrences(r, from, to)) {
      if (taken.has(`${r.id}|${date}`)) continue
      out.push({
        type: 'previsto', date, recurrenceId: r.id, kind: r.kind, description: r.description, amountCents: amountOn(r.amounts, date),
        accountId: r.accountId, cardId: r.cardId, destAccountId: r.destAccountId, categoryId: r.categoryId, auto: r.cardId !== null || r.auto
      })
    }
  }
  return out
}

/** Chaves `id|data` das ocorrências que já têm linha. */
export function takenOccurrences(txs: Transaction[]): Set<string> {
  const taken = new Set<string>()
  for (const t of txs) if (t.recurrence) taken.add(`${t.recurrence.id}|${t.recurrence.date}`)
  return taken
}

const TYPE_ORDER: Record<AgendaItem['type'], number> = { lancamento: 0, fatura: 1, previsto: 2 }
const itemKey = (i: AgendaItem): number => (i.type === 'lancamento' ? i.tx.id : i.type === 'fatura' ? i.invoiceId : i.recurrenceId)

/** Vencidos (antes de `today`) primeiro, depois por data; no mesmo dia, lançamentos, faturas e previstas. */
export function byAgendaOrder<T extends { type: string; date: ISODate }>(today: ISODate, key: (i: T) => number, order: (i: T) => number) {
  const overdue = (i: T): number => (i.date < today ? 0 : 1)
  return (a: T, b: T): number =>
    overdue(a) - overdue(b) || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || order(a) - order(b) || key(a) - key(b)
}

/** Pendente que aparece como "a pagar": não é de uma conta arquivada (`hidden`). */
export const pendingShown = (t: Transaction, hidden?: ReadonlySet<number>): boolean =>
  t.status === 'pendente' && !(t.accountId !== null && hidden?.has(t.accountId))

/**
 * "Próximas contas": pendentes até hoje + `days` (vencidos inclusive), ocorrências previstas das recorrências
 * ativas de amanhã até hoje + `days` e a fatura fechada a pagar de cada cartão ativo (`isDue`, com o seu
 * `dueCents`; vencida inclusive). A fatura aberta não é conta a vencer (ainda recebe compras; o devido dela está
 * no cartão) e nunca entra: fica de fora antes do limite, para não tomar o lugar de uma conta. Pendentes de
 * contas arquivadas (`hiddenAccounts`) ficam de fora. Vencidos primeiro, depois por data; no máximo `limit`.
 */
export function agenda(input: {
  txs: Transaction[]; recurrences: RecurrenceView[]; invoices: (InvoiceView & { cardName: string })[]
  today: ISODate; days: number; limit: number; hiddenAccounts?: ReadonlySet<number>
}): AgendaItem[] {
  const { txs, today } = input
  const end = addDays(today, input.days)
  const items: AgendaItem[] = []
  for (const t of txs) if (pendingShown(t, input.hiddenAccounts) && t.date <= end) items.push({ type: 'lancamento', date: t.date, tx: t, amountCents: t.amountCents })
  items.push(...forecast(input.recurrences, takenOccurrences(txs), addDays(today, 1), end))
  for (const v of input.invoices) {
    if (!isDue(v)) continue
    items.push({
      type: 'fatura', date: v.dueDate, cardId: v.cardId, cardName: v.cardName, invoiceId: v.id, amountCents: v.dueCents,
      state: v.state
    })
  }
  return items.sort(byAgendaOrder<AgendaItem>(today, itemKey, (i) => TYPE_ORDER[i.type])).slice(0, Math.max(0, input.limit))
}

/**
 * Ainda a pagar até o fim do mês de `today`, a soma de:
 * - despesas pendentes com data até o fim do mês, inclusive as vencidas de meses anteriores (ainda a pagar),
 *   menos as de contas arquivadas (`hiddenAccounts`);
 * - despesas pagas em conta com data de amanhã ao fim do mês (o saldo de hoje ainda não as desconta);
 * - despesas previstas de recorrências em conta, de amanhã ao fim do mês (as que ainda não viraram linha);
 * - faturas de cartões ativos: o `dueCents` da fechada a pagar se ela já venceu (mesmo em mês anterior) ou
 *   vence neste mês, e o `dueCents` da aberta se ela vence neste mês.
 * Fica de fora: receitas e transferências (não são "a pagar") e cobranças futuras de recorrências no cartão
 * (entram pela fatura quando forem lançadas).
 */
export function monthToPay(input: {
  txs: Transaction[]; recurrences: RecurrenceView[]; invoices: InvoiceView[]; today: ISODate; hiddenAccounts?: ReadonlySet<number>
}): number {
  return monthFigures(input).toPayCents
}

/** O mês de hoje em números: a pagar e a receber, cada um com a parte vencida antes do dia 1. */
export interface MonthFigures {
  /** = `monthToPay` (ver lá o que entra). */
  toPayCents: number
  /** Parte de `toPayCents` de antes do mês: despesas pendentes com data antes do dia 1 e a fatura a pagar que venceu antes do dia 1. */
  payOverdueBeforeMonthCents: number
  /**
   * A receber até o fim do mês: receitas pendentes com data até o fim do mês (atrasadas inclusive, menos as de
   * contas arquivadas) e receitas previstas de recorrências em conta, de amanhã ao fim do mês. Transferências e
   * estornos no cartão ficam de fora (o estorno abate a fatura).
   */
  toReceiveCents: number
  /** Parte de `toReceiveCents` com data antes do dia 1 (receitas pendentes atrasadas). */
  receiveOverdueBeforeMonthCents: number
}

export function monthFigures(input: {
  txs: Transaction[]; recurrences: RecurrenceView[]; invoices: InvoiceView[]; today: ISODate; hiddenAccounts?: ReadonlySet<number>
}): MonthFigures {
  const { from, to } = periodRange('mes', input.today)
  const f: MonthFigures = { toPayCents: 0, payOverdueBeforeMonthCents: 0, toReceiveCents: 0, receiveOverdueBeforeMonthCents: 0 }
  for (const t of input.txs) {
    // Pago em conta com data de amanhã ao fim do mês: ainda não saiu (nem entrou) no saldo de hoje, mas sai até o fim
    // do mês. No cartão fica de fora (entra pela fatura).
    const paidAhead = t.status === 'pago' && t.date > input.today && t.date <= to && t.cardId === null &&
      !(t.accountId !== null && input.hiddenAccounts?.has(t.accountId))
    if (!paidAhead && (!pendingShown(t, input.hiddenAccounts) || t.date > to)) continue
    if (t.kind === 'despesa') {
      f.toPayCents += t.amountCents
      if (t.date < from) f.payOverdueBeforeMonthCents += t.amountCents
    } else if (t.kind === 'receita') {
      f.toReceiveCents += t.amountCents
      if (t.date < from) f.receiveOverdueBeforeMonthCents += t.amountCents
    }
  }
  const onAccount = input.recurrences.filter((r) => r.cardId === null && r.kind !== 'transferencia')
  for (const p of forecast(onAccount, takenOccurrences(input.txs), addDays(input.today, 1), to)) {
    if (p.kind === 'despesa') f.toPayCents += p.amountCents
    else f.toReceiveCents += p.amountCents
  }
  for (const v of input.invoices) {
    // A fechada a pagar conta se venceu (mesmo em outro mês) ou vence neste mês; a aberta, se vence neste mês, com as
    // compras dela de data depois de hoje (a parcela que cai antes do fechamento também vence agora), menos o crédito
    // que sobrou.
    const cents = isDue(v) ? v.dueCents : Math.max(0, v.dueCents + (v.laterPurchasesCents ?? 0) - (v.unallocatedCents ?? 0))
    if (isDue(v) ? v.dueDate <= to : v.state === 'aberta' && cents > 0 && v.dueDate >= from && v.dueDate <= to) {
      f.toPayCents += cents
      if (isDue(v) && v.dueDate < from) f.payOverdueBeforeMonthCents += v.dueCents
    }
  }
  return f
}

/**
 * Os mesmos números de um mês qualquer a partir dos itens do calendário desse mês (para os meses que não são o
 * de hoje, sem a tela somar à mão): a pagar = despesas pendentes + despesas previstas em conta + o que pagar
 * nas faturas (`amountCents`, menos as pagas); a receber = receitas pendentes + receitas previstas em conta.
 * Só itens com data no mês; os de antes dele não estão na grade. No mês de hoje dá exatamente o do painel
 * menos a parte de antes do mês (`monthToPayCents − overdueBeforeMonthCents`, e o mesmo para receber): o
 * calendário, como o painel, deixa de fora os pendentes de contas arquivadas.
 */
export function calendarMonthTotals(items: CalendarEntry[], month: string): { toPayCents: number; toReceiveCents: number } {
  let toPayCents = 0
  let toReceiveCents = 0
  for (const i of items) {
    if (i.date.slice(0, 7) !== month) continue
    if (i.type === 'lancamento' && i.tx.status === 'pendente') {
      if (i.tx.kind === 'despesa') toPayCents += i.tx.amountCents
      else if (i.tx.kind === 'receita') toReceiveCents += i.tx.amountCents
    } else if (i.type === 'previsto' && i.cardId === null) {
      if (i.kind === 'despesa') toPayCents += i.amountCents
      else if (i.kind === 'receita') toReceiveCents += i.amountCents
    } else if (i.type === 'fatura' && i.state !== 'paga') toPayCents += i.amountCents
  }
  return { toPayCents, toReceiveCents }
}
