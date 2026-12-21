import { MAX_CENTS } from './money'
import { addDays, isTxDate, type ISODate } from './dates'
import { INSTALLMENTS_MAX, RECURRENCE_BACKFILL_DAYS, RECURRENCE_EVERY_MAX } from './limits'
import { ART_KEYS } from './art-manifest'
import { BANK_IDS } from './banks'
import type {
  Account, AccountType, Card, CardInput, Category, CategoryKind, Invoice, MonthKey, PaymentInput, Recurrence, RecurrenceInput,
  RecurrenceUnit, Transaction, TransactionInput
} from './types'

export type TxError = 'valor' | 'data' | 'conta' | 'destino' | 'categoria' | 'descricao' | 'cartao' | 'fatura' | 'parcelas'
export type PaymentError = 'valor' | 'data' | 'conta' | 'cartao' | 'fatura'
export type AccountError = 'nome' | 'tipo' | 'saldo' | 'banco'
export type CategoryError = 'nome' | 'pai'
export type CardError = 'nome' | 'limite' | 'fechamento' | 'vencimento' | 'conta' | 'arte'
export type RecurrenceError =
  | 'nome' | 'valor' | 'conta' | 'cartao' | 'destino' | 'categoria' | 'frequencia' | 'inicio' | 'fim'
  | 'valor-data'      // valor novo com data que não é depois da última cobrança já feita
  | 'frequencia-paga' // frequência mudada com uma ocorrência futura já paga antes do dia
  | 'reparo'          // reparar uma recorrência que não pede atenção

export const RECURRENCE_UNITS: readonly RecurrenceUnit[] = ['dia', 'semana', 'mes', 'ano']
export const ACCOUNT_TYPES: readonly AccountType[] = ['corrente', 'poupanca', 'dinheiro', 'carteira', 'investimento']
export const CATEGORY_KINDS: readonly CategoryKind[] = ['despesa', 'receita']
export const NAME_MAX = 60
export const DESCRIPTION_MAX = 140
/** Artes que um cartão pode usar: as dos tipos de conta. */
export const CARD_ART_KEYS: readonly string[] = ART_KEYS.filter((k) => k.startsWith('contas/'))

/** A arte de um cartão: uma de `CARD_ART_KEYS` ou o logo de um banco da lista (`bancos/<id>`). */
export function isCardArt(key: string): boolean {
  return CARD_ART_KEYS.includes(key) || (key.startsWith('bancos/') && BANK_IDS.has(key.slice('bancos/'.length)))
}

/** Erro de validação com a lista de códigos que o motivaram. */
export class ValidationError<C extends string = string> extends Error {
  constructor(public codes: C[]) {
    super(`Dados inválidos: ${codes.join(', ')}`)
    this.name = 'ValidationError'
  }
}

/** 'valor-data' com a primeira data aceita para um valor novo (a mensagem diz "a partir de ..."). */
export class AmountDateError extends ValidationError<RecurrenceError> {
  constructor(public firstAllowed: ISODate, others: RecurrenceError[] = []) {
    super(['valor-data', ...others])
  }
}

const isName = (v: unknown): boolean => typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= NAME_MAX
const isDay = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 31

/** 'AAAA-MM' de um mês real, na faixa de datas dos lançamentos. */
export function isMonthKey(v: unknown): v is MonthKey {
  return typeof v === 'string' && /^\d{4}-\d{2}$/.test(v) && isTxDate(`${v}-01`)
}

export function validateTransaction(
  i: TransactionInput,
  ctx: { accounts: Account[]; categories: Category[]; cards: Card[]; stored?: Transaction }
): TxError[] {
  const errors: TxError[] = []
  const push = (e: TxError) => { if (!errors.includes(e)) errors.push(e) }
  if (!Number.isInteger(i.amountCents) || i.amountCents < 1 || i.amountCents > MAX_CENTS) push('valor')
  if (typeof i.date !== 'string' || !isTxDate(i.date)) push('data')
  if (typeof i.description !== 'string' || i.description.trim().length > DESCRIPTION_MAX) push('descricao')

  // Na edição, uma referência arquivada é aceita se for a mesma que já está gravada no lançamento.
  const { stored } = ctx
  const usable = (id: unknown, kept: number | null | undefined) =>
    ctx.accounts.find((a) => a.id === id && (!a.archived || (stored !== undefined && id === kept)))
  const usableCard = (id: unknown) =>
    ctx.cards.find((c) => c.id === id && (!c.archived || (stored !== undefined && id === stored.cardId)))
  const onCard = i.kind !== 'transferencia' && i.cardId != null

  if (i.kind === 'transferencia') {
    // Transferência sai sempre de uma conta (o pagamento de fatura tem caminho próprio).
    if (i.cardId != null || i.accountId == null || !usable(i.accountId, stored?.accountId)) push('conta')
    if (i.destAccountId == null || !usable(i.destAccountId, stored?.destAccountId) || i.destAccountId === i.accountId) push('destino')
    if (i.categoryId != null) push('categoria')
  } else {
    // Exatamente um: conta OU cartão.
    if ((i.accountId == null) === (i.cardId == null)) push('conta')
    else if (i.accountId != null && !usable(i.accountId, stored?.accountId)) push('conta')
    else if (onCard) {
      if (!usableCard(i.cardId)) push('cartao')
      if (i.status !== 'pago') push('cartao') // no cartão o lançamento mexe na fatura, nunca fica pendente
    }
    if (i.destAccountId != null) push('destino')
    const cat = i.categoryId == null ? undefined : ctx.categories.find((c) => c.id === i.categoryId)
    const kept = stored !== undefined && cat !== undefined && cat.id === stored.categoryId
    // Estorno no cartão abate o gasto: leva uma categoria de despesa (um gravado com a de receita continua valendo).
    const refund = onCard && i.kind === 'receita'
    if (!cat || (cat.archived && !kept) || (cat.kind !== (refund ? 'despesa' : i.kind) && !(refund && kept))) push('categoria')
  }

  if (i.installments !== undefined && i.installments !== null) {
    const n = i.installments
    if (!Number.isInteger(n) || n < 1 || n > INSTALLMENTS_MAX) push('parcelas')
    else if (n > 1 && (i.kind !== 'despesa' || !onCard || i.accountId != null || stored !== undefined || !(i.amountCents >= n))) push('parcelas')
  }
  // A fatura escolhida tem de ser vizinha da regra: isso o repositório confere, porque conhece as faturas.
  if (i.invoiceMonth !== undefined && i.invoiceMonth !== null) {
    if (!onCard || !isMonthKey(i.invoiceMonth)) push('fatura')
  }
  return errors
}

/** Cartão existente (arquivado aceito: ainda se paga o que ficou), fatura desse cartão, conta ativa, valor e data até hoje. */
export function validatePayment(
  p: PaymentInput, ctx: { accounts: Account[]; cards: Card[]; invoices: Invoice[]; today: ISODate }
): PaymentError[] {
  const errors: PaymentError[] = []
  if (!Number.isInteger(p.amountCents) || p.amountCents < 1 || p.amountCents > MAX_CENTS) errors.push('valor')
  if (typeof p.date !== 'string' || !isTxDate(p.date) || p.date > ctx.today) errors.push('data')
  if (!ctx.accounts.some((a) => a.id === p.accountId && !a.archived)) errors.push('conta')
  if (!ctx.cards.some((c) => c.id === p.cardId)) errors.push('cartao')
  if (!ctx.invoices.some((i) => i.id === p.invoiceId && i.cardId === p.cardId)) errors.push('fatura')
  return errors
}

/**
 * Recorrência com a mesma forma do CHECK da tabela: transferência de uma conta para outra; despesa em conta
 * ou em cartão; receita em conta. Na edição (e ao desfazer), referência arquivada vale se for a mesma
 * gravada em `stored`, e o limite do passado só vale para um início diferente do gravado. Tipo
 * desconhecido → 'categoria' (é a categoria que depende do tipo).
 */
export function validateRecurrence(
  i: RecurrenceInput,
  ctx: { accounts: Account[]; categories: Category[]; cards: Card[]; today: ISODate; stored?: Recurrence }
): RecurrenceError[] {
  const errors: RecurrenceError[] = []
  const push = (e: RecurrenceError) => { if (!errors.includes(e)) errors.push(e) }
  const { stored } = ctx
  if (!isName(i.description)) push('nome')
  if (!Number.isInteger(i.amountCents) || i.amountCents < 1 || i.amountCents > MAX_CENTS) push('valor')
  if (!RECURRENCE_UNITS.includes(i.unit) || !Number.isInteger(i.every) || i.every < 1 || i.every > RECURRENCE_EVERY_MAX) push('frequencia')

  const account = (id: unknown, kept: number | null | undefined) =>
    id != null && ctx.accounts.some((a) => a.id === id && (!a.archived || (stored !== undefined && id === kept)))
  const card = (id: unknown) =>
    id != null && ctx.cards.some((c) => c.id === id && (!c.archived || (stored !== undefined && id === stored.cardId)))
  const category = (kind: CategoryKind) => {
    const c = i.categoryId == null ? undefined : ctx.categories.find((x) => x.id === i.categoryId)
    return c !== undefined && c.kind === kind && (!c.archived || (stored !== undefined && c.id === stored.categoryId))
  }

  if (i.kind === 'transferencia') {
    if (!account(i.accountId, stored?.accountId)) push('conta')
    if (i.cardId != null) push('cartao')
    if (!account(i.destAccountId, stored?.destAccountId) || i.destAccountId === i.accountId) push('destino')
    if (i.categoryId != null) push('categoria')
  } else if (i.kind === 'despesa') {
    if ((i.accountId == null) === (i.cardId == null)) push('conta')
    else if (i.accountId != null && !account(i.accountId, stored?.accountId)) push('conta')
    else if (i.cardId != null && !card(i.cardId)) push('cartao')
    if (i.destAccountId != null) push('destino')
    if (!category('despesa')) push('categoria')
  } else if (i.kind === 'receita') {
    if (i.cardId != null) push('cartao')
    if (!account(i.accountId, stored?.accountId)) push('conta')
    if (i.destAccountId != null) push('destino')
    if (!category('receita')) push('categoria')
  } else push('categoria')

  const startOk = typeof i.startDate === 'string' && isTxDate(i.startDate)
  const keptStart = stored !== undefined && i.startDate === stored.startDate
  if (!startOk || (!keptStart && i.startDate < addDays(ctx.today, -RECURRENCE_BACKFILL_DAYS))) push('inicio')
  if (i.endDate != null && (typeof i.endDate !== 'string' || !isTxDate(i.endDate) || (startOk && i.endDate < i.startDate))) push('fim')
  return errors
}

export function validateCard(i: CardInput, ctx: { accounts: Account[]; stored?: Card }): CardError[] {
  const errors: CardError[] = []
  if (!isName(i.name)) errors.push('nome')
  if (!Number.isInteger(i.limitCents) || i.limitCents < 0 || i.limitCents > MAX_CENTS) errors.push('limite')
  if (!isDay(i.closingDay)) errors.push('fechamento')
  if (!isDay(i.dueDay)) errors.push('vencimento')
  if (i.payAccountId != null) {
    const a = ctx.accounts.find((x) => x.id === i.payAccountId)
    if (!a || (a.archived && i.payAccountId !== ctx.stored?.payAccountId)) errors.push('conta')
  }
  if (i.artKey != null && !isCardArt(i.artKey)) errors.push('arte')
  return errors
}

export function validateAccount(i: { name: string; type: string; initialBalanceCents: number }): AccountError[] {
  const errors: AccountError[] = []
  if (!isName(i.name)) errors.push('nome')
  if (!(ACCOUNT_TYPES as readonly string[]).includes(i.type)) errors.push('tipo')
  if (!Number.isInteger(i.initialBalanceCents) || Math.abs(i.initialBalanceCents) > MAX_CENTS) errors.push('saldo')
  return errors
}

export function validateCategoryName(name: unknown): CategoryError[] {
  return isName(name) ? [] : ['nome']
}
