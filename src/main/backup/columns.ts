import { isISODate } from '@shared/dates'
import { MAX_CENTS } from '@shared/money'
import { ACCOUNT_TYPES, CATEGORY_KINDS, RECURRENCE_UNITS, isMonthKey } from '@shared/validate'

// O tipo de cada coluna de cada tabela, num lugar só. A importação confere cada valor de cada linha do backup
// contra isto antes de gravar (o esquema do arquivo pode ter aceitado texto numa coluna de inteiro, bytes numa
// de texto ou uma data que não existe). Coluna nova numa migração entra aqui também: um teste compara esta
// lista com as tabelas do app e falha se faltar (ou sobrar) uma coluna.

/**
 * - `int`: inteiro; `int?`: inteiro ou nulo; `bool`: 0 ou 1; `day`: 1 a 31
 * - `text`: texto; `text?`: texto ou nulo
 * - `date`: 'AAAA-MM-DD' de um dia que existe; `date?`: isso ou nulo; `month`: 'AAAA-MM'
 * - `cents+`: centavos de 1 ao máximo; `cents0`: de 0 ao máximo; `cents±`: até o máximo, com sinal
 * - lista: um dos valores
 */
export type ColumnType = 'int' | 'int?' | 'bool' | 'day' | 'text' | 'text?' | 'date' | 'date?' | 'month' | 'cents+' | 'cents0' | 'cents±' | readonly string[]

const TX_KINDS = ['despesa', 'receita', 'transferencia'] as const
const TX_STATUS = ['pago', 'pendente'] as const

export const COLUMN_SPEC: Record<string, Record<string, ColumnType>> = {
  accounts: { id: 'int', name: 'text', type: ACCOUNT_TYPES, initial_balance_cents: 'cents±', archived: 'bool' },
  categories: { id: 'int', name: 'text', kind: CATEGORY_KINDS, parent_id: 'int?', art_key: 'text?', archived: 'bool' },
  tags: { id: 'int', name: 'text' },
  transaction_tags: { transaction_id: 'int', tag_id: 'int' },
  settings: { key: 'text', value: 'text' },
  cards: {
    id: 'int', name: 'text', limit_cents: 'cents0', closing_day: 'day', due_day: 'day', pay_account_id: 'int?', art_key: 'text?',
    archived: 'bool'
  },
  invoices: { id: 'int', card_id: 'int', close_month: 'month', closing_date: 'date', due_date: 'date' },
  recurrences: {
    id: 'int', kind: TX_KINDS, account_id: 'int?', card_id: 'int?', dest_account_id: 'int?', category_id: 'int?', description: 'text',
    notes: 'text', unit: RECURRENCE_UNITS, every: 'int', start_date: 'date', end_date: 'date?', auto: 'bool', paused: 'bool',
    generated_through: 'date?', created_at: 'text'
  },
  recurrence_amounts: { recurrence_id: 'int', from_date: 'date', amount_cents: 'cents+' },
  transactions: {
    id: 'int', kind: TX_KINDS, status: TX_STATUS, date: 'date', amount_cents: 'cents+', account_id: 'int?', dest_account_id: 'int?',
    category_id: 'int?', description: 'text', notes: 'text', created_at: 'text', updated_at: 'text', card_id: 'int?', dest_card_id: 'int?',
    invoice_id: 'int?', invoice_moved: 'bool', installment_group: 'int?', installment_number: 'int?', installment_count: 'int?',
    recurrence_id: 'int?', recurrence_date: 'date?'
  }
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)

/** O valor serve para o tipo declarado da coluna. */
export function fitsColumn(type: ColumnType, v: unknown): boolean {
  if (typeof type !== 'string') return typeof v === 'string' && type.includes(v)
  const optional = type.endsWith('?')
  if (v === null) return optional
  switch (type) {
    case 'int': case 'int?': return isInt(v)
    case 'bool': return v === 0 || v === 1
    case 'day': return isInt(v) && v >= 1 && v <= 31
    case 'text': case 'text?': return typeof v === 'string'
    case 'date': case 'date?': return typeof v === 'string' && isISODate(v)
    case 'month': return isMonthKey(v)
    case 'cents+': return isInt(v) && v >= 1 && v <= MAX_CENTS
    case 'cents0': return isInt(v) && v >= 0 && v <= MAX_CENTS
    case 'cents±': return isInt(v) && Math.abs(v) <= MAX_CENTS
  }
  return false
}

/** A primeira coluna da linha que não serve para o tipo declarado, ou null. Coluna sem tipo declarado: erro do app. */
export function badColumn(table: string, row: Record<string, unknown>): string | null {
  const spec = COLUMN_SPEC[table]
  if (!spec) throw new Error(`importação: a tabela ${table} não tem os tipos das colunas declarados`)
  for (const [column, value] of Object.entries(row)) {
    if (column === 'rowid') {
      if (!isInt(value)) return column
      continue
    }
    const type = spec[column]
    if (type === undefined) throw new Error(`importação: a coluna ${table}.${column} não tem tipo declarado`)
    if (!fitsColumn(type, value)) return column
  }
  return null
}
