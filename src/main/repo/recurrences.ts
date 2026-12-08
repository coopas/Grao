import type { Db } from '../db/connection'
import { addDays, isISODate, isTxDate, type ISODate } from '@shared/dates'
import type {
  Account, AmountStep, Card, Category, Recurrence, RecurrenceInput, RecurrencePatch, RecurrenceRemoval, RecurrenceState,
  RecurrenceUnit, RecurrenceView, Transaction, TxKind
} from '@shared/types'
import { MAX_CENTS } from '@shared/money'
import { ValidationError, validateRecurrence, type RecurrenceError, type TxError } from '@shared/validate'
import { amountOn, dueForGeneration, nextOccurrence, occurrences, type Schedule } from '@core/recurrence'
import { invoiceMonthFor } from '@core/cycle'
import { NotFoundError } from './errors'
import { listAccounts } from './accounts'
import { listCategories } from './categories'
import { ensureInvoice, listCards, listInvoices } from './cards'
import { allTransactions, createTransaction, restoreMany } from './transactions'

// Recorrências e a geração das suas cobranças.
//
// O cursor `generated_through` diz até que dia a agenda já foi olhada: as ocorrências em (cursor, hoje]
// são as que faltam. As linhas de uma passada e o cursor novo são gravados juntos, numa transação por
// recorrência (cursor sem as linhas perderia cobranças; linhas sem o cursor duplicariam). O índice único
// (recurrence_id, recurrence_date) é a última rede: uma ocorrência que já tem linha é pulada.
//
// Pausada: o cursor anda até hoje sem cobrar. Bloqueada (conta, destino, cartão ou categoria arquivados):
// o cursor anda sem cobrar, até ontem quando hoje tem cobrança; assim, desarquivando hoje, ela ainda entra.
// Retomar (e reativar uma encerrada) leva o cursor para ontem: o período parado nunca é cobrado, e a
// cobrança do dia da retomada é.

interface RecRow {
  id: number; kind: TxKind; account_id: number | null; card_id: number | null; dest_account_id: number | null
  category_id: number | null; description: string; notes: string; unit: RecurrenceUnit; every: number
  start_date: string; end_date: string | null; auto: number; paused: number; generated_through: string | null
}

const COLUMNS = `id, kind, account_id, card_id, dest_account_id, category_id, description, notes, unit, every,
  start_date, end_date, auto, paused, generated_through`

const toRecurrence = (r: RecRow, amounts: AmountStep[]): Recurrence => ({
  id: r.id, kind: r.kind, accountId: r.account_id, cardId: r.card_id, destAccountId: r.dest_account_id,
  categoryId: r.category_id, description: r.description, notes: r.notes, unit: r.unit, every: r.every,
  startDate: r.start_date, endDate: r.end_date, auto: r.auto === 1, paused: r.paused === 1,
  generatedThrough: r.generated_through, amounts
})

const scheduleOf = (r: Recurrence): Schedule => ({ unit: r.unit, every: r.every, startDate: r.startDate, endDate: r.endDate })
const yesterdayOf = (today: ISODate): ISODate => addDays(today, -1)

/** Passos de valor de todas as recorrências (ou de uma), em ordem de data. Uma consulta. */
function amountsBy(db: Db, id?: number): Map<number, AmountStep[]> {
  const rows = db.all<{ recurrence_id: number; from_date: string; amount_cents: number }>(
    `SELECT recurrence_id, from_date, amount_cents FROM recurrence_amounts ${id !== undefined ? 'WHERE recurrence_id = ?' : ''}
     ORDER BY recurrence_id, from_date`,
    ...(id !== undefined ? [id] : [])
  )
  const map = new Map<number, AmountStep[]>()
  for (const r of rows) map.set(r.recurrence_id, [...(map.get(r.recurrence_id) ?? []), { fromDate: r.from_date, amountCents: r.amount_cents }])
  return map
}

function getRecurrence(db: Db, id: number): Recurrence {
  const r = db.get<RecRow>(`SELECT ${COLUMNS} FROM recurrences WHERE id = ?`, id)
  if (!r) throw new NotFoundError('Recorrência')
  return toRecurrence(r, amountsBy(db, id).get(id) ?? [])
}

/** Contas, cartões e categorias, lidos uma vez por passada. */
interface Refs { accounts: Map<number, Account>; cards: Map<number, Card>; categories: Map<number, Category> }

function loadRefs(db: Db): Refs {
  return {
    accounts: new Map(listAccounts(db).map((a) => [a.id, a])),
    cards: new Map(listCards(db).map((c) => [c.id, c])),
    categories: new Map(listCategories(db).map((c) => [c.id, c]))
  }
}

type Ref = { name: string; archived: boolean } | undefined

/** A primeira referência arquivada (conta, destino, cartão, categoria) em texto, ou null. */
function archivedReason(account: Ref, dest: Ref, card: Ref, category: Ref): string | null {
  for (const a of [account, dest]) if (a?.archived) return `A conta ${a.name} está arquivada.`
  if (card?.archived) return `O cartão ${card.name} está arquivado.`
  if (category?.archived) return `A categoria ${category.name} está arquivada.`
  return null
}

/** Por que a geração está parada: a primeira referência arquivada (conta, destino, cartão, categoria), ou null. */
function blockedReason(r: Recurrence, refs: Refs): string | null {
  const ref = <T>(map: Map<number, T>, id: number | null) => (id === null ? undefined : map.get(id))
  return archivedReason(ref(refs.accounts, r.accountId), ref(refs.accounts, r.destAccountId), ref(refs.cards, r.cardId),
    ref(refs.categories, r.categoryId))
}

/** Motivo mostrado quando o cursor guardado não é uma data (arquivo mexido de fora): a geração fica parada. */
export const ATTENTION_REASON = 'Esta recorrência precisa de atenção: a data de controle das cobranças está inválida.'
const badCursor = (c: unknown): boolean => c !== null && (typeof c !== 'string' || !isISODate(c))

/** Todas as recorrências bloqueadas por referência arquivada, com o motivo, qualquer que seja o cursor. Uma consulta. */
function blockedList(db: Db): { id: number; reason: string }[] {
  const rows = db.all<{ id: number; an: string | null; aa: number | null; dn: string | null; da: number | null
    cn: string | null; ca: number | null; gn: string | null; ga: number | null }>(
    `SELECT r.id, a.name AS an, a.archived AS aa, d.name AS dn, d.archived AS da, c.name AS cn, c.archived AS ca,
       g.name AS gn, g.archived AS ga
     FROM recurrences r
       LEFT JOIN accounts a ON a.id = r.account_id
       LEFT JOIN accounts d ON d.id = r.dest_account_id
       LEFT JOIN cards c ON c.id = r.card_id
       LEFT JOIN categories g ON g.id = r.category_id
     WHERE a.archived = 1 OR d.archived = 1 OR c.archived = 1 OR g.archived = 1
     ORDER BY r.id`
  )
  const ref = (name: string | null, archived: number | null): Ref => (name === null ? undefined : { name, archived: archived === 1 })
  return rows.map((x) => ({
    id: x.id, reason: archivedReason(ref(x.an, x.aa), ref(x.dn, x.da), ref(x.cn, x.ca), ref(x.gn, x.ga))!
  }))
}

const hasRow = (db: Db, id: number, date: ISODate): boolean =>
  db.get('SELECT 1 AS x FROM transactions WHERE recurrence_id = ? AND recurrence_date = ?', id, date) !== undefined

/**
 * Lançamento da ocorrência `date`, sem etiquetas: em conta, `pago` se automática, senão `pendente`; em
 * cartão, `pago` na fatura da regra para a data. Ocorrência que já tem linha é pulada (false).
 */
function insertOccurrence(db: Db, r: Recurrence, date: ISODate, refs: Refs): boolean {
  if (hasRow(db, r.id, date)) return false
  let invoiceId: number | null = null
  if (r.cardId !== null) {
    const card = refs.cards.get(r.cardId)
    if (!card) throw new NotFoundError('Cartão')
    invoiceId = ensureInvoice(db, card.id, invoiceMonthFor(date, card.closingDay, listInvoices(db, card.id))).id
  }
  const status = r.cardId !== null || r.auto ? 'pago' : 'pendente'
  const res = db.run(
    `INSERT INTO transactions (kind, status, date, amount_cents, account_id, card_id, dest_account_id, invoice_id,
       recurrence_id, recurrence_date, category_id, description, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (recurrence_id, recurrence_date) WHERE recurrence_id IS NOT NULL DO NOTHING`,
    r.kind, status, date, amountOn(r.amounts, date), r.accountId, r.cardId, r.destAccountId, invoiceId,
    r.id, date, r.categoryId, r.description, r.notes
  )
  return res.changes === 1
}

/**
 * Uma passada de uma recorrência: as linhas devidas e o cursor novo, numa transação. Lança se algo falhar
 * (nada fica gravado). Cursor inválido no banco é erro: o guardado fica, nenhum inválido é gravado.
 */
function generateOne(db: Db, r: Recurrence, refs: Refs, today: ISODate): number {
  if (!isISODate(today)) throw new Error(`recorrência ${r.id}: data de hoje inválida (${String(today)})`)
  const cursor = r.generatedThrough
  if (cursor !== null && (typeof cursor !== 'string' || !isISODate(cursor))) {
    throw new Error(`recorrência ${r.id}: cursor inválido (${String(cursor)}); mantido como está`)
  }
  let plan: { create: ISODate[]; through: ISODate }
  if (blockedReason(r, refs) !== null) {
    // Só segura o dia de hoje se houver cobrança hoje (desarquivando hoje, ela ainda entra); nos outros
    // dias fica em dia, e a passada seguinte não precisa nem olhar para ela.
    const until = occurrences(scheduleOf(r), today, today).length ? yesterdayOf(today) : today
    plan = { create: [], through: cursor !== null && cursor > until ? cursor : until }
  } else {
    plan = dueForGeneration({ schedule: scheduleOf(r), generatedThrough: cursor, paused: r.paused, blocked: false }, today)
  }
  if (!isISODate(plan.through)) throw new Error(`recorrência ${r.id}: cursor calculado inválido (${plan.through})`)
  return db.transaction(() => {
    let created = 0
    for (const d of plan.create) if (insertOccurrence(db, r, d, refs)) created++
    if (plan.through !== cursor) db.run('UPDATE recurrences SET generated_through = ? WHERE id = ?', plan.through, r.id)
    return created
  })
}

export interface GenerationSummary {
  created: number
  blocked: { id: number; reason: string }[]
  failed: { id: number; error: string }[]
}

/**
 * Gera as ocorrências devidas de todas as recorrências, cada uma na sua transação (uma que falha não
 * segura as outras). Nunca lança: falhas vão para o log e para `failed`. `blocked` traz todas as
 * bloqueadas por arquivamento e as de cursor inválido (`ATTENTION_REASON`, cursor mantido, nada gerado).
 * Em dia (o caso comum), duas consultas; no primeiro uso de um dia novo, cerca de uma por recorrência
 * mais três por cobrança criada.
 */
export function runGeneration(db: Db, today: ISODate): GenerationSummary {
  const summary: GenerationSummary = { created: 0, blocked: [], failed: [] }
  try {
    if (typeof today !== 'string' || !isISODate(today)) throw new Error(`data de hoje inválida (${String(today)})`)
    summary.blocked = blockedList(db)
    // Cursor que não é data (texto qualquer, número) também vem: senão uma recorrência estragada pararia calada.
    const rows = db.all<RecRow>(
      `SELECT ${COLUMNS} FROM recurrences
       WHERE generated_through IS NULL OR generated_through < ? OR date(generated_through) IS NOT generated_through
       ORDER BY id`,
      today
    )
    if (!rows.length) return summary
    const amounts = amountsBy(db)
    const refs = loadRefs(db)
    for (const row of rows) {
      const r = toRecurrence(row, amounts.get(row.id) ?? [])
      if (badCursor(r.generatedThrough)) {
        console.error(`recorrências: a recorrência ${r.id} tem o cursor inválido (${String(r.generatedThrough)}); fica parada`)
        summary.blocked = [...summary.blocked.filter((b) => b.id !== r.id), { id: r.id, reason: ATTENTION_REASON }]
          .sort((a, b) => a.id - b.id)
        continue
      }
      try {
        summary.created += generateOne(db, r, refs, today)
      } catch (e) {
        console.error(`recorrências: a geração da recorrência ${r.id} falhou`, e)
        summary.failed.push({ id: r.id, error: e instanceof Error ? e.message : String(e) })
      }
    }
  } catch (e) {
    console.error('recorrências: a geração falhou', e)
  }
  return summary
}

/** Gera as ocorrências devidas de todas as recorrências; idempotente. Devolve quantas linhas criou. Nunca lança. */
export function generateDue(db: Db, today: ISODate): number {
  return runGeneration(db, today).created
}

/**
 * Chamar ANTES de desarquivar uma conta, cartão ou categoria e logo DEPOIS de arquivar um. Roda a geração:
 * as recorrências bloqueadas agora andam o cursor pela regra do bloqueio (até hoje, ou até ontem quando
 * hoje tem cobrança), e assim o período bloqueado nunca é cobrado depois, mesmo que a geração não tenha
 * rodado em todos os dias dele; desarquivando no dia de uma cobrança, ela ainda entra (uma vez).
 *
 * Arquivar: a cobrança do próprio dia do arquivamento só entra se a geração já rodou naquele dia antes de
 * arquivar (na abertura, na virada do dia ou numa leitura). Chamada logo depois de arquivar, esta função
 * já encontra a recorrência bloqueada e não cobra aquele dia — a não ser que a referência volte a ser
 * desarquivada no mesmo dia.
 */
export function prepareUnarchive(db: Db, today: ISODate): void {
  runGeneration(db, today)
}

/** Cursor de quem volta a cobrar: ontem (o período parado fica para trás); relógio voltado mantém o guardado. */
const reopenedCursor = (cursor: ISODate | null, today: ISODate): ISODate =>
  cursor !== null && cursor > today ? cursor : yesterdayOf(today)

/** Gera a recorrência `id` agora, dentro da transação de quem chamou (falha desfaz a operação inteira). */
function generateNow(db: Db, id: number, today: ISODate): Recurrence {
  generateOne(db, getRecurrence(db, id), loadRefs(db), today)
  return getRecurrence(db, id)
}

/** Cartão é sempre automático; observação ausente vira vazia. */
function normalized<T extends RecurrencePatch>(i: T): T {
  return { ...i, notes: typeof i.notes === 'string' ? i.notes : '', auto: i.cardId != null ? true : i.auto === true }
}

function assertValid(db: Db, i: RecurrenceInput, today: ISODate, stored?: Recurrence): void {
  const errors = validateRecurrence(i, { accounts: listAccounts(db), categories: listCategories(db), cards: listCards(db), today, stored })
  if (errors.length) throw new ValidationError(errors)
}

function insertRecurrence(db: Db, i: RecurrencePatch, extra: { id?: number; paused?: boolean; generatedThrough?: ISODate | null } = {}): number {
  const withId = extra.id !== undefined
  return db.run(
    `INSERT INTO recurrences (${withId ? 'id, ' : ''}kind, account_id, card_id, dest_account_id, category_id, description, notes,
       unit, every, start_date, end_date, auto, paused, generated_through)
     VALUES (${withId ? '?, ' : ''}?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ...(withId ? [extra.id] : []), i.kind, i.accountId ?? null, i.cardId ?? null, i.destAccountId ?? null, i.categoryId ?? null,
    i.description.trim(), i.notes, i.unit, i.every, i.startDate, i.endDate ?? null, i.auto ? 1 : 0, extra.paused ? 1 : 0,
    extra.generatedThrough ?? null
  ).lastInsertRowid
}

function insertAmounts(db: Db, id: number, amounts: AmountStep[]): void {
  for (const a of amounts) {
    db.run('INSERT INTO recurrence_amounts (recurrence_id, from_date, amount_cents) VALUES (?, ?, ?)', id, a.fromDate, a.amountCents)
  }
}

/** Datas depois do cursor que já têm linha (pagas antes do dia), por recorrência. Uma consulta. */
function settledAhead(db: Db): Map<number, Set<ISODate>> {
  const rows = db.all<{ id: number; d: string }>(
    `SELECT t.recurrence_id AS id, t.recurrence_date AS d FROM transactions t JOIN recurrences r ON r.id = t.recurrence_id
     WHERE r.generated_through IS NULL OR t.recurrence_date > r.generated_through`
  )
  const map = new Map<number, Set<ISODate>>()
  for (const r of rows) map.set(r.id, (map.get(r.id) ?? new Set()).add(r.d))
  return map
}

/** Recorrências com estado, motivo da pausa, valor de hoje e a próxima cobrança, em ordem de criação. */
export function listRecurrences(db: Db, today: ISODate): RecurrenceView[] {
  const amounts = amountsBy(db)
  const refs = loadRefs(db)
  const ahead = settledAhead(db)
  const yesterday = yesterdayOf(today)
  return db.all<RecRow>(`SELECT ${COLUMNS} FROM recurrences ORDER BY id`).map((row) => {
    const r = toRecurrence(row, amounts.get(row.id) ?? [])
    const blocked = badCursor(r.generatedThrough) ? ATTENTION_REASON : blockedReason(r, refs)
    const state: RecurrenceState = r.endDate !== null && r.endDate < today ? 'encerrada' : r.paused || blocked !== null ? 'pausada' : 'ativa'
    let nextDate: ISODate | null = null
    if (state !== 'encerrada') {
      let after = r.generatedThrough ?? addDays(r.startDate, -1)
      if (state === 'pausada' && after < yesterday) after = yesterday
      const paid = ahead.get(r.id)
      for (let n = 0; n < 100; n++) {
        nextDate = nextOccurrence(scheduleOf(r), after)
        if (nextDate === null || !paid?.has(nextDate)) break
        after = nextDate
      }
    }
    return {
      ...r, state, pausedReason: state === 'pausada' ? blocked : null, currentAmountCents: amountOn(r.amounts, today), nextDate
    }
  })
}

/** Cria (cartão força automática) e gera na hora o que já é devido, numa transação. */
export function createRecurrence(db: Db, i: RecurrenceInput, today: ISODate): Recurrence {
  return db.transaction(() => {
    const input = normalized(i)
    assertValid(db, input, today)
    const id = insertRecurrence(db, input)
    insertAmounts(db, id, [{ fromDate: input.startDate, amountCents: input.amountCents }])
    return generateNow(db, id, today)
  })
}

/** Passos de valor com o início movido para `start`: o valor que valia em `start` passa a ser o primeiro. */
function rebased(amounts: AmountStep[], start: ISODate): AmountStep[] {
  return [{ fromDate: start, amountCents: amountOn(amounts, start) }, ...amounts.filter((a) => a.fromDate > start)]
}

/** Ocorrência depois do cursor que já tem linha (paga antes do dia). */
const paidAhead = (db: Db, r: Recurrence): boolean =>
  db.get('SELECT 1 AS x FROM transactions WHERE recurrence_id = ? AND (? IS NULL OR recurrence_date > ?)',
    r.id, r.generatedThrough, r.generatedThrough) !== undefined

/** Data final aceita ao encerrar: de ontem em diante e não antes do início → senão 'fim'. */
function assertEndDate(lastDate: unknown, startDate: ISODate, today: ISODate): void {
  if (typeof lastDate !== 'string' || !isTxDate(lastDate) || lastDate < yesterdayOf(today) || lastDate < startDate) {
    throw new ValidationError<RecurrenceError>(['fim'])
  }
}

/**
 * Grava a data final (já conferida). Reativar (`null`) uma já encerrada gera antes o que faltava até o fim
 * antigo e só então leva o cursor para ontem: o período encerrado nunca é cobrado, o de antes dele sim.
 */
function applyEnd(db: Db, r: Recurrence, lastDate: ISODate | null, today: ISODate): void {
  if (lastDate === null && r.endDate !== null && r.endDate < today) {
    generateOne(db, r, loadRefs(db), today)
    const cursor = getRecurrence(db, r.id).generatedThrough
    db.run('UPDATE recurrences SET end_date = NULL, generated_through = ? WHERE id = ?', reopenedCursor(cursor, today), r.id)
  } else {
    db.run('UPDATE recurrences SET end_date = ? WHERE id = ?', lastDate, r.id)
  }
}

/**
 * Muda o que vale para as próximas cobranças; as linhas já criadas não mudam. O início só muda se nada foi
 * gerado ainda (nenhuma linha e o cursor antes do início) → senão 'inicio'; mudando, a agenda recomeça.
 * Frequência (unidade ou "a cada") com uma ocorrência futura já paga antes do dia → 'frequencia-paga'.
 * A data final segue a regra de `endRecurrence` quando muda ('fim'; reativar não cobra o período encerrado).
 */
export function updateRecurrence(db: Db, id: number, p: RecurrencePatch, today: ISODate): Recurrence {
  return db.transaction(() => {
    const stored = getRecurrence(db, id)
    const input = normalized(p)
    assertValid(db, { ...input, amountCents: amountOn(stored.amounts, today) }, today, stored)
    const startChanged = input.startDate !== stored.startDate
    if (startChanged) {
      const generated = (stored.generatedThrough !== null && stored.generatedThrough >= stored.startDate) ||
        db.get('SELECT 1 AS x FROM transactions WHERE recurrence_id = ?', id) !== undefined
      if (generated) throw new ValidationError<RecurrenceError>(['inicio'])
    }
    if ((input.unit !== stored.unit || input.every !== stored.every) && paidAhead(db, stored)) {
      throw new ValidationError<RecurrenceError>(['frequencia-paga'])
    }
    const endDate = input.endDate ?? null
    if (endDate !== stored.endDate) {
      if (endDate !== null) assertEndDate(endDate, input.startDate, today)
      // Com o início mudando nada foi gerado e a agenda recomeça: não há o que gerar antes.
      if (!startChanged) applyEnd(db, stored, endDate, today)
    }
    const cursor = startChanged ? null : getRecurrence(db, id).generatedThrough
    db.run(
      `UPDATE recurrences SET kind = ?, account_id = ?, card_id = ?, dest_account_id = ?, category_id = ?, description = ?,
         notes = ?, unit = ?, every = ?, start_date = ?, end_date = ?, auto = ?, generated_through = ? WHERE id = ?`,
      input.kind, input.accountId ?? null, input.cardId ?? null, input.destAccountId ?? null, input.categoryId ?? null,
      input.description.trim(), input.notes, input.unit, input.every, input.startDate, endDate, input.auto ? 1 : 0, cursor, id
    )
    if (startChanged) {
      db.run('DELETE FROM recurrence_amounts WHERE recurrence_id = ?', id)
      insertAmounts(db, id, rebased(stored.amounts, input.startDate))
    }
    return generateNow(db, id, today)
  })
}

/**
 * Pausar gera antes o que já venceu (até hoje). Retomar põe o cursor em ontem (o período pausado nunca é
 * cobrado) e gera: a cobrança do dia da retomada entra.
 */
export function setPaused(db: Db, id: number, paused: boolean, today: ISODate): Recurrence {
  return db.transaction(() => {
    const r = getRecurrence(db, id)
    if (paused === true) {
      generateOne(db, r, loadRefs(db), today)
      db.run('UPDATE recurrences SET paused = 1 WHERE id = ?', id)
      return getRecurrence(db, id)
    }
    if (r.paused) db.run('UPDATE recurrences SET paused = 0, generated_through = ? WHERE id = ?', reopenedCursor(r.generatedThrough, today), id)
    return generateNow(db, id, today)
  })
}

/**
 * Encerrar: a última cobrança possível é `lastDate` (de ontem em diante, nunca antes do início → senão
 * 'fim'); nada é apagado e os pendentes continuam pendentes. `null` reativa; uma já encerrada primeiro gera
 * o que faltava até o fim antigo e volta a cobrar a partir de hoje, sem o período encerrado.
 */
export function endRecurrence(db: Db, id: number, lastDate: ISODate | null, today: ISODate): Recurrence {
  return db.transaction(() => {
    const r = getRecurrence(db, id)
    if (lastDate !== null) assertEndDate(lastDate, r.startDate, today)
    applyEnd(db, r, lastDate, today)
    return generateNow(db, id, today)
  })
}

/**
 * Valor novo a partir de `fromDate`, que tem de ser depois da última data já cobrada (o cursor e qualquer
 * ocorrência paga antes do dia) e não antes do início → senão 'valor-data'. Assim o valor de uma data já
 * cobrada nunca muda (nem o total do mês, nem o "pagar antes"). Um passo que começa nessa mesma data
 * permitida é trocado.
 */
export function changeAmount(db: Db, id: number, fromDate: ISODate, amountCents: number): Recurrence {
  return db.transaction(() => {
    const r = getRecurrence(db, id)
    const errors: RecurrenceError[] = []
    const lastRow = db.get<{ d: string | null }>('SELECT MAX(recurrence_date) AS d FROM transactions WHERE recurrence_id = ?', id)!.d
    const last = [r.generatedThrough, lastRow].reduce<string | null>((a, b) => (b !== null && (a === null || b > a) ? b : a), null)
    if (typeof fromDate !== 'string' || !isTxDate(fromDate) || fromDate < r.startDate || (last !== null && fromDate <= last)) {
      errors.push('valor-data')
    }
    if (!Number.isInteger(amountCents) || amountCents < 1 || amountCents > MAX_CENTS) errors.push('valor')
    if (errors.length) throw new ValidationError(errors)
    db.run(
      `INSERT INTO recurrence_amounts (recurrence_id, from_date, amount_cents) VALUES (?, ?, ?)
       ON CONFLICT (recurrence_id, from_date) DO UPDATE SET amount_cents = excluded.amount_cents`,
      id, fromDate, amountCents
    )
    return getRecurrence(db, id)
  })
}

/**
 * Paga antes do dia uma ocorrência real da agenda ainda não gerada (depois do cursor e sem linha → senão
 * 'data'): linha paga na data e conta do pagamento, com `recurrence_date` = a ocorrência, que a geração
 * depois pula. Pagamento depois de `today` → 'data'. Recorrência no cartão → 'cartao' (é sempre automática).
 */
export function settleOccurrence(
  db: Db, id: number, occurrence: ISODate, pay: { date: ISODate; accountId: number }, today: ISODate
): Transaction {
  return db.transaction(() => {
    const r = getRecurrence(db, id)
    if (r.cardId !== null) throw new ValidationError<TxError>(['cartao'])
    const real = typeof occurrence === 'string' && isISODate(occurrence) &&
      occurrences(scheduleOf(r), occurrence, occurrence).includes(occurrence)
    if (!real || (r.generatedThrough !== null && occurrence <= r.generatedThrough) || hasRow(db, id, occurrence) ||
      typeof pay.date !== 'string' || pay.date > today) {
      throw new ValidationError<TxError>(['data'])
    }
    const t = createTransaction(db, {
      kind: r.kind, status: 'pago', date: pay.date, amountCents: amountOn(r.amounts, occurrence), accountId: pay.accountId,
      cardId: null, destAccountId: r.destAccountId, categoryId: r.categoryId, description: r.description, notes: r.notes, tags: []
    })
    db.run('UPDATE transactions SET recurrence_id = ?, recurrence_date = ? WHERE id = ?', id, occurrence, t.id)
    return { ...t, recurrence: { id, date: occurrence } }
  })
}

/**
 * "Repetir todo mês": recorrência mensal com início na data do lançamento, ligada a ele, com o cursor nessa
 * data (o mês dele não é cobrado de novo). Lançamento já ligado → 'frequencia'; pagamento de fatura →
 * 'destino'; parcela → 'cartao'. Descrição vazia usa o nome da categoria (ou "Transferência").
 */
export function fromTransaction(db: Db, txId: number, auto: boolean, today: ISODate): Recurrence {
  return db.transaction(() => {
    const t = allTransactions(db).find((x) => x.id === txId) // ação rara, de um clique
    if (!t) throw new NotFoundError('Lançamento')
    if (t.recurrence) throw new ValidationError<RecurrenceError>(['frequencia'])
    if (t.destCardId !== null) throw new ValidationError<RecurrenceError>(['destino'])
    if (t.installment) throw new ValidationError<RecurrenceError>(['cartao'])
    const fallback = t.kind === 'transferencia' ? 'Transferência'
      : listCategories(db).find((c) => c.id === t.categoryId)?.name ?? ''
    const input = normalized<RecurrenceInput>({
      kind: t.kind, accountId: t.accountId, cardId: t.cardId, destAccountId: t.destAccountId, categoryId: t.categoryId,
      description: (t.description.trim() || fallback).slice(0, 60).trim(), notes: t.notes, unit: 'mes', every: 1,
      startDate: t.date, endDate: null, auto, amountCents: t.amountCents
    })
    assertValid(db, input, today)
    const id = insertRecurrence(db, input, { generatedThrough: t.date })
    insertAmounts(db, id, [{ fromDate: input.startDate, amountCents: input.amountCents }])
    db.run('UPDATE transactions SET recurrence_id = ?, recurrence_date = ? WHERE id = ?', id, t.date, t.id)
    return generateNow(db, id, today)
  })
}

/**
 * Exclui a recorrência. Com `removeUnpaid`, as linhas pendentes dela são apagadas (e devolvidas); as outras
 * ficam, desligadas pelo banco (`SET NULL`), com a data da ocorrência. Devolve tudo para desfazer.
 */
export function removeRecurrence(db: Db, id: number, removeUnpaid: boolean): RecurrenceRemoval {
  return db.transaction(() => {
    const recurrence = getRecurrence(db, id)
    const linked = allTransactions(db).filter((t) => t.recurrence?.id === id)
      .sort((a, b) => (a.recurrence!.date === b.recurrence!.date ? a.id - b.id : a.recurrence!.date < b.recurrence!.date ? -1 : 1))
    const removed = removeUnpaid === true ? linked.filter((t) => t.status === 'pendente') : []
    for (const t of removed) db.run('DELETE FROM transactions WHERE id = ?', t.id) // etiquetas em cascata
    db.run('DELETE FROM recurrences WHERE id = ?', id) // passos em cascata; linhas desligadas
    return { recurrence, removed, unlinked: linked.filter((t) => !removed.includes(t)).map((t) => t.id) }
  })
}

/** Confere o que vai voltar: a forma (referências arquivadas valem, são as dela), passos, cursor e marcas. */
function restoreErrors(db: Db, r: Recurrence): string[] {
  const amounts = Array.isArray(r.amounts) ? r.amounts : []
  const first = amounts.reduce<AmountStep | null>((a, b) => (a === null || b.fromDate < a.fromDate ? b : a), null)
  const errors = new Set<string>(validateRecurrence({ ...r, amountCents: first?.amountCents ?? 0 }, {
    accounts: listAccounts(db), categories: listCategories(db), cards: listCards(db), today: r.startDate, stored: r
  }))
  const dates = new Set(amounts.map((a) => a.fromDate))
  if (!amounts.length || dates.size !== amounts.length || amounts.some((a) => typeof a.fromDate !== 'string' || !isTxDate(a.fromDate) ||
    !Number.isInteger(a.amountCents) || a.amountCents < 1 || a.amountCents > MAX_CENTS)) errors.add('valor')
  if (r.generatedThrough !== null && (typeof r.generatedThrough !== 'string' || !isISODate(r.generatedThrough))) errors.add('inicio')
  if (typeof r.paused !== 'boolean' || typeof r.auto !== 'boolean' || (r.cardId != null && !r.auto)) errors.add('frequencia')
  return [...errors]
}

/** Recorrência viva igual à do pacote (tipo, referências, nome, frequência, início, automática); a de mesmo id primeiro. */
function sameRecurrence(db: Db, r: Recurrence): Recurrence | null {
  const found = db.get<{ id: number }>(
    `SELECT id FROM recurrences
     WHERE kind = ? AND account_id IS ? AND card_id IS ? AND dest_account_id IS ? AND category_id IS ? AND description = ?
       AND unit = ? AND every = ? AND start_date = ? AND auto = ?
     ORDER BY id = ? DESC, id LIMIT 1`,
    r.kind, r.accountId ?? null, r.cardId ?? null, r.destAccountId ?? null, r.categoryId ?? null,
    typeof r.description === 'string' ? r.description.trim() : null, r.unit, r.every, r.startDate, r.auto ? 1 : 0, r.id
  )
  return found ? getRecurrence(db, found.id) : null
}

/**
 * Desfaz `removeRecurrence` numa transação: a recorrência volta (com o mesmo id se livre), com passos de
 * valor, cursor e marcas; as linhas apagadas voltam por `restoreMany` (mesmos ids quando livres) e as
 * desligadas são religadas se ainda existirem soltas e a data não tiver sido ocupada. Idempotente pelo
 * conteúdo: se já existe uma recorrência igual à do pacote (um desfazer repetido), ela é devolvida como
 * está e nada é criado — nunca duas recorrências cobrando a mesma conta fixa.
 */
export function restoreRecurrence(db: Db, removal: RecurrenceRemoval): Recurrence {
  return db.transaction(() => {
    const r = removal.recurrence
    const existing = sameRecurrence(db, r)
    if (existing) return existing
    const errors = restoreErrors(db, r)
    if (errors.length) throw new ValidationError(errors)
    const free = !db.get('SELECT 1 AS x FROM recurrences WHERE id = ?', r.id)
    const id = insertRecurrence(db, { ...r, notes: typeof r.notes === 'string' ? r.notes : '' },
      { id: free ? r.id : undefined, paused: r.paused, generatedThrough: r.generatedThrough })
    insertAmounts(db, id, r.amounts)
    restoreMany(db, removal.removed.map((t) => (t.recurrence?.id === r.id ? { ...t, recurrence: { ...t.recurrence, id } } : t)))
    for (const txId of removal.unlinked) {
      db.run(
        `UPDATE transactions SET recurrence_id = ? WHERE id = ? AND recurrence_id IS NULL AND recurrence_date IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM transactions o WHERE o.recurrence_id = ? AND o.recurrence_date = transactions.recurrence_date)`,
        id, txId, id
      )
    }
    return getRecurrence(db, id)
  })
}
