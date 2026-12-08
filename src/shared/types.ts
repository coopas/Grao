import type { ISODate } from './dates'

export type AccountType = 'corrente' | 'poupanca' | 'dinheiro' | 'carteira' | 'investimento'
export interface Account { id: number; name: string; type: AccountType; initialBalanceCents: number; archived: boolean }
export type CategoryKind = 'despesa' | 'receita'
export interface Category { id: number; name: string; kind: CategoryKind; parentId: number | null; artKey: string | null; archived: boolean }
export type TxKind = 'despesa' | 'receita' | 'transferencia'
export type TxStatus = 'pago' | 'pendente'
export interface Transaction {
  id: number; kind: TxKind; status: TxStatus; date: ISODate; amountCents: number
  accountId: number; destAccountId: number | null; categoryId: number | null
  description: string; notes: string; tags: string[]
}
export type TransactionInput = Omit<Transaction, 'id'>
export interface TxFilter {
  from?: ISODate; to?: ISODate; accountId?: number; categoryId?: number
  tag?: string; kind?: TxKind; status?: TxStatus; search?: string; limit?: number; offset?: number
}

export type MonthKey = string // 'AAAA-MM' (mês em que a fatura fecha)
