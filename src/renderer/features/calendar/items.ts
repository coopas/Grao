import type { CalendarEntry, CalendarItem, CardSummary, ClosingItem, DayItem } from '@shared/api'
import type { ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { Account, InvoiceView, MonthKey } from '@shared/types'
import { dueText, relativeDay } from '../../dueText'
import { modeWords } from '../recurrence-form/billInfo'
import { termWords, type TermLookup } from '../recurrence-form/term'
import { dayMonth } from '../../dateWords'

// O que cada item do calendário quer dizer, em palavras: a marca curta da grade, a linha do painel do dia e a
// frase inteira (o nome acessível). Os valores vêm da API como estão; nada é recalculado aqui.

/**
 * O valor de um item, como a API manda (`amountCents`): o do lançamento, o da ocorrência prevista e, na
 * fatura, o que pagar por ela. O fechamento não é conta a pagar: não tem valor aqui (o "até agora" dele é
 * `soFarCents`). Só esta função lê o valor de um item.
 */
export function itemCents(i: CalendarItem): number | null {
  switch (i.type) {
    case 'lancamento':
    case 'previsto':
    case 'fatura':
      return i.amountCents
    case 'fechamento':
      return null
  }
}

/**
 * Tom da marca: a pagar, vencido (a pagar depois do dia), a receber, previsto (ainda não aconteceu), feito
 * (pago, recebido, fatura paga) e fechamento de fatura.
 */
export type Tone = 'pagar' | 'vencido' | 'receber' | 'previsto' | 'feito' | 'fecha'

export interface ItemText {
  key: string
  /** Marca na grade: "Aluguel"; numa fatura, o nome do cartão (o ícone do cartão diz o que é). */
  short: string
  /** Título no painel: "Fatura Roxinho", "Aluguel". */
  title: string
  /** O que é, sem o valor: "venceu há 3 dias · Nubank", "previsto · Roxinho · entra na fatura". */
  status: string
  /** Valor da coluna (o fechamento e a fatura paga não têm). */
  cents: number | null
  income: boolean
  tone: Tone
  /** Tudo junto, com o valor: o nome acessível da marca e da linha. */
  sentence: string
}

export interface ItemContext {
  today: ISODate
  accounts: ReadonlyMap<number, Pick<Account, 'name'>>
  cards: ReadonlyMap<number, Pick<CardSummary, 'name' | 'position'>>
  /** Faturas por id (as dos cartões ativos), para saber qual é a aberta e qual é futura. */
  invoices: ReadonlyMap<number, InvoiceView>
  /** Conta fixa com fim: qual cobrança é ("2 de 3"). Sem ela, nada. */
  term?: TermLookup
}

/** "2 de 3" de uma cobrança de conta fixa com fim; `null` nas outras. */
export function termMark(recurrenceId: number, date: ISODate, ctx: Pick<ItemContext, 'term'>): string | null {
  const t = ctx.term?.(recurrenceId, date)
  return t ? termWords(t) : null
}

const join = (parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ')

/** O papel da fatura hoje: fechada (a pagar ou já paga), a aberta ou uma futura. */
function invoiceRole(invoiceId: number, cardId: number, ctx: ItemContext): 'fechada' | 'aberta' | 'prevista' | null {
  const inv = ctx.invoices.get(invoiceId)
  const card = ctx.cards.get(cardId)
  if (!inv || !card) return null
  const open = card.position.openMonth
  return inv.closeMonth > open ? 'prevista' : inv.closeMonth === open ? 'aberta' : 'fechada'
}

function txName(description: string, kind: string): string {
  return description || (kind === 'transferencia' ? 'Transferência' : kind === 'receita' ? 'Receita' : 'Despesa')
}

/**
 * Uma cobrança de conta fixa paga antes do dia: o item do lançamento vem na data do pagamento; no dia da
 * ocorrência ele aparece de novo como "paga em …" (`date` = a ocorrência, diferente de `tx.date`).
 */
export const paidEarly = (item: CalendarItem): boolean => item.type === 'lancamento' && item.date !== item.tx.date

/**
 * Um lançamento pago no próprio dia (cobrança de conta fixa): já está no total do dia e na lista "O que
 * aconteceu neste dia"; não vira marca nem linha à parte.
 */
export const inDayTotal = (item: CalendarItem): boolean =>
  item.type === 'lancamento' && item.tx.status === 'pago' && !paidEarly(item)

export function describeItem(item: CalendarItem, ctx: ItemContext): ItemText {
  const { today } = ctx
  const cents = itemCents(item)
  const withCents = (title: string, status: string, c: number | null) => join([title, status, c !== null && formatBRL(c)])

  if (item.type === 'lancamento') {
    const { tx } = item
    const title = txName(tx.description, tx.kind)
    const where = tx.cardId !== null ? ctx.cards.get(tx.cardId)?.name : tx.accountId !== null ? ctx.accounts.get(tx.accountId)?.name : null
    const fixed = tx.recurrence ? join(['conta fixa', termMark(tx.recurrence.id, tx.recurrence.date, ctx)]) : null
    const income = tx.kind === 'receita'
    let status: string
    let tone: Tone
    if (tx.status === 'pendente') {
      const due = dueText(tx.date, today)
      status = join([income ? 'a receber' : due.text, fixed, where])
      tone = income ? 'receber' : due.overdue ? 'vencido' : 'pagar'
    } else {
      const done = tx.cardId !== null ? 'na fatura' : income ? 'recebida' : tx.kind === 'transferencia' ? 'feita' : 'paga'
      status = join([paidEarly(item) ? `${done} em ${dayMonth(tx.date)}` : done, fixed, where])
      tone = 'feito'
    }
    const key = paidEarly(item) ? `t${tx.id}-${item.date}` : `t${tx.id}`
    return { key, short: title, title, status, cents, income, tone, sentence: withCents(title, status, cents) }
  }

  if (item.type === 'previsto') {
    const title = txName(item.description, item.kind)
    const where = item.cardId !== null ? ctx.cards.get(item.cardId)?.name : item.accountId !== null ? ctx.accounts.get(item.accountId)?.name : null
    const status = join(['previsto', where, modeWords(item), termMark(item.recurrenceId, item.date, ctx)])
    return {
      key: `r${item.recurrenceId}-${item.date}`, short: title, title, status, cents, income: item.kind === 'receita', tone: 'previsto',
      sentence: withCents(title, status, cents)
    }
  }

  const title = `Fatura ${item.cardName}`

  if (item.type === 'fechamento') {
    const status = closingStatus(item, today)
    return { key: `c${item.invoiceId}`, short: item.cardName, title, status, cents: null, income: false, tone: 'fecha', sentence: join([title, status]) }
  }

  if (item.state === 'paga') {
    return { key: `f${item.invoiceId}`, short: item.cardName, title, status: 'paga', cents: null, income: false, tone: 'feito', sentence: join([title, 'paga']) }
  }
  const role = invoiceRole(item.invoiceId, item.cardId, ctx)
  const due = dueText(item.date, today)
  const status = join([due.text, role === 'aberta' ? 'aberta, até agora' : role === 'prevista' ? 'prevista' : null])
  // Sem nada a pagar por ela agora (a aberta sem compras, o resto já vencido na anterior): mais leve, como prevista.
  const tone: Tone = item.state === 'vencida' ? 'vencido' : role === 'prevista' || cents === 0 ? 'previsto' : 'pagar'
  return {
    key: `f${item.invoiceId}`, short: item.cardName, title, status, cents,
    income: false, tone, sentence: withCents(title, status, cents)
  }
}

/** "fecha em 19 dias · até agora R$ 289,90 — ainda não é para pagar", ou "fechou há 5 dias". */
function closingStatus(item: ClosingItem, today: ISODate): string {
  const closed = today >= item.date
  const when = `${closed ? 'fechou' : 'fecha'} ${relativeDay(item.date, today)}`
  if (closed || item.soFarCents == null) return when
  return `${when} · até agora ${formatBRL(item.soFarCents)} — ainda não é para pagar`
}

// ---- o total do dia ----

/**
 * "Gastos do dia · R$ 356,80 · recebido R$ 6.200,00" (o total da API, nunca uma soma feita aqui). Num dia em
 * que os estornos no cartão passam das compras, o gasto fica abaixo de zero: "Estornos do dia + R$ 40,00".
 */
export function dayTotalSentence(day: DayItem): string {
  return join([
    day.spentCents > 0 && `Gastos do dia ${formatBRL(day.spentCents)}`,
    day.spentCents < 0 && `Estornos do dia ${formatBRL(-day.spentCents, { sign: true })}`,
    day.receivedCents > 0 && `${day.spentCents !== 0 ? 'recebido' : 'Recebido no dia'} ${formatBRL(day.receivedCents)}`
  ])
}

// ---- o resumo do mês ----

/** No mês `month` (sem os dias de fora dele que a grade mostra). */
export const inMonth = (item: CalendarEntry, month: MonthKey): boolean => item.date.slice(0, 7) === month

/**
 * Entra no "a pagar", pela regra do Início: despesa pendente (não de conta arquivada), despesa prevista em
 * conta e fatura que vence com algo a pagar. Só para escolher o próximo vencimento: os números do resumo
 * vêm da API (`monthToPayCents`) ou de `calendarMonthTotals`.
 */
export function isToPay(item: CalendarItem, archivedAccounts: ReadonlySet<number>): boolean {
  switch (item.type) {
    case 'lancamento':
      return item.tx.status === 'pendente' && item.tx.kind === 'despesa' && !archivedAccounts.has(item.tx.accountId ?? -1)
    case 'previsto':
      return item.kind === 'despesa' && item.cardId === null
    case 'fatura':
      return item.state !== 'paga' && (itemCents(item) ?? 0) > 0
    case 'fechamento':
      return false
  }
}

/** O próximo a pagar: o primeiro que já venceu, senão o primeiro de hoje em diante (os itens vêm por data). */
export function nextToPay(items: CalendarItem[], today: ISODate): CalendarItem | null {
  return items.find((i) => i.date < today) ?? items.find((i) => i.date >= today) ?? null
}

const MONTH_LONG = new Intl.DateTimeFormat('pt-BR', { month: 'long' })

/**
 * "Fatura Roxinho vence em 7 dias · R$ 422,30"; fora do mês mostrado, com o mês dele: "Internet de novembro
 * venceu há 32 dias · R$ 99,90".
 */
export function nextToPayText(item: CalendarItem, today: ISODate, shownMonth: MonthKey): string {
  const subject = item.type === 'lancamento' ? txName(item.tx.description, item.tx.kind)
    : item.type === 'previsto' ? txName(item.description, item.kind)
      : `Fatura ${item.cardName}`
  const month = item.date.slice(0, 7)
  const of = month === shownMonth ? '' : ` de ${MONTH_LONG.format(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1))}${month.slice(0, 4) === today.slice(0, 4) ? '' : ` de ${month.slice(0, 4)}`}`
  const cents = itemCents(item)
  return join([`${subject}${of} ${dueText(item.date, today).text}`, cents !== null && formatBRL(cents)])
}
