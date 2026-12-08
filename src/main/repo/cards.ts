import type { Db } from '../db/connection'
import type { ISODate } from '@shared/dates'
import type { Card, CardFlow, CardInput, CardPatch, Invoice, InvoiceCredit, InvoiceSums, MonthKey } from '@shared/types'
import { ValidationError, isMonthKey, validateCard } from '@shared/validate'
import { closingDate, dueDate, invoiceMonthFor, type CardDays } from '@core/cycle'
import { NotFoundError } from './errors'
import { listAccounts } from './accounts'

interface CardRow {
  id: number; name: string; limit_cents: number; closing_day: number; due_day: number
  pay_account_id: number | null; art_key: string | null; archived: number
}
interface InvoiceRow { id: number; card_id: number; close_month: string; closing_date: string; due_date: string }

const CARD_COLUMNS = 'id, name, limit_cents, closing_day, due_day, pay_account_id, art_key, archived'
const INVOICE_COLUMNS = 'id, card_id, close_month, closing_date, due_date'

const toCard = (r: CardRow): Card => ({
  id: r.id, name: r.name, limitCents: r.limit_cents, closingDay: r.closing_day, dueDay: r.due_day,
  payAccountId: r.pay_account_id, artKey: r.art_key, archived: r.archived === 1
})
const toInvoice = (r: InvoiceRow): Invoice => ({
  id: r.id, cardId: r.card_id, closeMonth: r.close_month, closingDate: r.closing_date, dueDate: r.due_date
})

export function listCards(db: Db): Card[] {
  return db.all<CardRow>(`SELECT ${CARD_COLUMNS} FROM cards ORDER BY id`).map(toCard)
}

export function getCard(db: Db, id: number): Card {
  const r = db.get<CardRow>(`SELECT ${CARD_COLUMNS} FROM cards WHERE id = ?`, id)
  if (!r) throw new NotFoundError('Cartão')
  return toCard(r)
}

export function createCard(db: Db, i: CardInput): Card {
  const card: CardInput = { ...i, payAccountId: i.payAccountId ?? null, artKey: i.artKey ?? null }
  const errors = validateCard(card, { accounts: listAccounts(db) })
  if (errors.length) throw new ValidationError(errors)
  const r = db.run(
    'INSERT INTO cards (name, limit_cents, closing_day, due_day, pay_account_id, art_key) VALUES (?, ?, ?, ?, ?, ?)',
    card.name.trim(), card.limitCents, card.closingDay, card.dueDay, card.payAccountId, card.artKey
  )
  return getCard(db, r.lastInsertRowid)
}

/**
 * Mudança de fechamento/vencimento refaz as datas das faturas com fechamento depois de `today`; a aberta
 * só se o novo fechamento ainda for depois de `today`. Mudando o fechamento, realoca as compras à vista não
 * movidas dessas faturas. `archived` só aceita booleano. Só as chaves de `Card` (menos `id`) são aceitas; outras são ignoradas. Tudo numa transação.
 */
export function updateCard(db: Db, id: number, patch: CardPatch, today: ISODate): Card {
  return db.transaction(() => {
    const current = getCard(db, id)
    const pick = <K extends keyof CardPatch>(k: K): Card[K] => (patch[k] !== undefined ? patch[k] : current[k]) as Card[K]
    const next: CardInput = {
      name: pick('name'), limitCents: pick('limitCents'), closingDay: pick('closingDay'), dueDay: pick('dueDay'),
      payAccountId: pick('payAccountId') ?? null, artKey: pick('artKey') ?? null
    }
    const archived = pick('archived')
    const errors: string[] = validateCard(next, { accounts: listAccounts(db), stored: current })
    if (typeof archived !== 'boolean') errors.push('arquivado') // só booleano de verdade ('false' não arquiva)
    if (errors.length) throw new ValidationError(errors)
    db.run(
      `UPDATE cards SET name = ?, limit_cents = ?, closing_day = ?, due_day = ?, pay_account_id = ?, art_key = ?, archived = ?
       WHERE id = ?`,
      next.name.trim(), next.limitCents, next.closingDay, next.dueDay, next.payAccountId, next.artKey, archived ? 1 : 0, id
    )
    if (next.closingDay !== current.closingDay || next.dueDay !== current.dueDay) {
      redoCycles(db, id, next, today, next.closingDay !== current.closingDay)
    }
    return getCard(db, id)
  })
}

/**
 * Faturas ainda não fechadas (fechamento depois de `today`) ganham as datas dos dias novos. Se o novo
 * fechamento de uma delas já não for depois de `today` (só pode ser a aberta), ela mantém o fechamento e
 * só o vencimento é refeito, sempre depois do fechamento que ficou. Fechamento e vencimento mudam no
 * mesmo UPDATE (o banco exige vencimento depois do fechamento). Fatura fechada nunca muda.
 */
function redoCycles(db: Db, cardId: number, days: CardDays, today: ISODate, closingChanged: boolean): void {
  const pending = db.all<InvoiceRow>(
    `SELECT ${INVOICE_COLUMNS} FROM invoices WHERE card_id = ? AND closing_date > ? ORDER BY close_month`, cardId, today
  )
  for (const inv of pending) {
    const m = inv.close_month
    let closing = closingDate(m, days.closingDay)
    let due: ISODate
    if (closing > today) {
      due = dueDate(m, days)
    } else {
      closing = inv.closing_date
      due = dueDate(m, { closingDay: Number(closing.slice(8, 10)), dueDay: days.dueDay })
    }
    if (closing === inv.closing_date && due === inv.due_date) continue
    db.run('UPDATE invoices SET closing_date = ?, due_date = ? WHERE id = ?', closing, due, inv.id)
  }
  // Todas as faturas não fechadas, não só as que mudaram de fechamento: a fatura de uma linha depende
  // também do fechamento da anterior (30 → 31 muda jan, mas fev continua 28/02 e perde a compra de 30/01).
  if (closingChanged && pending.length) reallocate(db, cardId, days, pending.map((p) => p.id), today)
}

/**
 * Compras e estornos à vista que a pessoa não moveu, nas faturas ainda não fechadas, vão para a fatura
 * da regra (com os fechamentos guardados). Parcelas e pagamentos ficam onde estão. A linha nunca vai para
 * uma fatura já fechada: se a regra apontar para uma, ela fica onde estava.
 */
function reallocate(db: Db, cardId: number, days: CardDays, invoiceIds: number[], today: ISODate): void {
  const rows = db.all<{ id: number; date: string; invoice_id: number }>(
    `SELECT id, date, invoice_id FROM transactions
     WHERE card_id = ? AND invoice_id IN (${invoiceIds.map(() => '?').join(',')})
       AND invoice_moved = 0 AND installment_group IS NULL`,
    cardId, ...invoiceIds
  )
  const stored = listInvoices(db, cardId)
  for (const r of rows) {
    const m = invoiceMonthFor(r.date, days.closingDay, stored)
    let target = stored.find((s) => s.closeMonth === m)
    if ((target?.closingDate ?? closingDate(m, days.closingDay)) <= today) continue
    if (!target) {
      target = ensureInvoice(db, cardId, m)
      stored.push(target)
    }
    if (target.id !== r.invoice_id) {
      db.run('UPDATE transactions SET invoice_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', target.id, r.id)
    }
  }
}

/** Faturas guardadas do cartão, em ordem de fechamento. */
export function listInvoices(db: Db, cardId: number): Invoice[] {
  return db.all<InvoiceRow>(`SELECT ${INVOICE_COLUMNS} FROM invoices WHERE card_id = ? ORDER BY close_month`, cardId).map(toInvoice)
}

/** A fatura do mês `closeMonth`; criada uma vez, com as datas do cartão naquele momento. */
export function ensureInvoice(db: Db, cardId: number, closeMonth: MonthKey): Invoice {
  if (!isMonthKey(closeMonth)) throw new ValidationError(['fatura'])
  const card = getCard(db, cardId)
  const find = () => db.get<InvoiceRow>(`SELECT ${INVOICE_COLUMNS} FROM invoices WHERE card_id = ? AND close_month = ?`, cardId, closeMonth)
  const found = find()
  if (found) return toInvoice(found)
  db.run(
    `INSERT INTO invoices (card_id, close_month, closing_date, due_date) VALUES (?, ?, ?, ?)
     ON CONFLICT (card_id, close_month) DO NOTHING`,
    cardId, closeMonth, closingDate(closeMonth, card.closingDay), dueDate(closeMonth, card)
  )
  return toInvoice(find()!)
}

/**
 * Compras, estornos e pagamentos de cada fatura com movimento, em ordem de fechamento. Uma consulta. Com
 * `asOf`, como em `cardFlows`: estorno ou pagamento com data depois de `asOf` ainda não abate, e as compras com data
 * depois de `asOf` vêm também à parte (`laterPurchasesCents`), como os estornos e pagamentos ignorados
 * (`laterCreditsCents`). Sem `asOf`, tudo conta.
 */
export function invoiceSums(db: Db, cardId: number, asOf: ISODate = '9999-12-31'): InvoiceSums[] {
  return db.all<InvoiceSums>(
    `SELECT t.invoice_id AS invoiceId,
       SUM(CASE WHEN t.kind = 'despesa' THEN t.amount_cents ELSE 0 END) AS purchasesCents,
       SUM(CASE WHEN t.kind = 'despesa' AND t.date > ? THEN t.amount_cents ELSE 0 END) AS laterPurchasesCents,
       SUM(CASE WHEN t.kind = 'receita' AND t.date <= ? THEN t.amount_cents ELSE 0 END) AS creditsCents,
       SUM(CASE WHEN t.kind = 'transferencia' AND t.date <= ? THEN t.amount_cents ELSE 0 END) AS paymentsCents,
       SUM(CASE WHEN t.kind IN ('receita', 'transferencia') AND t.date > ? THEN t.amount_cents ELSE 0 END) AS laterCreditsCents
     FROM transactions t JOIN invoices i ON i.id = t.invoice_id
     WHERE i.card_id = ?
     GROUP BY t.invoice_id
     ORDER BY i.close_month`,
    asOf, asOf, asOf, asOf, cardId
  )
}

/**
 * Estornos e pagamentos do cartão com data até `asOf`, um por linha, com a fatura em que foram lançados
 * (para `invoiceViews` dizer para onde cada um foi). Uma consulta.
 */
export function invoiceCredits(db: Db, cardId: number, asOf: ISODate): InvoiceCredit[] {
  return db.all<InvoiceCredit>(
    `SELECT t.id AS id, t.invoice_id AS invoiceId, CASE WHEN t.kind = 'receita' THEN 'estorno' ELSE 'pagamento' END AS kind,
       t.date AS date, t.amount_cents AS cents
     FROM transactions t JOIN invoices i ON i.id = t.invoice_id
     WHERE i.card_id = ? AND t.kind IN ('receita', 'transferencia') AND t.date <= ?
     ORDER BY i.close_month, t.date, t.id`,
    cardId, asOf
  )
}

/**
 * Por cartão não arquivado e fatura: compras (+) numa linha, estornos e pagamentos (−) em outra, cada uma
 * separada pela data (até `asOf` ou depois). Uma consulta.
 */
export function cardFlows(db: Db, asOf: ISODate): CardFlow[] {
  return db.all<{ cardId: number; closeMonth: string; upToAsOf: number; cents: number }>(
    `SELECT i.card_id AS cardId, i.close_month AS closeMonth, (t.date <= ?) AS upToAsOf,
       SUM(CASE WHEN t.kind = 'despesa' THEN t.amount_cents ELSE -t.amount_cents END) AS cents
     FROM transactions t
       JOIN invoices i ON i.id = t.invoice_id
       JOIN cards c ON c.id = i.card_id
     WHERE c.archived = 0
     GROUP BY i.card_id, i.close_month, upToAsOf, t.kind = 'despesa'
     ORDER BY i.card_id, i.close_month, upToAsOf DESC, t.kind = 'despesa' DESC`,
    asOf
  ).map((r) => ({ cardId: r.cardId, closeMonth: r.closeMonth, upToAsOf: r.upToAsOf === 1, cents: r.cents }))
}
