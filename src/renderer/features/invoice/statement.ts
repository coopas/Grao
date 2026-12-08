import type { ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { CreditAllocation, InvoiceView, MonthKey } from '@shared/types'
import type { PaymentPreview } from '@shared/api'
import { addMonthsToKey } from '@core/cycle'
import { monthWords } from '../agenda/monthWords'
import { dayMonth } from '../../dateWords'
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

/** O verbo da sobra que já foi para uma fatura seguinte (no extrato). */
const ABATES = 'já abate'

/**
 * Em palavras, para onde vai um pagamento além da fatura que se está pagando, a partir de `cards.previewPayment`
 * (a regra das faturas roda no núcleo; aqui só se escolhem as palavras): o que ele quita antes numa fatura mais
 * antiga, as compras da aberta, as parcelas das faturas seguintes (meses seguidos juntos: "de fevereiro a maio
 * de 2027") e o crédito que sobra. Null quando ele só abate a própria fatura.
 */
export function paymentWords(preview: PaymentPreview, paidMonth: MonthKey, openMonth: MonthKey, all: InvoiceView[], today: ISODate): string | null {
  const byMonth = new Map(all.map((v) => [v.closeMonth, v]))
  const name = (month: MonthKey) => {
    const v = byMonth.get(month)
    return v ? invoiceName(v, today) : 'outra fatura'
  }
  const dueMonth = (month: MonthKey) => (byMonth.get(month)?.dueDate ?? `${month}-01`).slice(0, 7)
  const sentences: string[] = []
  const older = preview.movements.filter((m) => m.toMonth < paidMonth)
  if (older.length) sentences.push(`Primeiro quita ${joinNames(older.map((m) => `${formatBRL(m.cents)} da ${name(m.toMonth)}`))}.`)

  const parts: string[] = []
  for (const m of preview.movements.filter((x) => x.toMonth > paidMonth && x.toMonth <= openMonth)) {
    parts.push(`${formatBRL(m.cents)} abate também as compras da ${name(m.toMonth)}`)
  }
  // As seguintes, em grupos de meses seguidos.
  const later = preview.movements.filter((m) => m.toMonth > paidMonth && m.toMonth > openMonth)
  const runs: { first: MonthKey; last: MonthKey; cents: number }[] = []
  for (const m of later) {
    const run = runs[runs.length - 1]
    if (run && addMonthsToKey(run.last, 1) === m.toMonth) (run.last = m.toMonth), (run.cents += m.cents)
    else runs.push({ first: m.toMonth, last: m.toMonth, cents: m.cents })
  }
  for (const r of runs) {
    const [a, b] = [dueMonth(r.first), dueMonth(r.last)]
    const span = a === b ? monthWords(a, today) : a.slice(0, 4) === b.slice(0, 4) ? `${monthWords(a, `${a.slice(0, 4)}-01-01`)} a ${monthWords(b, today)}` : `${monthWords(a, today)} a ${monthWords(b, today)}`
    parts.push(`${formatBRL(r.cents)} abate as parcelas de ${span}`)
  }
  if (preview.unallocatedCents > 0) parts.push(`${formatBRL(preview.unallocatedCents)} fica de crédito para as próximas compras`)
  if (parts.length) sentences.push(`${joinNames(parts)}.`)
  return sentences.length ? sentences.join(' ') : null
}

/**
 * O saldo das fechadas anteriores que a fechada a pagar carrega, quando o vencimento de alguma delas já passou:
 * esse dinheiro está em atraso (a fatura de agora segue "fechada" ou "vencida" pela própria data). `dueDate`: o
 * vencimento mais antigo que passou. Null se não há saldo carregado em atraso.
 */
export function carriedOverdue(due: InvoiceView, all: InvoiceView[], today: ISODate): { cents: number; dueDate: ISODate } | null {
  const older = all.filter((v) => v.closeMonth < due.closeMonth && v.ownRemainingCents > 0)
  const late = older.filter((v) => v.dueDate < today)
  if (late.length === 0) return null
  return { cents: older.reduce((n, v) => n + v.ownRemainingCents, 0), dueDate: late[0].dueDate }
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
        sub: newer
          ? 'estornos e pagamentos abatem primeiro a fatura mais antiga'
          : `o ${estorno ? 'estorno' : 'pagamento'} passou das compras que já contavam na ${name(first.fromMonth)}`,
        cents: -cents
      })
    }
  }

  // Na fechada mais recente, o que falta pagar traz o que ficou das fechadas anteriores ("em atraso" quando o
  // vencimento delas já passou; só a fechada mais recente é "vencida").
  if (role === 'fechada') {
    const older = all.filter((v) => v.closeMonth < self && v.ownRemainingCents > 0)
    const carried = older.reduce((n, v) => n + v.ownRemainingCents, 0)
    const late = carriedOverdue(inv, all, today)
    if (carried > 0) {
      const lateSub = late ? ` · venceu em ${dayMonth(late.dueDate)}` : ''
      lines.push(
        older.length === 1
          ? {
              key: 'anteriores', label: `Saldo ${late ? 'em atraso' : 'que veio'} da ${name(older[0].closeMonth)}`,
              sub: `o que faltou pagar dela${lateSub}`, cents: carried
            }
          : {
              key: 'anteriores',
              label: late ? 'Saldo em atraso das faturas anteriores' : 'Saldo das faturas anteriores',
              sub: `o que faltou pagar das faturas de ${joinNames(older.map((v) => name(v.closeMonth).replace(/^fatura de /, '')))}${lateSub}`,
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
        sub: `o ${first.kind} passou das compras que já contam nesta fatura`,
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
  // Com crédito e nada a pagar: o crédito, nunca "Até agora R$ 0,00" nem "Paga" (sem compras que contam; na
  // aberta, também com as compras já cobertas).
  const onlyCredit = inv.dueCents === 0 && inv.unallocatedCents > 0 && (inv.countedPurchasesCents === 0 || role === 'aberta')
  if (onlyCredit && role !== 'prevista') return { kind: 'credito', label: 'Crédito', cents: inv.unallocatedCents }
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
  return { kind: 'paga', label: 'Paga', cents: Math.max(0, sum) }
}
