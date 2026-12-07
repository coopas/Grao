import type { ISODate, PeriodKind } from './dates'
import type {
  Account, Category, Transaction, TransactionInput, TxFilter
} from './types'
import type { spendingByCategory } from '../core/summary'

export interface Dashboard {
  totalCents: number; incomeCents: number; expenseCents: number
  byCategory: ReturnType<typeof spendingByCategory>
  netWorth: { month: string; cents: number }[]      // 6 meses
  recent: Transaction[]                             // 6 últimos pagos
  upcoming: Transaction[]                           // até 5 pendentes
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string; codes?: string[] }

/** Chaves de configuração aceitas (lista fechada). */
export const SETTING_KEYS = ['ultimaConta', 'periodoInicio', 'reduzirMovimento'] as const
export type SettingKey = (typeof SETTING_KEYS)[number]

export type AccountInput = Omit<Account, 'id' | 'archived'>
export type AccountPatch = Partial<Omit<Account, 'id'>>
export type CategoryInput = Omit<Category, 'id' | 'archived'>
export type CategoryPatch = Partial<Omit<Category, 'id' | 'kind'>>

export interface GraoApi {
  accounts: {
    list(): Promise<(Account & { balanceCents: number })[]>
    create(i: AccountInput): Promise<Result<Account>>
    update(id: number, patch: AccountPatch): Promise<Result<Account>>
  }
  categories: {
    list(): Promise<Category[]>
    create(i: CategoryInput): Promise<Result<Category>>
    update(id: number, patch: CategoryPatch): Promise<Result<Category>>
    /** Quantos lançamentos e subcategorias a exclusão teria de mover. */
    usage(id: number): Promise<Result<{ transactions: number; children: number }>>
    remove(id: number, moveToId?: number): Promise<Result<void>>
  }
  transactions: {
    list(f?: TxFilter): Promise<{ rows: Transaction[]; total: number }>
    create(i: TransactionInput): Promise<Result<Transaction>>
    update(id: number, i: TransactionInput): Promise<Result<Transaction>>
    remove(id: number): Promise<Result<Transaction>>
  }
  tags: { list(): Promise<string[]> }
  dashboard: { get(kind: PeriodKind, ref: ISODate): Promise<Dashboard> }
  settings: { get(key: SettingKey): Promise<string | null>; set(key: SettingKey, value: string): Promise<void> }
  // backup: acrescentado na Tarefa 13
}
