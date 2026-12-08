import type { Db } from '../db/connection'
import { addDays, isISODate, isTxDate, type ISODate } from '@shared/dates'
import type {
  Account, AmountStep, Card, Category, Recurrence, RecurrenceInput, RecurrenceMove, RecurrencePatch, RecurrenceRemoval, RecurrenceState,
  RecurrenceUnit, RecurrenceView, Transaction, TxKind
} from '@shared/types'
import { MAX_CENTS } from '@shared/money'
import { AmountDateError, ValidationError, validateRecurrence, type RecurrenceError, type TxError } from '@shared/validate'
import { amountOn, dueForGeneration, nextOccurrence, occurrences, type Schedule } from '@core/recurrence'
import { invoiceMonthFor } from '@core/cycle'
import { ExpectedError, NotFoundError } from './errors'
import { listAccounts } from './accounts'
import { listCategories } from './categories'
import { ensureInvoice, listCards, listInvoices } from './cards'
import { allTransactions, createTransaction, restoreMany } from './transactions'
import { keepSequenceAbove, nextInSequence } from './sequence'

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

/**
 * Motivo mostrado quando o cursor guardado não é uma data (arquivo mexido de fora) ou está depois de hoje
 * (o relógio voltou no tempo depois de cobrar): a geração fica em espera, e o estado some sozinho quando a data
 * de hoje alcança o cursor; `repairRecurrence` sai antes disso.
 */
export const ATTENTION_REASON =
  'O relógio do computador voltou no tempo. As cobranças ficam em espera até a data voltar ao normal.'
const badCursor = (c: unknown): boolean => c !== null && (typeof c !== 'string' || !isISODate(c))
/** Cursor que pede atenção: inválido, ou válido mas depois de hoje. */
const needsAttention = (c: unknown, today: ISODate): boolean => badCursor(c) || (typeof c === 'string' && c > today)

/** Cursores quebrados já avisados no log neste processo (cada um aparece uma vez, não a cada leitura). */
const reported = new Set<string>()
function reportBroken(id: number, cursor: unknown): void {
  const key = `${id}:${String(cursor)}`
  if (reported.has(key)) return
  reported.add(key)
  console.error(`recorrências: a recorrência ${id} tem a data de controle ${String(cursor)}; fica parada até ser reparada`)
}

/**
 * As recorrências não encerradas que estão paradas: por referência arquivada (o motivo dela) ou por cursor
 * que pede atenção (`ATTENTION_REASON`, que vence), qualquer que seja o cursor. Uma consulta.
 */
function blockedList(db: Db, today: ISODate): { id: number; reason: string }[] {
  const rows = db.all<{ id: number; gt: unknown; an: string | null; aa: number | null; dn: string | null; da: number | null
    cn: string | null; ca: number | null; gn: string | null; ga: number | null }>(
    `SELECT r.id, r.generated_through AS gt, a.name AS an, a.archived AS aa, d.name AS dn, d.archived AS da,
       c.name AS cn, c.archived AS ca, g.name AS gn, g.archived AS ga
     FROM recurrences r
       LEFT JOIN accounts a ON a.id = r.account_id
       LEFT JOIN accounts d ON d.id = r.dest_account_id
       LEFT JOIN cards c ON c.id = r.card_id
       LEFT JOIN categories g ON g.id = r.category_id
     WHERE (r.end_date IS NULL OR r.end_date >= ?)
       AND (a.archived = 1 OR d.archived = 1 OR c.archived = 1 OR g.archived = 1 OR (r.generated_through IS NOT NULL
         AND (date(r.generated_through) IS NOT r.generated_through OR r.generated_through > ?)))
     ORDER BY r.id`,
    today, today
  )
  const ref = (name: string | null, archived: number | null): Ref => (name === null ? undefined : { name, archived: archived === 1 })
  return rows.map((x) => {
    if (needsAttention(x.gt, today)) {
      reportBroken(x.id, x.gt)
      return { id: x.id, reason: ATTENTION_REASON }
    }
    return { id: x.id, reason: archivedReason(ref(x.an, x.aa), ref(x.dn, x.da), ref(x.cn, x.ca), ref(x.gn, x.ga))! }
  })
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
 * (nada fica gravado). Cursor inválido no banco: nada é gerado nem gravado (o guardado fica, à espera de
 * `repairRecurrence`); assim pausar, encerrar e excluir continuam funcionando nela.
 */
function generateOne(db: Db, r: Recurrence, refs: Refs, today: ISODate): number {
  if (!isISODate(today)) throw new Error(`recorrência ${r.id}: data de hoje inválida (${String(today)})`)
  const cursor = r.generatedThrough
  if (cursor !== null && (typeof cursor !== 'string' || !isISODate(cursor))) return 0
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
 * segura as outras). Nunca lança: falhas vão para o log e para `failed`. `blocked` traz todas as não
 * encerradas paradas por arquivamento e as que pedem atenção (`ATTENTION_REASON`: cursor inválido ou depois
 * de hoje; cursor mantido, nada gerado, avisadas no log uma vez por processo).
 * Em dia (o caso comum), duas consultas; no primeiro uso de um dia novo, cerca de uma por recorrência
 * mais três por cobrança criada.
 */
export function runGeneration(db: Db, today: ISODate): GenerationSummary {
  const summary: GenerationSummary = { created: 0, blocked: [], failed: [] }
  try {
    if (typeof today !== 'string' || !isISODate(today)) throw new Error(`data de hoje inválida (${String(today)})`)
    // As paradas (arquivadas e as que pedem atenção) vêm desta consulta; as de cursor quebrado não entram
    // na seguinte, então não custam nada a mais a cada leitura.
    summary.blocked = blockedList(db, today)
    const rows = db.all<RecRow>(
      `SELECT ${COLUMNS} FROM recurrences
       WHERE generated_through IS NULL OR (generated_through < ? AND date(generated_through) IS generated_through)
       ORDER BY id`,
      today
    )
    if (!rows.length) return summary
    const amounts = amountsBy(db)
    const refs = loadRefs(db)
    for (const row of rows) {
      const r = toRecurrence(row, amounts.get(row.id) ?? [])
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
 * Chamar logo ANTES de arquivar uma conta, cartão ou categoria. Roda a geração normal enquanto a referência
 * ainda está ativa: tudo o que vence até hoje, inclusive a cobrança do próprio dia do arquivamento, é
 * cobrado (uma vez). Depois de arquivar, a recorrência fica bloqueada e os dias seguintes não são cobrados.
 * Par com `prepareUnarchive`.
 */
export function prepareArchive(db: Db, today: ISODate): void {
  runGeneration(db, today)
}

/**
 * Chamar logo ANTES de desarquivar uma conta, cartão ou categoria. Roda a geração com a recorrência ainda
 * bloqueada: o cursor anda pela regra do bloqueio (até hoje, ou até ontem quando hoje tem cobrança), e o
 * período bloqueado nunca é cobrado depois, mesmo que a geração não tenha rodado em todos os dias dele.
 * Desarquivando no dia de uma cobrança, ela ainda entra (uma vez). Par com `prepareArchive`.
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

/** Contador dos ids de recorrência: nunca volta atrás, então um id excluído nunca é dado a outra. */
const ID_KEY = 'interno.proximaRecorrencia'
const idFloor = (db: Db) => () => db.get<{ n: number }>(
  `SELECT MAX(COALESCE((SELECT MAX(id) FROM recurrences), 0),
              COALESCE((SELECT MAX(recurrence_id) FROM transactions), 0)) + 1 AS n`
)!.n

/** Grava a recorrência com um id novo do contador, ou com `extra.id` (restaurar: o id dela, nunca dado a outra). */
function insertRecurrence(db: Db, i: RecurrencePatch, extra: { id?: number; paused?: boolean; generatedThrough?: ISODate | null } = {}): number {
  const id = extra.id ?? nextInSequence(db, ID_KEY, idFloor(db))
  db.run(
    `INSERT INTO recurrences (id, kind, account_id, card_id, dest_account_id, category_id, description, notes,
       unit, every, start_date, end_date, auto, paused, generated_through)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, i.kind, i.accountId ?? null, i.cardId ?? null, i.destAccountId ?? null, i.categoryId ?? null,
    i.description.trim(), i.notes, i.unit, i.every, i.startDate, i.endDate ?? null, i.auto ? 1 : 0, extra.paused ? 1 : 0,
    extra.generatedThrough ?? null
  )
  if (extra.id !== undefined) keepSequenceAbove(db, ID_KEY, id)
  return id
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
    const blocked = needsAttention(r.generatedThrough, today) ? ATTENTION_REASON : blockedReason(r, refs)
    const state: RecurrenceState = r.endDate !== null && r.endDate < today ? 'encerrada' : r.paused || blocked !== null ? 'pausada' : 'ativa'
    let nextDate: ISODate | null = null
    if (state !== 'encerrada') {
      let after = r.generatedThrough ?? addDays(r.startDate, -1)
      if (state === 'pausada' && after < yesterday) after = yesterday
      if (badCursor(after)) after = yesterday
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
  if (lastDate === null && r.endDate !== null && r.endDate < today && !badCursor(r.generatedThrough)) {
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
 * Saída para uma recorrência que pede atenção (cursor inválido ou depois de hoje): o cursor vai para ontem.
 * Nada do passado desconhecido é cobrado; a cobrança volta na próxima ocorrência de hoje em diante (a de
 * hoje entra; uma ocorrência que já tem linha é pulada). Recorrência que não pede atenção → 'reparo'.
 */
export function repairRecurrence(db: Db, id: number, today: ISODate): Recurrence {
  return db.transaction(() => {
    const r = getRecurrence(db, id)
    if (typeof today !== 'string' || !isISODate(today) || !needsAttention(r.generatedThrough, today)) {
      throw new ValidationError<RecurrenceError>(['reparo'])
    }
    db.run('UPDATE recurrences SET generated_through = ? WHERE id = ?', yesterdayOf(today), id)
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
    // Cursor quebrado não é reescrito (fica à espera de `repairRecurrence`); só a marca muda.
    if (r.paused && badCursor(r.generatedThrough)) db.run('UPDATE recurrences SET paused = 0 WHERE id = ?', id)
    else if (r.paused) db.run('UPDATE recurrences SET paused = 0, generated_through = ? WHERE id = ?', reopenedCursor(r.generatedThrough, today), id)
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
 * Valor novo a partir de `fromDate`, que tem de ser depois do cursor (a última data já olhada pela geração)
 * e não antes do início → senão `AmountDateError` (código 'valor-data', com `firstAllowed`, a primeira data
 * aceita). Assim o valor de uma data já cobrada nunca muda (nem o total do mês). Uma ocorrência paga antes
 * do dia, depois do cursor, guarda o valor que foi pago: linhas nunca são reescritas. Um passo que começa
 * nessa mesma data permitida é trocado.
 */
export function changeAmount(db: Db, id: number, fromDate: ISODate, amountCents: number): Recurrence {
  return db.transaction(() => {
    const r = getRecurrence(db, id)
    const cursor = r.generatedThrough
    const afterCursor = cursor !== null && isISODate(cursor) ? addDays(cursor, 1) : r.startDate
    const firstAllowed = afterCursor > r.startDate ? afterCursor : r.startDate
    const valueOk = Number.isInteger(amountCents) && amountCents >= 1 && amountCents <= MAX_CENTS
    if (typeof fromDate !== 'string' || !isTxDate(fromDate) || fromDate < firstAllowed) {
      throw new AmountDateError(firstAllowed, valueOk ? [] : ['valor'])
    }
    if (!valueOk) throw new ValidationError<RecurrenceError>(['valor'])
    db.run(
      `INSERT INTO recurrence_amounts (recurrence_id, from_date, amount_cents) VALUES (?, ?, ?)
       ON CONFLICT (recurrence_id, from_date) DO UPDATE SET amount_cents = excluded.amount_cents`,
      id, fromDate, amountCents
    )
    return getRecurrence(db, id)
  })
}

/**
 * "Mudar o dia ou onde cobra" numa transação só: encerra a antiga em `m.lastDate` (regra de `endRecurrence`),
 * cria a nova com a data final da antiga (regra de `createRecurrence`) e passa para ela as mudanças de valor
 * (regra de `changeAmount`). Qualquer recusa desfaz tudo. A antiga que já para em `lastDate` ou antes →
 * 'encerrada': um segundo envio do mesmo pedido nunca cria outra nova. Devolve a nova.
 */
export function moveRecurrence(db: Db, id: number, m: RecurrenceMove, today: ISODate): Recurrence {
  return db.transaction(() => {
    const old = getRecurrence(db, id)
    if (old.endDate !== null && old.endDate <= m.lastDate) {
      throw new ExpectedError('Esta conta fixa já foi encerrada nessa data, e nada foi mudado agora. Feche e abra de novo para ver como ela está.', ['encerrada'])
    }
    assertEndDate(m.lastDate, old.startDate, today)
    applyEnd(db, old, m.lastDate, today)
    generateNow(db, id, today)
    const created = createRecurrence(db, { ...m.input, endDate: old.endDate }, today)
    for (const step of m.steps) changeAmount(db, created.id, step.fromDate, step.amountCents)
    return getRecurrence(db, created.id)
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
    // Lançamento com data futura: o cursor fica em hoje (cursor depois de hoje pede atenção); a ocorrência
    // da data dele já tem a linha ligada e a geração a pula.
    const id = insertRecurrence(db, input, { generatedThrough: t.date < today ? t.date : today })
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

/**
 * Desfaz `removeRecurrence` numa transação. O id de uma recorrência nunca é dado a outra (contador), então
 * a pergunta "já voltou?" é só pelo id:
 * - não existe: volta com o mesmo id, passos de valor, cursor e marcas (o contador fica depois dele);
 * - já existe (um desfazer repetido): é ela mesma; nada é criado.
 * Nos dois casos as linhas apagadas que faltam voltam por `restoreMany` (mesmos ids quando livres; a que
 * já tem a sua ocorrência de volta é pulada) e as desligadas do pacote que continuam soltas, com a data da
 * ocorrência guardada, são religadas se essa data não tiver sido ocupada.
 */
export function restoreRecurrence(db: Db, removal: RecurrenceRemoval): Recurrence {
  return db.transaction(() => {
    const r = removal.recurrence
    if (!Number.isSafeInteger(r.id) || r.id < 1) throw new ValidationError<RecurrenceError>(['frequencia'])
    const id = r.id
    if (!db.get('SELECT 1 AS x FROM recurrences WHERE id = ?', id)) {
      const errors = restoreErrors(db, r)
      if (errors.length) throw new ValidationError(errors)
      insertRecurrence(db, { ...r, notes: typeof r.notes === 'string' ? r.notes : '' },
        { id, paused: r.paused, generatedThrough: r.generatedThrough })
      insertAmounts(db, id, r.amounts)
    }
    const missing = removal.removed.filter((t) => !(t.recurrence?.id === id && hasRow(db, id, t.recurrence.date)))
    if (missing.length) restoreMany(db, missing)
    // Religa só linha do pacote que está solta (sem recorrência) e guarda a data de uma ocorrência: a agenda
    // atual não manda (a linha pode ser de antes de uma mudança de frequência, ou paga antes de um fim novo).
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
