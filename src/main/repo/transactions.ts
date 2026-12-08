import type { Db } from '../db/connection'
import { isISODate, TX_DATE_MAX, TX_DATE_MIN, type ISODate } from '@shared/dates'
import type {
  Card, Installment, Invoice, MonthKey, PaymentInput, Transaction, TransactionInput, TxFilter, TxKind, TxStatus
} from '@shared/types'
import { ValidationError, validatePayment, validateTransaction, type PaymentError, type TxError } from '@shared/validate'
import { INSTALLMENTS_MAX } from '@shared/limits'
import { addMonthsToKey, invoiceChoices, invoiceMonthFor } from '@core/cycle'
import { planInstallments } from '@core/installments'
import { invoiceViews } from '@core/cards'
import { NotFoundError } from './errors'
import { listAccounts } from './accounts'
import { listCategories } from './categories'
import { ensureInvoice, getCard, invoiceSums, listCards, listInvoices } from './cards'

export type { TxFilter, PaymentInput, PaymentError }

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
  if (f.cardId !== undefined) { where.push('(card_id = ? OR dest_card_id = ?)'); params.push(f.cardId, f.cardId) }
  if (f.invoiceId !== undefined) { where.push('invoice_id = ?'); params.push(f.invoiceId) }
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

/** Tudo o que vai numa linha de `transactions`, menos o id e as etiquetas. */
type Columns = Omit<Transaction, 'id' | 'tags'>
/** Onde uma linha de cartão fica: fatura, "movida" e parcela. */
interface Placement { invoiceId: number; moved: boolean; installment: Installment | null }

const COLUMN_LIST = `kind, status, date, amount_cents, account_id, card_id, dest_account_id, dest_card_id, invoice_id, invoice_moved,
  installment_group, installment_number, installment_count, recurrence_id, recurrence_date, category_id, description, notes`

const columnValues = (c: Columns): unknown[] => [
  c.kind, c.status, c.date, c.amountCents, c.accountId, c.cardId, c.destAccountId, c.destCardId, c.invoiceId, c.invoiceMoved ? 1 : 0,
  c.installment?.group ?? null, c.installment?.number ?? null, c.installment?.count ?? null,
  c.recurrence?.id ?? null, c.recurrence?.date ?? null, c.categoryId, c.description, c.notes
]

/** Colunas de um lançamento de conta (sem `place`) ou de uma compra/estorno no cartão. */
function columnsOf(i: TransactionInput, place: Placement | null, recurrence: Transaction['recurrence'] = null): Columns {
  return {
    kind: i.kind, status: i.status, date: i.date, amountCents: i.amountCents,
    accountId: i.accountId ?? null, cardId: i.cardId ?? null, destAccountId: i.destAccountId ?? null, destCardId: null,
    invoiceId: place?.invoiceId ?? null, invoiceMoved: place?.moved ?? false, installment: place?.installment ?? null,
    recurrence, categoryId: i.categoryId ?? null, description: i.description.trim(), notes: i.notes ?? ''
  }
}

/** Grava uma linha nova (com o id pedido, se vier) e as etiquetas; devolve o id. */
function insertRow(db: Db, c: Columns, tags: string[], id?: number): number {
  const r = db.run(
    `INSERT INTO transactions (${id !== undefined ? 'id, ' : ''}${COLUMN_LIST})
     VALUES (${id !== undefined ? '?, ' : ''}${Array(18).fill('?').join(', ')})`,
    ...(id !== undefined ? [id] : []), ...columnValues(c)
  )
  replaceTags(db, r.lastInsertRowid, tags)
  return r.lastInsertRowid
}

function updateRow(db: Db, id: number, c: Columns, tags: string[]): void {
  const sets = COLUMN_LIST.split(',').map((col) => `${col.trim()} = ?`).join(', ')
  db.run(`UPDATE transactions SET ${sets}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, ...columnValues(c), id)
  replaceTags(db, id, tags)
}

function byIds(db: Db, ids: number[]): Transaction[] {
  return ids.map((id) => getTransaction(db, id)!)
}

/** Parcelas do grupo a partir do número `from`, em ordem. */
function groupRows(db: Db, group: number, from: number): Transaction[] {
  return hydrate(db, db.all<TxRow>(
    `SELECT ${COLUMNS} FROM transactions WHERE installment_group = ? AND installment_number >= ? ORDER BY installment_number`,
    group, from
  ))
}

function invoiceOf(db: Db, cardId: number, invoiceId: number | null): Invoice | undefined {
  return listInvoices(db, cardId).find((x) => x.id === invoiceId)
}

/**
 * Recusa pôr um lançamento movido numa fatura já quitada (com pagamento e nada a pagar): ela voltaria a
 * dever sem a pessoa ter mexido nela. Sem `today` o repositório não distingue fechada de aberta; por isso
 * vale para qualquer fatura quitada. A regra do fechamento (e editar a compra) não passa por aqui.
 */
function assertNotSettled(db: Db, cardId: number, months: MonthKey[]): void {
  if (!months.length) return
  // O estado não é usado aqui, só o saldo de cada fatura (com o anterior).
  const views = invoiceViews(listInvoices(db, cardId), invoiceSums(db, cardId), TX_DATE_MIN)
  if (views.some((v) => months.includes(v.closeMonth) && v.paymentsCents > 0 && v.remainingCents <= 0)) {
    throw new ValidationError<TxError>(['fatura'])
  }
}

/**
 * Fatura de uma compra/estorno à vista ou da primeira parcela. `current` é onde a linha já está, no mesmo
 * cartão; com `keep` (mesma data), `chosen` ausente ou igual à atual → fica como está. `chosen` ausente →
 * a da regra. Senão só a anterior, a da regra ou a seguinte da data; fora da regra marca "movida".
 */
function placeOnCard(
  db: Db, card: Card, date: ISODate, chosen: MonthKey | null | undefined,
  current?: { invoice: Invoice; moved: boolean; keep: boolean }
): { invoice: Invoice; moved: boolean } {
  if (current?.keep && (chosen == null || chosen === current.invoice.closeMonth)) return { invoice: current.invoice, moved: current.moved }
  const { previous, rule, next } = invoiceChoices(date, card.closingDay, listInvoices(db, card.id))
  if (chosen == null) return { invoice: ensureInvoice(db, card.id, rule), moved: false }
  if (chosen !== previous && chosen !== rule && chosen !== next) throw new ValidationError<TxError>(['fatura'])
  // A fatura em que a linha já está não conta como "nova": ela já fazia parte do que foi pago.
  if (chosen !== rule && chosen !== current?.invoice.closeMonth) assertNotSettled(db, card.id, [chosen])
  return { invoice: ensureInvoice(db, card.id, chosen), moved: chosen !== rule }
}

/**
 * Em cartão: define a fatura (regra, ou `invoiceMonth` se for a anterior/seguinte, que marca invoiceMoved);
 * com installments > 1 cria o grupo (N linhas em faturas consecutivas, centavos que sobram na primeira, o id
 * da parcela 1 como grupo) e devolve a parcela 1. Tudo numa transação.
 */
export function createTransaction(db: Db, i: TransactionInput): Transaction {
  return db.transaction(() => {
    assertValid(db, i)
    const tags = cleanTags(i.tags)
    if (i.cardId == null) return getTransaction(db, insertRow(db, columnsOf(i, null), tags))!

    const card = getCard(db, i.cardId)
    const { invoice, moved } = placeOnCard(db, card, i.date, i.invoiceMonth)
    const count = i.installments ?? 1
    if (count === 1) return getTransaction(db, insertRow(db, columnsOf(i, { invoiceId: invoice.id, moved, installment: null }), tags))!

    // Contagem e valor mínimo já conferidos por validateTransaction (2..INSTALLMENTS_MAX, total ≥ count).
    const plan = planInstallments({ date: i.date, totalCents: i.amountCents, count, firstMonth: invoice.closeMonth })
    let group = 0 // a parcela 1 nasce com 0 e recebe o próprio id logo depois
    for (const p of plan) {
      const inv = p.number === 1 ? invoice : ensureInvoice(db, card.id, p.closeMonth)
      const id = insertRow(db, columnsOf({ ...i, date: p.date, amountCents: p.amountCents },
        { invoiceId: inv.id, moved, installment: { group, number: p.number, count } }), tags)
      if (p.number === 1) {
        group = id
        db.run('UPDATE transactions SET installment_group = ? WHERE id = ?', id, id)
      }
    }
    return getTransaction(db, group)!
  })
}

/**
 * "Só esta". Compra à vista no cartão: data ou cartão novos realocam pela regra e limpam invoiceMoved (a
 * não ser que venha invoiceMonth). Parcela: continua despesa do mesmo cartão e a fatura não muda (mover é
 * com `moveToInvoice`) → senão ValidationError(['parcelas']). Pagamento de fatura não é editado aqui
 * (excluir e pagar de novo) → ValidationError(['fatura']). Fatura fechada ou paga aceita a edição: os totais
 * são derivados das linhas.
 */
export function updateTransaction(db: Db, id: number, i: TransactionInput): Transaction {
  return db.transaction(() => {
    const stored = getTransaction(db, id)
    if (!stored) throw new NotFoundError('Lançamento')
    if (stored.destCardId !== null) throw new ValidationError<TxError>(['fatura'])
    assertValid(db, i, stored)
    let place: Placement | null = null
    const current = stored.cardId !== null ? invoiceOf(db, stored.cardId, stored.invoiceId) : undefined
    if (stored.installment) {
      if (i.kind !== 'despesa' || i.cardId !== stored.cardId || (i.invoiceMonth != null && i.invoiceMonth !== current?.closeMonth)) {
        throw new ValidationError<TxError>(['parcelas'])
      }
      place = { invoiceId: stored.invoiceId!, moved: stored.invoiceMoved, installment: stored.installment }
    } else if (i.cardId != null) {
      const here = current && stored.cardId === i.cardId
        ? { invoice: current, moved: stored.invoiceMoved, keep: stored.date === i.date } : undefined
      const { invoice, moved } = placeOnCard(db, getCard(db, i.cardId), i.date, i.invoiceMonth, here)
      place = { invoiceId: invoice.id, moved, installment: null }
    }
    updateRow(db, id, columnsOf(i, place, stored.recurrence), cleanTags(i.tags))
    return getTransaction(db, id)!
  })
}

/**
 * "Esta e as próximas": valor, descrição, categoria, observação e etiquetas da parcela `id` em diante; cada
 * uma mantém data e fatura. Lançamento que não é parcela, data, cartão, tipo ou fatura diferentes do
 * gravado → ValidationError(['parcelas']). Devolve as parcelas alteradas, em ordem.
 */
export function updateGroup(db: Db, id: number, i: TransactionInput): Transaction[] {
  return db.transaction(() => {
    const stored = getTransaction(db, id)
    if (!stored) throw new NotFoundError('Lançamento')
    assertValid(db, i, stored)
    const inst = stored.installment
    const month = stored.cardId !== null ? invoiceOf(db, stored.cardId, stored.invoiceId)?.closeMonth : undefined
    if (!inst || i.kind !== 'despesa' || i.cardId !== stored.cardId || i.date !== stored.date ||
      (i.invoiceMonth != null && i.invoiceMonth !== month)) {
      throw new ValidationError<TxError>(['parcelas'])
    }
    const rows = groupRows(db, inst.group, inst.number)
    const tags = cleanTags(i.tags)
    for (const r of rows) {
      db.run(
        `UPDATE transactions SET amount_cents = ?, category_id = ?, description = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        i.amountCents, i.categoryId, i.description.trim(), i.notes ?? '', r.id
      )
      replaceTags(db, r.id, tags)
    }
    return byIds(db, rows.map((r) => r.id))
  })
}

/** Remove a parcela `id` e as seguintes do grupo; devolve o que apagou, em ordem (para desfazer). */
export function removeGroup(db: Db, id: number): Transaction[] {
  return db.transaction(() => {
    const stored = getTransaction(db, id)
    if (!stored) throw new NotFoundError('Lançamento')
    if (!stored.installment) throw new ValidationError<TxError>(['parcelas'])
    const rows = groupRows(db, stored.installment.group, stored.installment.number)
    for (const r of rows) db.run('DELETE FROM transactions WHERE id = ?', r.id) // etiquetas em cascata
    return rows
  })
}

/**
 * Uma fatura para trás (-1) ou para a frente (1); parcela move o grupo inteiro (todas as parcelas, que
 * continuam consecutivas). A primeira linha só vai para a anterior, a da regra ou a seguinte da sua data;
 * voltar para a da regra limpa invoiceMoved. Fatura nova já quitada é recusada (ver `assertNotSettled`).
 * Lançamento de conta, pagamento ou direção inválida → ValidationError(['fatura']). Devolve as linhas movidas.
 */
export function moveToInvoice(db: Db, id: number, direction: -1 | 1): Transaction[] {
  return db.transaction(() => {
    const stored = getTransaction(db, id)
    if (!stored) throw new NotFoundError('Lançamento')
    if ((direction !== -1 && direction !== 1) || stored.cardId === null) throw new ValidationError<TxError>(['fatura'])
    const card = getCard(db, stored.cardId)
    const invoices = listInvoices(db, card.id)
    const rows = stored.installment ? groupRows(db, stored.installment.group, 1) : [stored]
    const monthOf = (r: Transaction): MonthKey => invoices.find((x) => x.id === r.invoiceId)!.closeMonth
    const targets = rows.map((r) => addMonthsToKey(monthOf(r), direction))
    const { previous, rule, next } = invoiceChoices(rows[0].date, card.closingDay, invoices)
    if (![previous, rule, next].includes(targets[0])) throw new ValidationError<TxError>(['fatura'])
    const occupied = new Set(rows.map(monthOf))
    assertNotSettled(db, card.id, targets.filter((m) => !occupied.has(m)))
    const moved = targets[0] !== rule ? 1 : 0
    rows.forEach((r, k) => {
      const inv = ensureInvoice(db, card.id, targets[k])
      db.run('UPDATE transactions SET invoice_id = ?, invoice_moved = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', inv.id, moved, r.id)
    })
    return byIds(db, rows.map((r) => r.id))
  })
}

/** Transferência paga da conta para o cartão, na fatura dada. Data depois de `today` → 'data'. Pagar a mais é aceito. */
export function payInvoice(db: Db, p: PaymentInput, today: ISODate): Transaction {
  return db.transaction(() => {
    const cards = listCards(db)
    const card = cards.find((c) => c.id === p.cardId)
    const errors = validatePayment(p, { accounts: listAccounts(db), cards, invoices: card ? listInvoices(db, card.id) : [], today })
    if (errors.length || !card) throw new ValidationError<PaymentError>(errors)
    const id = insertRow(db, {
      kind: 'transferencia', status: 'pago', date: p.date, amountCents: p.amountCents,
      accountId: p.accountId, cardId: null, destAccountId: null, destCardId: card.id,
      invoiceId: p.invoiceId, invoiceMoved: false, installment: null, recurrence: null,
      categoryId: null, description: `Pagamento da fatura · ${card.name}`, notes: ''
    }, [])
    return getTransaction(db, id)!
  })
}

/** Fatura que o pagamento usa por padrão: a fechada (ou vencida) mais antiga com saldo; senão a aberta em `today`. */
export function paymentInvoiceFor(db: Db, cardId: number, today: ISODate): Invoice {
  const card = getCard(db, cardId)
  const invoices = listInvoices(db, cardId)
  const due = invoiceViews(invoices, invoiceSums(db, cardId), today)
    .find((v) => (v.state === 'fechada' || v.state === 'vencida') && v.remainingCents > 0)
  if (due) return invoices.find((x) => x.id === due.id)!
  return ensureInvoice(db, cardId, invoiceMonthFor(today, card.closingDay, invoices))
}

const inputOf = (t: Transaction): TransactionInput => ({
  kind: t.kind, status: t.status, date: t.date, amountCents: t.amountCents, accountId: t.accountId, cardId: t.cardId,
  destAccountId: t.destAccountId, categoryId: t.categoryId, description: t.description, notes: t.notes, tags: t.tags
})

/**
 * Confere se a linha pode voltar como estava. Conta, cartão e categoria arquivados depois valem se forem os
 * mesmos que ela tinha; o que não existe mais (conta, cartão, fatura) ou não combina é recusado com código.
 */
function restoreErrors(db: Db, t: Transaction): string[] {
  const errors = new Set<string>()
  if (t.destCardId != null) {
    // Pagamento: a conta pode estar arquivada (era a dele) e a data pode ser qualquer uma válida.
    const accounts = listAccounts(db).map((a) => (a.id === t.accountId ? { ...a, archived: false } : a))
    const payment = { cardId: t.destCardId, invoiceId: t.invoiceId ?? 0, accountId: t.accountId ?? 0, amountCents: t.amountCents, date: t.date }
    validatePayment(payment, { accounts, cards: listCards(db), invoices: listInvoices(db, t.destCardId), today: TX_DATE_MAX })
      .forEach((e) => errors.add(e))
    if (t.kind !== 'transferencia' || t.status !== 'pago' || t.invoiceMoved) errors.add('fatura')
    if (t.cardId != null || t.destAccountId != null) errors.add('destino')
    if (t.categoryId != null) errors.add('categoria')
    if (t.installment) errors.add('parcelas')
    return [...errors]
  }
  const ctx = { accounts: listAccounts(db), categories: listCategories(db), cards: listCards(db), stored: t }
  validateTransaction(inputOf(t), ctx).forEach((e) => errors.add(e))
  if (t.cardId != null) {
    if (!invoiceOf(db, t.cardId, t.invoiceId)) errors.add('fatura')
  } else if (t.invoiceId != null || t.invoiceMoved) errors.add('fatura')
  const n = t.installment
  if (n && !(t.kind === 'despesa' && t.cardId != null && [n.group, n.number, n.count].every(Number.isInteger) &&
    n.count >= 2 && n.count <= INSTALLMENTS_MAX && n.number >= 1 && n.number <= n.count)) errors.add('parcelas')
  return [...errors]
}

/** Ocorrência de recorrência que ainda pode voltar: a recorrência existe e a data não foi ocupada por outra linha. */
function usableRecurrence(db: Db, r: Transaction['recurrence']): Transaction['recurrence'] {
  if (!r || typeof r.date !== 'string' || !isISODate(r.date)) return null
  if (!db.get('SELECT 1 AS x FROM recurrences WHERE id = ?', r.id)) return null
  if (db.get('SELECT 1 AS x FROM transactions WHERE recurrence_id = ? AND recurrence_date = ?', r.id, r.date)) return null
  return r
}

/**
 * Põe de volta linhas removidas ("Desfazer"), na ordem dada, numa transação: os mesmos ids quando livres,
 * a mesma fatura, "movida", parcela, grupo, etiquetas e referências arquivadas que tinham. Recorrência que
 * não existe mais volta como `null`. Se o grupo de parcelas passou a ser usado por outra compra (o id da
 * parcela 1 foi reaproveitado), as linhas voltam num grupo próprio, com o id da menor parcela devolvida.
 */
export function restoreMany(db: Db, rows: Transaction[]): Transaction[] {
  return db.transaction(() => {
    for (const t of rows) {
      const errors = restoreErrors(db, t)
      if (errors.length) throw new ValidationError(errors)
    }
    // Grupos das linhas: coerentes entre si e com o que ainda está no banco.
    const groups = new Map<number, Transaction[]>()
    for (const t of rows) if (t.installment) groups.set(t.installment.group, [...(groups.get(t.installment.group) ?? []), t])
    const regroup = new Set<number>()
    for (const [group, members] of groups) {
      const { cardId } = members[0]
      const { count } = members[0].installment!
      const numbers = new Set(members.map((m) => m.installment!.number))
      if (numbers.size !== members.length || members.some((m) => m.cardId !== cardId || m.installment!.count !== count)) {
        throw new ValidationError<TxError>(['parcelas'])
      }
      const live = db.all<{ card_id: number | null; installment_number: number; installment_count: number }>(
        'SELECT card_id, installment_number, installment_count FROM transactions WHERE installment_group = ?', group
      )
      if (live.some((l) => l.card_id !== cardId || l.installment_count !== count || numbers.has(l.installment_number))) regroup.add(group)
    }

    const ids = rows.map((t) => {
      const free = !db.get('SELECT 1 AS x FROM transactions WHERE id = ?', t.id)
      const columns: Columns = {
        ...t, description: t.description.trim(), notes: t.notes ?? '', recurrence: usableRecurrence(db, t.recurrence)
      }
      return insertRow(db, columns, cleanTags(t.tags), free ? t.id : undefined)
    })
    for (const group of regroup) {
      const members = rows.map((t, k) => ({ t, id: ids[k] })).filter((m) => m.t.installment?.group === group)
      const lead = members.reduce((a, b) => (b.t.installment!.number < a.t.installment!.number ? b : a))
      for (const m of members) db.run('UPDATE transactions SET installment_group = ? WHERE id = ?', lead.id, m.id)
    }
    return byIds(db, ids)
  })
}

/** Põe de volta um lançamento excluído ("Desfazer"); ver `restoreMany`. */
export function restoreTransaction(db: Db, t: Transaction): Transaction {
  return restoreMany(db, [t])[0]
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
