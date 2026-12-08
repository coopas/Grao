import type { ISODate, PeriodKind } from './dates'
import type {
  Account, Category, Transaction, TransactionInput, TxFilter
} from './types'
import type { spendingByCategory } from '../core/summary'
import type { AutoBackup, PickResult, RecoveryStatus } from './backup'

export interface Dashboard {
  totalCents: number; incomeCents: number; expenseCents: number
  byCategory: ReturnType<typeof spendingByCategory>
  netWorth: { month: string; cents: number }[]      // 6 meses
  recent: Transaction[]                             // 6 últimos pagos
  upcoming: Transaction[]                           // até 5 pendentes
  pendingCount: number                              // todos os pendentes (contador do menu)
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
    /** Arquiva com as subcategorias, ou restaura (com a mãe arquivada, se for subcategoria), numa transação só. */
    setArchived(id: number, archived: boolean): Promise<Result<void>>
    /** Quantos lançamentos e subcategorias a exclusão teria de mover. */
    usage(id: number): Promise<Result<{ transactions: number; children: number }>>
    remove(id: number, moveToId?: number): Promise<Result<void>>
  }
  transactions: {
    list(f?: TxFilter): Promise<{ rows: Transaction[]; total: number }>
    create(i: TransactionInput): Promise<Result<Transaction>>
    update(id: number, i: TransactionInput): Promise<Result<Transaction>>
    remove(id: number): Promise<Result<Transaction>>
    /** Põe de volta um lançamento devolvido por `remove` ("Desfazer"), aceitando a conta ou categoria arquivada que ele já tinha. */
    restore(t: Transaction): Promise<Result<Transaction>>
  }
  tags: {
    list(): Promise<string[]>
    /** Etiquetas em uso, com quantos lançamentos cada uma tem. */
    listWithUsage(): Promise<{ name: string; count: number }[]>
    /** Renomeia em todos os lançamentos. Nome de outra etiqueta: código `existe`, a não ser com `merge` (junta as duas). */
    rename(name: string, newName: string, merge?: boolean): Promise<Result<{ merged: boolean }>>
    /** Tira a etiqueta de todos os lançamentos; devolve quantos eram. */
    remove(name: string): Promise<Result<{ count: number }>>
  }
  dashboard: { get(kind: PeriodKind, ref: ISODate): Promise<Dashboard> }
  settings: { get(key: SettingKey): Promise<string | null>; set(key: SettingKey, value: string): Promise<void> }
  backup: {
    /** Diálogo de salvar e cópia do banco; `null` se a pessoa cancelar. */
    export(): Promise<Result<{ path: string }> | null>
    /** Diálogo de abrir e conferência do arquivo; `null` se a pessoa cancelar. */
    pick(): Promise<{ path: string; result: PickResult } | null>
    /** Só aceita o caminho devolvido pelo último `pick`. Depois do sucesso a janela recarrega. */
    import(path: string): Promise<Result<void>>
    exportCsv(): Promise<Result<{ path: string }> | null>
    listAuto(): Promise<AutoBackup[]>
    /** Só aceita um caminho de `listAuto`. Depois do sucesso a janela recarrega. */
    restoreAuto(path: string): Promise<Result<void>>
    /** Quantas cópias guardadas além das automáticas (de antes de importar, restaurar ou atualizar). */
    otherCopies(): Promise<number>
    /** Pasta dos dados (onde ficam o banco e as cópias). */
    folder(): Promise<string>
    openFolder(): Promise<void>
  }
  window: {
    /** Escurece a faixa dos controles nativos junto com o fundo de gaveta e modal. */
    titleBar(state: 'normal' | 'scrim' | 'scrim-reduced'): Promise<void>
  }
  /** Tela de recuperação: funciona sem banco aberto. */
  recovery: {
    /** `null` com o banco aberto normalmente. */
    status(): Promise<RecoveryStatus | null>
    /** Abre de novo (depois de fechar o programa que usava o arquivo, por exemplo). `null`: abriu, a janela recarrega. */
    retry(): Promise<RecoveryStatus | null>
    /** Só aceita um caminho de `status().copies`. */
    restore(path: string): Promise<Result<void>>
    /** Diálogo de abrir um backup .grao, como em Configurações › Backup. */
    pick(): Promise<{ path: string; result: PickResult } | null>
    /** Só aceita o caminho devolvido pelo último `pick`. */
    importBackup(path: string): Promise<Result<void>>
    /** Guarda o arquivo danificado de lado e abre um banco vazio. */
    startFresh(): Promise<Result<void>>
    openFolder(): Promise<void>
  }
}
