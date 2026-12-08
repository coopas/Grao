import { addDays, addMonths, monthKey, periodRange, type ISODate } from '@shared/dates'
import type { Account, Category, InvoiceView, RecurrenceView, Transaction } from '@shared/types'
import type { AgendaItem } from '@shared/api'
import { totalBalance } from './balances'
import { amountOn, occurrences } from './recurrence'
import { isDue } from './cards'

export interface Range { from: ISODate; to: ISODate }

const inRange = (t: Transaction, r: Range): boolean => t.status === 'pago' && t.date >= r.from && t.date <= r.to

export function periodSummary(txs: Transaction[], r: Range): { incomeCents: number; expenseCents: number } {
  let incomeCents = 0
  let expenseCents = 0
  for (const t of txs) {
    if (!inRange(t, r)) continue
    if (t.kind === 'receita') incomeCents += t.amountCents
    else if (t.kind === 'despesa') expenseCents += t.amountCents
  }
  return { incomeCents, expenseCents }
}

/** Despesas pagas por categoria; a subcategoria soma na mãe. Categoria ausente da lista vira "Sem categoria" (id 0). */
export function spendingByCategory(
  txs: Transaction[], cats: Category[], r: Range
): { categoryId: number; name: string; artKey: string | null; cents: number }[] {
  const byId = new Map(cats.map(c => [c.id, c]))
  const totals = new Map<number, number>()
  for (const t of txs) {
    if (t.kind !== 'despesa' || !inRange(t, r)) continue
    const own = t.categoryId === null ? undefined : byId.get(t.categoryId)
    const id = own ? (own.parentId !== null && byId.has(own.parentId) ? own.parentId : own.id) : 0
    totals.set(id, (totals.get(id) ?? 0) + t.amountCents)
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

/** Pendentes: vencidos (antes de `asOf`) primeiro, depois por data crescente. */
export function upcoming(txs: Transaction[], asOf: ISODate, limit: number): Transaction[] {
  const overdue = (t: Transaction): number => (t.date < asOf ? 0 : 1)
  return txs
    .filter(t => t.status === 'pendente')
    .sort((a, b) => overdue(a) - overdue(b) || (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))
    .slice(0, Math.max(0, limit))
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

/**
 * Fatura de cartão ativo com algo a pagar: a fechada mais recente com `dueCents` > 0 (`isDue`) e a aberta com
 * compras ainda não quitadas (`dueCents` > 0, só a parte dela, sem o saldo que veio da fechada). As duas
 * juntas somam o devido do cartão; a aberta entra mesmo vencendo depois da janela, para a soma bater.
 */
const invoiceToPay = (v: InvoiceView): boolean => isDue(v) || (v.state === 'aberta' && v.dueCents > 0)

/** Pendente que aparece como "a pagar": não é de uma conta arquivada (`hidden`). */
export const pendingShown = (t: Transaction, hidden?: ReadonlySet<number>): boolean =>
  t.status === 'pendente' && !(t.accountId !== null && hidden?.has(t.accountId))

/**
 * "Próximas contas": pendentes até hoje + `days` (vencidos inclusive), ocorrências previstas das recorrências
 * ativas de amanhã até hoje + `days` e faturas a pagar (`invoices` só de cartões ativos): por cartão, no
 * máximo a fechada a pagar e a aberta, cada uma com o seu `dueCents` (somam o devido). Pendentes de contas arquivadas (`hiddenAccounts`) ficam de fora. Vencidos
 * primeiro, depois por data; no máximo `limit`.
 */
export function agenda(input: {
  txs: Transaction[]; recurrences: RecurrenceView[]; invoices: (InvoiceView & { cardName: string })[]
  today: ISODate; days: number; limit: number; hiddenAccounts?: ReadonlySet<number>
}): AgendaItem[] {
  const { txs, today } = input
  const end = addDays(today, input.days)
  const items: AgendaItem[] = []
  for (const t of txs) if (pendingShown(t, input.hiddenAccounts) && t.date <= end) items.push({ type: 'lancamento', date: t.date, tx: t })
  items.push(...forecast(input.recurrences, takenOccurrences(txs), addDays(today, 1), end))
  for (const v of input.invoices) {
    if (!invoiceToPay(v)) continue
    items.push({
      type: 'fatura', date: v.dueDate, cardId: v.cardId, cardName: v.cardName, invoiceId: v.id, remainingCents: v.dueCents, state: v.state
    })
  }
  return items.sort(byAgendaOrder<AgendaItem>(today, itemKey, (i) => TYPE_ORDER[i.type])).slice(0, Math.max(0, input.limit))
}

/**
 * Ainda a pagar até o fim do mês de `today`, a soma de:
 * - despesas pendentes com data até o fim do mês, inclusive as vencidas de meses anteriores (ainda a pagar),
 *   menos as de contas arquivadas (`hiddenAccounts`);
 * - despesas previstas de recorrências em conta, de amanhã ao fim do mês (as que ainda não viraram linha);
 * - faturas de cartões ativos: o `dueCents` da fechada a pagar se ela já venceu (mesmo em mês anterior) ou
 *   vence neste mês, e o `dueCents` da aberta se ela vence neste mês.
 * Fica de fora: receitas e transferências (não são "a pagar") e cobranças futuras de recorrências no cartão
 * (entram pela fatura quando forem lançadas).
 */
export function monthToPay(input: {
  txs: Transaction[]; recurrences: RecurrenceView[]; invoices: InvoiceView[]; today: ISODate; hiddenAccounts?: ReadonlySet<number>
}): number {
  const { from, to } = periodRange('mes', input.today)
  let cents = 0
  for (const t of input.txs) {
    if (pendingShown(t, input.hiddenAccounts) && t.kind === 'despesa' && t.date <= to) cents += t.amountCents
  }
  const onAccount = input.recurrences.filter((r) => r.kind === 'despesa' && r.cardId === null)
  for (const f of forecast(onAccount, takenOccurrences(input.txs), addDays(input.today, 1), to)) cents += f.amountCents
  for (const v of input.invoices) {
    // A fechada a pagar conta se venceu (mesmo em outro mês) ou vence neste mês; a aberta, se vence neste mês.
    if (isDue(v) ? v.dueDate <= to : v.state === 'aberta' && v.dueCents > 0 && v.dueDate >= from && v.dueDate <= to) cents += v.dueCents
  }
  return cents
}
