import type { CalendarItem, CardSummary } from '@shared/api'
import type { ISODate } from '@shared/dates'
import { formatBRL } from '@shared/money'
import type { Account, InvoiceView, MonthKey } from '@shared/types'
import { dueText, relativeDay } from '../../dueText'
import { modeWords } from '../recurrence-form/billInfo'

// O que cada item do calendário quer dizer, em palavras: a marca curta da grade, a linha do painel do dia e a
// frase inteira (o nome acessível). Os valores vêm da API como estão; nada é recalculado aqui.

/**
 * O valor de um item, como a API manda: o do lançamento, o da ocorrência prevista e, na fatura, o que pagar
 * por ela. O fechamento não tem valor. (O campo da fatura vai mudar de nome: só esta função lê.)
 */
export function itemCents(i: CalendarItem): number | null {
  switch (i.type) {
    case 'lancamento':
      return i.tx.amountCents
    case 'previsto':
      return i.amountCents
    case 'fatura':
      return i.remainingCents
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
  /** Marca na grade: "Aluguel"; numa fatura ou num fechamento, o nome do cartão (o ícone diz qual dos dois). */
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
  /** Faturas por id (as dos cartões ativos), para saber qual é a aberta e quanto ela tem até agora. */
  invoices: ReadonlyMap<number, InvoiceView>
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

export function describeItem(item: CalendarItem, ctx: ItemContext): ItemText {
  const { today } = ctx
  const cents = itemCents(item)
  const withCents = (title: string, status: string, c: number | null) => join([title, status, c !== null && formatBRL(c)])

  if (item.type === 'lancamento') {
    const { tx } = item
    const title = txName(tx.description, tx.kind)
    const where = tx.cardId !== null ? ctx.cards.get(tx.cardId)?.name : tx.accountId !== null ? ctx.accounts.get(tx.accountId)?.name : null
    const fixed = tx.recurrence ? 'conta fixa' : null
    const income = tx.kind === 'receita'
    let status: string
    let tone: Tone
    if (tx.status === 'pendente') {
      const due = dueText(tx.date, today)
      status = join([income ? 'a receber' : due.text, fixed, where])
      tone = income ? 'receber' : due.overdue ? 'vencido' : 'pagar'
    } else {
      const done = tx.cardId !== null ? 'na fatura' : income ? 'recebida' : tx.kind === 'transferencia' ? 'feita' : 'paga'
      status = join([done, fixed, where])
      tone = 'feito'
    }
    return { key: `t${tx.id}`, short: title, title, status, cents, income, tone, sentence: withCents(title, status, cents) }
  }

  if (item.type === 'previsto') {
    const title = txName(item.description, item.kind)
    const where = item.cardId !== null ? ctx.cards.get(item.cardId)?.name : item.accountId !== null ? ctx.accounts.get(item.accountId)?.name : null
    const status = join(['previsto', where, modeWords(item)])
    return {
      key: `r${item.recurrenceId}-${item.date}`, short: title, title, status, cents, income: item.kind === 'receita', tone: 'previsto',
      sentence: withCents(title, status, cents)
    }
  }

  const title = `Fatura ${item.cardName}`
  const role = invoiceRole(item.invoiceId, item.cardId, ctx)

  if (item.type === 'fechamento') {
    const closed = today >= item.date
    const inv = ctx.invoices.get(item.invoiceId)
    const soFar = closed || !inv ? null
      : role === 'aberta' ? `até agora ${formatBRL(inv.dueCents)}`
        : role === 'prevista' ? `previsto até agora ${formatBRL(Math.max(0, inv.ownRemainingCents))}`
          : null
    const status = join([`${closed ? 'fechou' : 'fecha'} ${relativeDay(item.date, today)}`, soFar])
    return {
      key: `c${item.invoiceId}`, short: item.cardName, title, status, cents: null, income: false,
      tone: 'fecha', sentence: join([title, status])
    }
  }

  if (item.state === 'paga') {
    return { key: `f${item.invoiceId}`, short: item.cardName, title, status: 'paga', cents: null, income: false, tone: 'feito', sentence: join([title, 'paga']) }
  }
  const due = dueText(item.date, today)
  const status = join([due.text, role === 'aberta' ? 'aberta, até agora' : role === 'prevista' ? 'prevista' : null])
  // Sem nada a pagar por ela agora (a aberta sem compras, o resto já vencido na anterior): mais leve, como prevista.
  const tone: Tone = item.state === 'vencida' ? 'vencido' : role === 'prevista' || cents === 0 ? 'previsto' : 'pagar'
  return {
    key: `f${item.invoiceId}`, short: item.cardName, title, status, cents,
    income: false, tone, sentence: withCents(title, status, cents)
  }
}

// ---- o resumo do mês ----

/** No mês `month` (sem os dias de fora dele que a grade mostra). */
export const inMonth = (item: CalendarItem, month: MonthKey): boolean => item.date.slice(0, 7) === month

/**
 * Entra no "a pagar", pela regra do Início (`monthToPayCents`): despesa pendente (não de conta arquivada),
 * despesa prevista em conta e fatura que vence com algo a pagar. Receitas, transferências e cobranças no
 * cartão (já estão na fatura) ficam de fora.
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

/** Entra no "a receber": receita pendente (não de conta arquivada) ou prevista. */
export function isToReceive(item: CalendarItem, archivedAccounts: ReadonlySet<number>): boolean {
  if (item.type === 'lancamento') {
    return item.tx.status === 'pendente' && item.tx.kind === 'receita' && !archivedAccounts.has(item.tx.accountId ?? -1)
  }
  return item.type === 'previsto' && item.kind === 'receita'
}

/** Soma os valores dos itens (cada um entra uma vez: o devido da fatura nunca se repete entre itens). */
export const sumCents = (items: CalendarItem[]): number => items.reduce((n, i) => n + (itemCents(i) ?? 0), 0)

/** O próximo a pagar: o primeiro que já venceu, senão o primeiro de hoje em diante (os itens vêm por data). */
export function nextToPay(items: CalendarItem[], today: ISODate): CalendarItem | null {
  return items.find((i) => i.date < today) ?? items.find((i) => i.date >= today) ?? null
}

/** "Fatura Roxinho vence em 7 dias · R$ 422,30", "Aluguel venceu há 3 dias · R$ 1.200,00". */
export function nextToPayText(item: CalendarItem, today: ISODate): string {
  const subject = item.type === 'lancamento' ? txName(item.tx.description, item.tx.kind)
    : item.type === 'previsto' ? txName(item.description, item.kind)
      : `Fatura ${item.cardName}`
  const cents = itemCents(item)
  return join([`${subject} ${dueText(item.date, today).text}`, cents !== null && formatBRL(cents)])
}
