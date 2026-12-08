import type { ISODate } from '@shared/dates'
import type { InvoiceView, MonthKey } from '@shared/types'
import { invoiceName, invoiceRole, type InvoiceRole } from './invoiceText'

// Extrato de uma fatura: linhas que somam à vista até o resultado, sem mostrar o mesmo dinheiro em duas
// faturas sem explicar. A regra da API (pagamentos e estornos quitam primeiro a dívida mais antiga) vira
// linhas: o abatimento lançado numa fatura e usado em outra aparece nas duas, com o nome da outra.

/** Abatimento (pagamento ou estorno) lançado na fatura `from` e usado nas compras da fatura `to`. */
export interface Flow {
  from: number
  to: number
  cents: number
}

export interface Allocation {
  /** O que falta das compras de cada fatura depois dos abatimentos (como `ownRemainingCents`). */
  own: Map<number, number>
  /** Abatimentos que saíram de uma fatura para outra (os usados na própria fatura não entram). */
  flows: Flow[]
  /** Abatimento que sobrou de cada fatura depois de quitar todas as compras (crédito). */
  leftover: Map<number, number>
}

/**
 * Reparte os abatimentos como a API: da fatura mais antiga para a mais nova, cada uma é quitada pelo
 * que houver, primeiro o lançado nela, depois as sobras das anteriores, depois o das seguintes (da mais
 * próxima para a mais distante). O total quitado de cada fatura é o mesmo da API, que junta tudo num
 * monte só; aqui ele ganha a origem, para a tela dizer de onde veio.
 */
export function allocate(all: InvoiceView[]): Allocation {
  const avail = all.map((v) => Math.max(0, v.creditsCents + v.paymentsCents))
  const own = new Map<number, number>()
  const flows: Flow[] = []
  all.forEach((inv, k) => {
    let need = Math.max(0, inv.purchasesCents)
    const order = [k, ...range(k - 1, -1, -1), ...range(k + 1, all.length, 1)]
    for (const j of order) {
      if (need === 0) break
      const take = Math.min(need, avail[j])
      if (take === 0) continue
      avail[j] -= take
      need -= take
      if (j !== k) flows.push({ from: all[j].id, to: inv.id, cents: take })
    }
    own.set(inv.id, need)
  })
  const leftover = new Map(all.map((v, j) => [v.id, avail[j]]))
  return { own, flows, leftover }
}

function range(from: number, to: number, step: 1 | -1): number[] {
  const out: number[] = []
  for (let i = from; step > 0 ? i < to : i > to; i += step) out.push(i)
  return out
}

export interface StatementLine {
  key: string
  label: string
  sub?: string
  cents: number
}

export type ResultKind = 'falta' | 'paga' | 'credito' | 'ate-agora' | 'previsto' | 'passou'

export interface Statement {
  role: InvoiceRole
  lines: StatementLine[]
  /** O resultado, igual à soma das linhas. */
  result: { kind: ResultKind; label: string; cents: number }
  /** Na aberta, enquanto a fechada ainda deve: ela se paga separada (com o atalho para ela). */
  separate: { invoice: InvoiceView; cents: number } | null
}

const abatementWord = (inv: InvoiceView): string =>
  inv.creditsCents > 0 && inv.paymentsCents > 0 ? 'Pagamento e estorno usados' : inv.creditsCents > 0 ? 'Estorno usado' : 'Pagamento usado'

/**
 * Linhas: compras, estornos e pagamentos lançados nesta fatura; o abatimento daqui usado em outra
 * ("Pagamento usado na fatura de dezembro", +) e o de outra usado aqui ("Crédito vindo da fatura de
 * janeiro", −); na fechada mais recente, o que faltou das anteriores ("Saldo que veio da fatura de
 * novembro"). O resultado vem da API (`dueCents` na fechada mais recente e na aberta, `ownRemainingCents`
 * nas outras); se a conta daqui der outro número (compras com data futura, que ainda não contam), a
 * diferença aparece como "Fica para depois", para as linhas sempre somarem.
 */
export function invoiceStatement(inv: InvoiceView, all: InvoiceView[], openMonth: MonthKey, today: ISODate): Statement {
  const role = invoiceRole(inv, all, openMonth)
  const index = all.findIndex((v) => v.id === inv.id)
  const byId = new Map(all.map((v) => [v.id, v]))
  const name = (id: number) => invoiceName(byId.get(id)!, today)
  const { own, flows, leftover } = allocate(all)
  const lines: StatementLine[] = [{ key: 'compras', label: 'Compras desta fatura', cents: inv.purchasesCents }]
  if (inv.creditsCents !== 0) lines.push({ key: 'estornos', label: 'Estornos e créditos', cents: -inv.creditsCents })
  if (inv.paymentsCents !== 0) lines.push({ key: 'pagamentos', label: 'Pagamentos', cents: -inv.paymentsCents })

  const sum = (pick: (f: Flow) => number | undefined, keep: (f: Flow) => boolean) => {
    const totals = new Map<number, number>()
    for (const f of flows) if (keep(f)) totals.set(pick(f)!, (totals.get(pick(f)!) ?? 0) + f.cents)
    return totals
  }
  for (const [to, cents] of sum((f) => f.to, (f) => f.from === inv.id)) {
    const older = byId.get(to)!.closeMonth < inv.closeMonth
    lines.push(
      older
        ? { key: `usado-${to}`, label: `${abatementWord(inv)} na ${name(to)}`, sub: 'quita primeiro a fatura mais antiga', cents }
        : { key: `usado-${to}`, label: `Sobra usada na ${name(to)}`, sub: 'o que passou do total desta fatura', cents }
    )
  }
  for (const [from, cents] of sum((f) => f.from, (f) => f.to === inv.id)) {
    const newer = byId.get(from)!.closeMonth > inv.closeMonth
    lines.push({
      key: `veio-${from}`,
      label: `Crédito vindo da ${name(from)}`,
      sub: newer ? 'um estorno ou pagamento lançado lá quita primeiro a fatura mais antiga' : 'sobra de um pagamento ou estorno de lá',
      cents: -cents
    })
  }
  if (role === 'fechada') {
    const carried = all.slice(0, index).reduce((n, v) => n + (own.get(v.id) ?? 0), 0)
    if (carried !== 0 && index > 0) {
      lines.push({ key: 'veio-saldo', label: `Saldo que veio da ${name(all[index - 1].id)}`, sub: 'o que faltou pagar antes', cents: carried })
    }
  }

  const credit = leftover.get(inv.id) ?? 0
  const target = (role === 'fechada' || role === 'aberta' ? inv.dueCents : inv.ownRemainingCents) - credit
  const diff = target - lines.reduce((n, l) => n + l.cents, 0)
  if (diff !== 0) {
    lines.push({ key: 'depois', label: 'Fica para depois', sub: 'compras com data depois de hoje contam quando a data chegar', cents: diff })
  }

  const latest = all.find((v) => invoiceRole(v, all, openMonth) === 'fechada')
  const separate = role === 'aberta' && latest && latest.dueCents > 0 ? { invoice: latest, cents: latest.dueCents } : null
  return { role, lines, separate, result: resultOf(role, target, inv, all, index, today) }
}

function resultOf(
  role: InvoiceRole, target: number, inv: InvoiceView, all: InvoiceView[], index: number, today: ISODate
): Statement['result'] {
  if (target < 0) return { kind: 'credito', label: 'Crédito', cents: -target }
  if (role === 'aberta') return { kind: 'ate-agora', label: 'Até agora', cents: target }
  if (role === 'prevista') return { kind: 'previsto', label: 'Previsto até agora', cents: target }
  if (target === 0) return { kind: 'paga', label: 'Paga', cents: 0 }
  if (role === 'fechada') return { kind: 'falta', label: 'Falta pagar', cents: target }
  const next = (inv.rolledToMonth ? all.find((v) => v.closeMonth === inv.rolledToMonth) : undefined) ?? all[index + 1]
  return { kind: 'passou', label: next ? `Passou para a ${invoiceName(next, today)}` : 'Passou para a fatura seguinte', cents: target }
}
