import { addMonths, monthKey, periodRange, type ISODate } from '@shared/dates'
import type { Account, Category, Transaction } from '@shared/types'
import { totalBalance } from './balances'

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
