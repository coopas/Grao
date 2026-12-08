import { localDate, type ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { Invoice, InvoiceState, InvoiceView, MonthKey } from '@shared/types'

const MONTH_LONG = new Intl.DateTimeFormat('pt-BR', { month: 'long' })

/** Nome da fatura pelo mês do vencimento: "Fatura de janeiro" (com o ano se não for o ano de `today`). */
export function invoiceTitle(inv: Pick<Invoice, 'dueDate'>, today: ISODate): string {
  const month = MONTH_LONG.format(localDate(inv.dueDate))
  const year = inv.dueDate.slice(0, 4)
  return year === today.slice(0, 4) ? `Fatura de ${month}` : `Fatura de ${month} de ${year}`
}

export const STATE_TEXT: Record<InvoiceState, string> = {
  aberta: 'Aberta',
  fechada: 'Fechada',
  paga: 'Paga',
  vencida: 'Vencida'
}

/** Dias de `from` até `to` (negativo se `to` vem antes). */
export function daysBetween(from: ISODate, to: ISODate): number {
  const utc = (d: ISODate) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))
  return Math.round((utc(to) - utc(from)) / 86_400_000)
}

/** "vence hoje", "vence em 3 dias", "vencida há 3 dias"… */
export function dueWords(dueDate: ISODate, today: ISODate): string {
  const days = daysBetween(today, dueDate)
  if (days === 0) return 'vence hoje'
  if (days === 1) return 'vence amanhã'
  if (days > 1) return `vence em ${days} dias`
  if (days === -1) return 'vencida desde ontem'
  return `vencida há ${-days} dias`
}

/** Dia do mês de uma data, sem zero à esquerda. */
export const dayOf = (d: ISODate): number => Number(d.slice(8, 10))

const DAY_MONTH = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long' })

/** "3 de dezembro" */
export const dayMonth = (d: ISODate): string => DAY_MONTH.format(localDate(d))

/** "fechou em 3 de dezembro · vence em 15 de dezembro" (no passado quando a data já chegou). */
export function invoiceDates(inv: Pick<Invoice, 'closingDate' | 'dueDate'>, today: ISODate): string {
  const closing = `${today >= inv.closingDate ? 'fechou' : 'fecha'} em ${dayMonth(inv.closingDate)}`
  const due =
    inv.dueDate === today ? 'vence hoje' : `${today > inv.dueDate ? 'venceu' : 'vence'} em ${dayMonth(inv.dueDate)}`
  return `${closing} · ${due}`
}

const MONTH_ABBR = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

/** Mês do vencimento abreviado ("jan"), para a faixa de faturas. */
export const dueMonthAbbr = (inv: Pick<Invoice, 'dueDate'>): string => MONTH_ABBR[Number(inv.dueDate.slice(5, 7)) - 1]

/** "fatura de janeiro" (o título em minúscula, para o meio de uma frase). */
export const invoiceName = (inv: Pick<Invoice, 'dueDate'>, today: ISODate): string =>
  invoiceTitle(inv, today).replace(/^Fatura/, 'fatura')

/**
 * Papel de cada fatura na tela: a aberta de hoje, a fechada mais recente (a única que pode estar a pagar),
 * as fechadas mais antigas e as futuras ("previstas", com parcelas).
 */
export type InvoiceRole = 'antiga' | 'fechada' | 'aberta' | 'prevista'

export function invoiceRole(inv: InvoiceView, all: InvoiceView[], openMonth: MonthKey): InvoiceRole {
  if (inv.closeMonth > openMonth) return 'prevista'
  if (inv.closeMonth === openMonth) return 'aberta'
  const latestClosed = all.filter((v) => v.closeMonth < openMonth).reduce<InvoiceView | null>(
    (best, v) => (!best || v.closeMonth > best.closeMonth ? v : best),
    null
  )
  return latestClosed?.id === inv.id ? 'fechada' : 'antiga'
}

/** Faturas que se pagam desta tela: a fechada mais recente enquanto deve e a aberta. */
export function payableInvoices(all: InvoiceView[], openMonth: MonthKey): InvoiceView[] {
  return all.filter((v) => {
    const role = invoiceRole(v, all, openMonth)
    return role === 'aberta' || (role === 'fechada' && v.dueCents > 0)
  })
}

/** Uma linha do extrato da fatura; `cents` já com o sinal com que entra na soma. */
export interface StatementLine {
  key: 'compras' | 'estornos' | 'anterior' | 'pagamentos' | 'seguinte' | 'outra' | 'depois'
  label: string
  sub?: string
  cents: number
}

export type ResultKind = 'falta' | 'paga' | 'nada' | 'credito' | 'levado' | 'previsto'

export interface Statement {
  lines: StatementLine[]
  /** A linha em negrito, igual à soma das linhas; é o número em destaque. */
  result: { kind: ResultKind; label: string; cents: number }
  /** Frases curtas e quietas abaixo do extrato. */
  notes: string[]
}

/**
 * Extrato de uma fatura, com linhas que somam à vista até o resultado: compras desta fatura, estornos,
 * saldo anterior (só quando ≠ 0, com o mês de onde veio), pagamentos e, quando parte do saldo é paga em
 * outra fatura, a linha que tira essa parte. Nunca soma `remainingCents` de faturas diferentes.
 */
export function invoiceStatement(inv: InvoiceView, all: InvoiceView[], openMonth: MonthKey, today: ISODate): Statement {
  const role = invoiceRole(inv, all, openMonth)
  const index = all.findIndex((v) => v.id === inv.id)
  const before = index > 0 ? all[index - 1] : undefined
  const lines: StatementLine[] = [{ key: 'compras', label: 'Compras desta fatura', cents: inv.purchasesCents }]
  if (inv.creditsCents !== 0) lines.push({ key: 'estornos', label: 'Estornos e créditos', cents: -inv.creditsCents })
  const notes: string[] = []

  if (role === 'prevista') {
    if (inv.paymentsCents !== 0) lines.push({ key: 'pagamentos', label: 'Pagamentos adiantados', cents: -inv.paymentsCents })
    const cents = inv.purchasesCents - inv.creditsCents - inv.paymentsCents
    if (inv.previousCents > 0 && before) notes.push(`Mais o que ficar sem pagar da ${invoiceName(before, today)}.`)
    return {
      lines, notes,
      result: cents < 0
        ? { kind: 'credito', label: 'Crédito', cents: -cents }
        : { kind: 'previsto', label: 'Previsto até agora', cents }
    }
  }

  if (inv.previousCents !== 0) {
    lines.push({
      key: 'anterior',
      label: inv.previousCents > 0 ? 'Saldo anterior' : 'Crédito anterior',
      sub: before ? `da ${invoiceName(before, today)}` : undefined,
      cents: inv.previousCents
    })
  }
  lines.push({ key: 'pagamentos', label: 'Pagamentos', cents: -inv.paymentsCents })

  const remaining = inv.remainingCents
  const credit = { kind: 'credito' as const, label: 'Crédito', cents: -remaining }

  // Uma fechada cujo resto já vive na seguinte (`rolledOver`) lê como as antigas, mesmo se for a mais recente.
  if (role === 'antiga' || inv.rolledOver) {
    if (remaining < 0) return { lines, notes, result: credit }
    if (remaining === 0) return { lines, notes, result: { kind: 'paga', label: 'Paga', cents: 0 } }
    const target = inv.rolledToMonth ? all.find((v) => v.closeMonth === inv.rolledToMonth) : all[index + 1]
    const where = target ? invoiceName(target, today) : 'fatura seguinte'
    notes.push(`Saldo de ${formatBRL(remaining)} levado para a ${where}.`)
    return { lines, notes, result: { kind: 'levado', label: 'Levado adiante', cents: remaining } }
  }

  const due = inv.dueCents

  if (role === 'fechada') {
    if (remaining < 0) return { lines, notes, result: credit }
    if (remaining > due) {
      const next = all[index + 1]
      lines.push({ key: 'seguinte', label: 'Abatido na fatura seguinte', sub: next ? `pagamento ou estorno lançado na ${invoiceName(next, today)}` : undefined, cents: due - remaining })
    }
    if (due > 0) return { lines, notes, result: { kind: 'falta', label: 'Falta pagar', cents: due } }
    if (remaining > 0) notes.push('Quitada com um pagamento ou estorno lançado na fatura seguinte.')
    return { lines, notes, result: { kind: 'paga', label: 'Paga', cents: 0 } }
  }

  // Aberta: o saldo anterior que ainda vence na fechada se paga lá; o resto é desta fatura.
  if (remaining < 0) return { lines, notes, result: credit }
  const latest = all.find((v) => invoiceRole(v, all, openMonth) === 'fechada')
  const dueLatest = latest ? Math.min(remaining, latest.dueCents) : 0
  if (latest && dueLatest > 0) {
    lines.push({ key: 'outra', label: `Fica na ${invoiceName(latest, today)}`, sub: `paga-se lá; ${dueWords(latest.dueDate, today)}`, cents: -dueLatest })
  }
  const rest = remaining - dueLatest - due
  if (rest !== 0) {
    lines.push({ key: 'depois', label: 'Não vence agora', sub: 'compras com data futura ou abatimentos em faturas seguintes', cents: -rest })
  }
  if (due > 0) return { lines, notes, result: { kind: 'falta', label: 'Falta pagar', cents: due } }
  return { lines, notes, result: { kind: 'nada', label: 'Nada a pagar', cents: 0 } }
}
