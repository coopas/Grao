import type { ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { CreditAllocation, InvoiceView, MonthKey } from '@shared/types'
import { invoiceName, invoiceRole, type InvoiceRole } from './invoiceText'

// Extrato de uma fatura montado só com os campos da API: a regra de quem quita o quê (dívida mais antiga
// primeiro, abatimentos em ordem de data) vive no núcleo e chega pronta em `allocations`. Aqui nada é
// recalculado; só se escolhe as palavras.
//
// Sinais: compras (o que aumenta a dívida) sem sinal; abatimentos (estornos e pagamentos) com "−", em
// toda parte. O bloco "Estornos e pagamentos lançados nesta fatura" reparte um total de abatimentos
// (com "−") pelos lugares onde cada parte foi usada: aqui, numa fatura mais antiga, numa seguinte ou
// em nenhuma (crédito).

export interface StatementLine {
  key: string
  label: string
  sub?: string
  cents: number
}

export type ResultKind = 'falta' | 'paga' | 'credito' | 'ate-agora' | 'previsto' | 'passou'

export interface Statement {
  role: InvoiceRole
  /** Compras que contam hoje e os abatimentos que entraram nelas (e, na fechada a pagar, o saldo das anteriores). */
  lines: StatementLine[]
  /** O resultado, igual à soma das linhas. */
  result: { kind: ResultKind; label: string; cents: number; date?: ISODate }
  /** O que foi lançado nesta fatura como abatimento e para onde foi; só quando algo saiu dela ou sobrou. */
  sent: { total: number; lines: StatementLine[] } | null
  /** Compras com data depois de hoje (fora da soma: ainda não contam). */
  laterPurchasesCents: number
  /** Estornos e pagamentos com data depois de hoje (fora da soma: ainda não abatem). */
  laterCreditsCents: number
  /** Na aberta, enquanto a fechada ainda deve: ela é paga à parte (com o atalho para ela). */
  separate: { invoice: InvoiceView; cents: number } | null
}

/** Soma por chave, mantendo a ordem em que cada chave apareceu (a da API: ordem de data). */
function group(list: CreditAllocation[], key: (a: CreditAllocation) => string): { first: CreditAllocation; cents: number }[] {
  const out = new Map<string, { first: CreditAllocation; cents: number }>()
  for (const a of list) {
    const k = key(a)
    const g = out.get(k)
    if (g) g.cents += a.cents
    else out.set(k, { first: a, cents: a.cents })
  }
  return [...out.values()]
}

/** O verbo da sobra que já foi para uma fatura seguinte (no extrato e no modal de pagar). */
const ABATES = 'já abate'

/**
 * Para onde vai um pagamento além do que vence agora, pela mesma regra das faturas (dívida mais antiga
 * primeiro): as faturas depois da aberta, cada uma até o que ela ainda deve, e o resto vira crédito. Em
 * palavras: ", que já abate a fatura de março", " de crédito para as próximas compras", ou a lista
 * (": R$ 200,00 já abate a fatura de fevereiro e R$ 100,00 fica de crédito para as próximas compras").
 */
export function excessWords(extra: number, all: InvoiceView[], openMonth: MonthKey, today: ISODate): string {
  let left = extra
  const parts: { cents: number; text: string }[] = []
  for (const v of [...all].sort((a, b) => (a.closeMonth < b.closeMonth ? -1 : 1))) {
    if (left <= 0) break
    if (v.closeMonth <= openMonth || v.ownRemainingCents <= 0) continue
    const take = Math.min(left, v.ownRemainingCents)
    parts.push({ cents: take, text: `${ABATES} a ${invoiceName(v, today)}` })
    left -= take
  }
  if (parts.length === 0) return ' de crédito para as próximas compras'
  if (left === 0 && parts.length === 1) return `, que ${parts[0].text}`
  if (left > 0) parts.push({ cents: left, text: 'fica de crédito para as próximas compras' })
  return `: ${joinNames(parts.map((p) => `${formatBRL(p.cents)} ${p.text}`))}`
}

const joinNames = (names: string[]) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`

/**
 * As duas contas que cada painel mostra e satisfaz:
 * - compras que contam − abatimentos que entraram nesta fatura = `ownRemainingCents`;
 * - estornos e pagamentos lançados nela = os que saíram dela (inclusive os usados nela) + `unallocatedCents`.
 */
export function invoiceStatement(inv: InvoiceView, all: InvoiceView[], openMonth: MonthKey, today: ISODate): Statement {
  const role = invoiceRole(inv, all, openMonth)
  const byMonth = new Map(all.map((v) => [v.closeMonth, v]))
  const name = (month: MonthKey) => {
    const v = byMonth.get(month)
    return v ? invoiceName(v, today) : 'outra fatura'
  }
  const self = inv.closeMonth

  const lines: StatementLine[] = [{ key: 'compras', label: 'Compras desta fatura', cents: inv.countedPurchasesCents }]
  for (const { first, cents } of group(inv.allocations.filter((a) => a.toMonth === self), (a) => `${a.fromMonth}|${a.kind}`)) {
    const estorno = first.kind === 'estorno'
    if (first.fromMonth === self) {
      lines.push({ key: `aqui-${first.kind}`, label: estorno ? 'Estornos' : 'Pagamentos', cents: -cents })
    } else {
      const newer = first.fromMonth > self
      lines.push({
        key: `de-${first.fromMonth}-${first.kind}`,
        label: estorno ? `Estorno da ${name(first.fromMonth)}` : `Pagamento feito na ${name(first.fromMonth)}`,
        sub: newer ? 'estornos e pagamentos abatem primeiro a fatura mais antiga' : 'sobra que passou do total da fatura de lá',
        cents: -cents
      })
    }
  }

  // Na fechada mais recente, o que falta pagar traz o que ficou das fechadas anteriores.
  if (role === 'fechada') {
    const older = all.filter((v) => v.closeMonth < self && v.ownRemainingCents > 0)
    const carried = older.reduce((n, v) => n + v.ownRemainingCents, 0)
    if (carried > 0) {
      lines.push(
        older.length === 1
          ? { key: 'anteriores', label: `Saldo que veio da ${name(older[0].closeMonth)}`, sub: 'o que faltou pagar dela', cents: carried }
          : {
              key: 'anteriores',
              label: 'Saldo das faturas anteriores',
              sub: `o que faltou pagar das faturas de ${joinNames(older.map((v) => name(v.closeMonth).replace(/^fatura de /, '')))}`,
              cents: carried
            }
      )
    }
  }

  // Para onde foi o que foi lançado aqui.
  const outs = inv.allocations.filter((a) => a.fromMonth === self)
  const leftHere = outs.some((a) => a.toMonth !== self) || inv.unallocatedCents > 0
  const sentLines: StatementLine[] = []
  for (const { first, cents } of group(outs, (a) => (a.toMonth === self ? 'aqui' : `${a.toMonth}|${a.kind}`))) {
    if (first.toMonth === self) {
      sentLines.push({ key: 'usado-aqui', label: 'Usados nesta fatura', cents: -cents })
    } else if (first.toMonth < self) {
      sentLines.push({
        key: `para-${first.toMonth}-${first.kind}`,
        label: `${first.kind === 'estorno' ? 'Estorno' : 'Pagamento'} que abateu a ${name(first.toMonth)}`,
        sub: 'estornos e pagamentos abatem primeiro a fatura mais antiga',
        cents: -cents
      })
    } else {
      const future = invoiceRole(byMonth.get(first.toMonth) ?? inv, all, openMonth) === 'prevista'
      sentLines.push({
        key: `para-${first.toMonth}-${first.kind}`,
        label: `Sobra que ${future ? ABATES : 'abateu'} a ${name(first.toMonth)}`,
        sub: 'o pagamento passou das compras que já contam nesta fatura',
        cents: -cents
      })
    }
  }
  if (inv.unallocatedCents > 0) {
    sentLines.push({ key: 'credito', label: 'Crédito para as próximas compras', sub: 'ainda não abateu nada', cents: -inv.unallocatedCents })
  }
  const recorded = inv.creditsCents + inv.paymentsCents
  const sent = leftHere ? { total: -recorded, lines: sentLines } : null

  const latest = all.find((v) => invoiceRole(v, all, openMonth) === 'fechada')
  const separate = role === 'aberta' && latest && latest.dueCents > 0 ? { invoice: latest, cents: latest.dueCents } : null

  return {
    role, lines, sent, separate,
    laterPurchasesCents: inv.laterPurchasesCents,
    laterCreditsCents: inv.laterCreditsCents,
    result: resultOf(role, inv, all, today, lines.reduce((n, l) => n + l.cents, 0))
  }
}

function resultOf(role: InvoiceRole, inv: InvoiceView, all: InvoiceView[], today: ISODate, sum: number): Statement['result'] {
  // Aberta só com crédito (nada a pagar, sem compras que contam): o crédito, não "Até agora R$ 0,00".
  if (role === 'aberta' && inv.dueCents === 0 && inv.countedPurchasesCents === 0 && inv.unallocatedCents > 0) {
    return { kind: 'credito', label: 'Crédito', cents: inv.unallocatedCents }
  }
  if (role === 'aberta') return { kind: 'ate-agora', label: 'Até agora', cents: inv.dueCents }
  if (role === 'prevista') return { kind: 'previsto', label: 'Previsto até agora', cents: inv.ownRemainingCents }
  // A fechada a pagar que ainda deve (o saldo das anteriores) diz quanto falta, mesmo com as compras dela cobertas.
  if (role === 'fechada' && inv.dueCents > 0) return { kind: 'falta', label: 'Falta pagar', cents: inv.dueCents }
  // Fechadas: "Paga em" pela data em que as compras dela ficaram cobertas (mesmo com o resto passado adiante).
  if (inv.settledOn) return { kind: 'paga', label: 'Paga', cents: 0, date: inv.settledOn }
  if (role === 'antiga' && inv.ownRemainingCents > 0) {
    const next = (inv.rolledToMonth ? all.find((v) => v.closeMonth === inv.rolledToMonth) : undefined) ??
      all.find((v) => v.closeMonth > inv.closeMonth)
    return {
      kind: 'passou',
      label: next ? `Passou para a ${invoiceName(next, today)}` : 'Passou para a fatura seguinte',
      cents: inv.ownRemainingCents
    }
  }
  if (inv.countedPurchasesCents === 0 && inv.unallocatedCents > 0) {
    return { kind: 'credito', label: 'Crédito', cents: inv.unallocatedCents }
  }
  return { kind: 'paga', label: 'Paga', cents: Math.max(0, sum) }
}
