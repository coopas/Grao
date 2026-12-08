import { MAX_CENTS } from './money'
import { isTxDate } from './dates'
import type { Account, AccountType, Category, CategoryKind, Transaction, TransactionInput } from './types'

export type TxError = 'valor' | 'data' | 'conta' | 'destino' | 'categoria' | 'descricao'
export type AccountError = 'nome' | 'tipo' | 'saldo'
export type CategoryError = 'nome' | 'pai'

export const ACCOUNT_TYPES: readonly AccountType[] = ['corrente', 'poupanca', 'dinheiro', 'carteira', 'investimento']
export const CATEGORY_KINDS: readonly CategoryKind[] = ['despesa', 'receita']
export const NAME_MAX = 60
export const DESCRIPTION_MAX = 140

/** Erro de validação com a lista de códigos que o motivaram. */
export class ValidationError<C extends string = string> extends Error {
  constructor(public codes: C[]) {
    super(`Dados inválidos: ${codes.join(', ')}`)
    this.name = 'ValidationError'
  }
}

const isName = (v: unknown): boolean => typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= NAME_MAX

export function validateTransaction(
  i: TransactionInput,
  ctx: { accounts: Account[]; categories: Category[]; stored?: Transaction }
): TxError[] {
  const errors: TxError[] = []
  if (!Number.isInteger(i.amountCents) || i.amountCents < 1 || i.amountCents > MAX_CENTS) errors.push('valor')
  if (typeof i.date !== 'string' || !isTxDate(i.date)) errors.push('data')
  if (typeof i.description !== 'string' || i.description.trim().length > DESCRIPTION_MAX) errors.push('descricao')

  // Na edição, uma referência arquivada é aceita se for a mesma que já está gravada no lançamento.
  const { stored } = ctx
  const usable = (id: unknown, kept: number | null | undefined) =>
    ctx.accounts.find((a) => a.id === id && (!a.archived || (stored !== undefined && id === kept)))
  // Conta OU cartão. Até haver cartão na API, lançamento no cartão é recusado como conta inválida.
  if (i.cardId != null) errors.push('conta')
  else if (i.accountId == null || !usable(i.accountId, stored?.accountId)) errors.push('conta')

  if (i.kind === 'transferencia') {
    if (i.destAccountId == null || !usable(i.destAccountId, stored?.destAccountId) || i.destAccountId === i.accountId) errors.push('destino')
    if (i.categoryId != null) errors.push('categoria')
  } else {
    if (i.destAccountId != null) errors.push('destino')
    const cat = i.categoryId == null ? undefined : ctx.categories.find((c) => c.id === i.categoryId)
    if (!cat || (cat.archived && !(stored !== undefined && cat.id === stored.categoryId)) || cat.kind !== i.kind) errors.push('categoria')
  }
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
