import type { Db } from '../db/connection'
import type { Transaction, TransactionInput, TxFilter, TxKind, TxStatus } from '@shared/types'
import { ValidationError, validateTransaction } from '@shared/validate'
import { NotFoundError } from './errors'
import { listAccounts } from './accounts'
import { listCategories } from './categories'
import { listCards } from './cards'

export type { TxFilter }

interface TxRow {
  id: number; kind: TxKind; status: TxStatus; date: string; amount_cents: number
  account_id: number | null; card_id: number | null; dest_account_id: number | null; dest_card_id: number | null
  invoice_id: number | null; invoice_moved: number
  installment_group: number | null; installment_number: number | null; installment_count: number | null
  recurrence_id: number | null; recurrence_date: string | null
  category_id: number | null; description: string; notes: string
}

const COLUMNS = `id, kind, status, date, amount_cents, account_id, card_id, dest_account_id, dest_card_id, invoice_id,
  invoice_moved, installment_group, installment_number, installment_count, recurrence_id, recurrence_date,
  category_id, description, notes`
const DEFAULT_LIMIT = 100
const MAX_LIMIT = 500

const lower = (s: string) => s.toLocaleLowerCase('pt-BR')

function toTransaction(r: TxRow, tags: string[]): Transaction {
  return {
    id: r.id, kind: r.kind, status: r.status, date: r.date, amountCents: r.amount_cents,
    accountId: r.account_id, cardId: r.card_id, destAccountId: r.dest_account_id, destCardId: r.dest_card_id,
    invoiceId: r.invoice_id, invoiceMoved: r.invoice_moved === 1,
    // O banco garante as três colunas da parcela juntas e a data junto com a recorrência; conferido aqui também.
    installment: r.installment_group !== null && r.installment_number !== null && r.installment_count !== null
      ? { group: r.installment_group, number: r.installment_number, count: r.installment_count }
      : null,
    recurrence: r.recurrence_id !== null && r.recurrence_date !== null ? { id: r.recurrence_id, date: r.recurrence_date } : null,
    categoryId: r.category_id, description: r.description, notes: r.notes, tags
  }
}

/** Etiquetas de cada lançamento (ordenadas por nome), em uma consulta só. */
function tagsByTransaction(db: Db, ids?: number[]): Map<number, string[]> {
  const map = new Map<number, string[]>()
  if (ids && ids.length === 0) return map
  const where = ids ? `WHERE tt.transaction_id IN (${ids.map(() => '?').join(',')})` : ''
  const rows = db.all<{ transaction_id: number; name: string }>(
    `SELECT tt.transaction_id, g.name FROM transaction_tags tt JOIN tags g ON g.id = tt.tag_id ${where} ORDER BY g.name`,
    ...(ids ?? [])
  )
  for (const r of rows) map.set(r.transaction_id, [...(map.get(r.transaction_id) ?? []), r.name])
  return map
}

function hydrate(db: Db, rows: TxRow[]): Transaction[] {
  const tags = tagsByTransaction(db, rows.map((r) => r.id))
  return rows.map((r) => toTransaction(r, tags.get(r.id) ?? []))
}

export function listTransactions(db: Db, f: TxFilter = {}): { rows: Transaction[]; total: number } {
  const where: string[] = []
  const params: unknown[] = []
  if (f.from) { where.push('date >= ?'); params.push(f.from) }
  if (f.to) { where.push('date <= ?'); params.push(f.to) }
  if (f.accountId !== undefined) { where.push('(account_id = ? OR dest_account_id = ?)'); params.push(f.accountId, f.accountId) }
  if (f.categoryId !== undefined) {
    where.push('(category_id = ? OR category_id IN (SELECT id FROM categories WHERE parent_id = ?))')
    params.push(f.categoryId, f.categoryId)
  }
  if (f.kind) { where.push('kind = ?'); params.push(f.kind) }
  if (f.status) { where.push('status = ?'); params.push(f.status) }
  if (f.tag !== undefined) {
    const tag = db.all<{ id: number; name: string }>('SELECT id, name FROM tags').find((t) => lower(t.name) === lower(f.tag!.trim()))
    where.push('id IN (SELECT transaction_id FROM transaction_tags WHERE tag_id = ?)')
    params.push(tag?.id ?? -1)
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const order = 'ORDER BY date DESC, id DESC'

  const requested = Number.isFinite(f.limit) ? Math.floor(f.limit!) : DEFAULT_LIMIT
  const limit = Math.min(Math.max(requested, 1), MAX_LIMIT)
  const offset = Number.isFinite(f.offset) ? Math.max(Math.floor(f.offset!), 0) : 0

  const term = f.search?.trim()
  if (term) {
    // LIKE do SQLite só ignora maiúsculas em ASCII ("Água" x "água" falharia) e trataria % e _ como curingas;
    // por isso a busca textual é feita aqui, comparando literalmente.
    const needle = lower(term)
    const all = db.all<TxRow>(`SELECT ${COLUMNS} FROM transactions ${clause} ${order}`, ...params)
      .filter((r) => lower(r.description).includes(needle) || lower(r.notes).includes(needle))
    return { rows: hydrate(db, all.slice(offset, offset + limit)), total: all.length }
  }

  const total = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM transactions ${clause}`, ...params)!.n
  const rows = db.all<TxRow>(`SELECT ${COLUMNS} FROM transactions ${clause} ${order} LIMIT ? OFFSET ?`, ...params, limit, offset)
  return { rows: hydrate(db, rows), total }
}

export function allTransactions(db: Db): Transaction[] {
  const tags = tagsByTransaction(db)
  return db.all<TxRow>(`SELECT ${COLUMNS} FROM transactions ORDER BY date DESC, id DESC`)
    .map((r) => toTransaction(r, tags.get(r.id) ?? []))
}

function getTransaction(db: Db, id: number): Transaction | undefined {
  const r = db.get<TxRow>(`SELECT ${COLUMNS} FROM transactions WHERE id = ?`, id)
  return r ? hydrate(db, [r])[0] : undefined
}

/** Tira vazias e repetidas (sem diferenciar maiúsculas), mantendo a primeira grafia. */
function cleanTags(tags: unknown): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const t of Array.isArray(tags) ? tags : []) {
    if (typeof t !== 'string') continue
    const name = t.trim()
    if (name && !seen.has(lower(name))) { seen.add(lower(name)); out.push(name) }
  }
  return out
}

/** Reaproveita a etiqueta existente (sem diferenciar maiúsculas, inclusive acentuadas) ou cria. */
function replaceTags(db: Db, txId: number, tags: string[]): void {
  db.run('DELETE FROM transaction_tags WHERE transaction_id = ?', txId)
  if (!tags.length) return
  const existing = new Map(db.all<{ id: number; name: string }>('SELECT id, name FROM tags').map((t) => [lower(t.name), t.id]))
  for (const name of tags) {
    const id = existing.get(lower(name)) ?? db.run('INSERT INTO tags (name) VALUES (?)', name).lastInsertRowid
    db.run('INSERT INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)', txId, id)
  }
}

function assertValid(db: Db, i: TransactionInput, stored?: Transaction): void {
  const errors = validateTransaction(i, { accounts: listAccounts(db), categories: listCategories(db), cards: listCards(db), stored })
  if (errors.length) throw new ValidationError(errors)
}

export function createTransaction(db: Db, i: TransactionInput): Transaction {
  return db.transaction(() => {
    assertValid(db, i)
    const r = db.run(
      `INSERT INTO transactions (kind, status, date, amount_cents, account_id, card_id, dest_account_id, category_id, description, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      i.kind, i.status, i.date, i.amountCents, i.accountId, i.cardId ?? null, i.destAccountId ?? null, i.categoryId ?? null,
      i.description.trim(), i.notes ?? ''
    )
    replaceTags(db, r.lastInsertRowid, cleanTags(i.tags))
    return getTransaction(db, r.lastInsertRowid)!
  })
}

export function updateTransaction(db: Db, id: number, i: TransactionInput): Transaction {
  return db.transaction(() => {
    const stored = getTransaction(db, id)
    if (!stored) throw new NotFoundError('Lançamento')
    assertValid(db, i, stored)
    db.run(
      `UPDATE transactions SET kind = ?, status = ?, date = ?, amount_cents = ?, account_id = ?, card_id = ?, dest_account_id = ?,
         dest_card_id = NULL, invoice_id = NULL, invoice_moved = 0,
         installment_group = NULL, installment_number = NULL, installment_count = NULL,
         category_id = ?, description = ?, notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      i.kind, i.status, i.date, i.amountCents, i.accountId, i.cardId ?? null, i.destAccountId ?? null, i.categoryId ?? null,
      i.description.trim(), i.notes ?? '', id
    )
    replaceTags(db, id, cleanTags(i.tags))
    return getTransaction(db, id)!
  })
}

/**
 * Põe de volta um lançamento excluído ("Desfazer"). Mantém o id se ele estiver livre. Conta, destino e
 * categoria podem ter sido arquivados depois da exclusão: valem as mesmas que o lançamento já tinha,
 * desde que ainda existam. Todo o resto é validado como num lançamento novo.
 */
export function restoreTransaction(db: Db, t: Transaction): Transaction {
  return db.transaction(() => {
    const { id: wanted, ...i } = t
    assertValid(db, i, t)
    const free = getTransaction(db, wanted) === undefined
    const r = db.run(
      `INSERT INTO transactions (${free ? 'id, ' : ''}kind, status, date, amount_cents, account_id, card_id, dest_account_id, category_id, description, notes)
       VALUES (${free ? '?, ' : ''}?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...(free ? [wanted] : []),
      i.kind, i.status, i.date, i.amountCents, i.accountId, i.cardId ?? null, i.destAccountId ?? null, i.categoryId ?? null,
      i.description.trim(), i.notes ?? ''
    )
    const id = free ? wanted : r.lastInsertRowid
    replaceTags(db, id, cleanTags(i.tags))
    return getTransaction(db, id)!
  })
}

export function removeTransaction(db: Db, id: number): Transaction {
  return db.transaction(() => {
    const t = getTransaction(db, id)
    if (!t) throw new NotFoundError('Lançamento')
    db.run('DELETE FROM transactions WHERE id = ?', id) // transaction_tags some em cascata
    return t
  })
}

/** Etiquetas em uso, em ordem alfabética. */
export function listTags(db: Db): string[] {
  return db.all<{ name: string }>(
    'SELECT name FROM tags WHERE id IN (SELECT tag_id FROM transaction_tags) ORDER BY name COLLATE NOCASE'
  ).map((r) => r.name)
}
