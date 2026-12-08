import { addDays, isISODate, isTxDate, type ISODate, type PeriodKind } from '@shared/dates'
import { SETTING_KEYS, type AccountInput, type AccountPatch, type CategoryInput, type CategoryPatch, type SettingKey } from '@shared/api'
import type {
  AmountStep, CardInput, CardPatch, Installment, MonthKey, PaymentInput, Recurrence, RecurrenceInput, RecurrenceMove, RecurrencePatch,
  RecurrenceRemoval, RecurrenceUnit, Transaction, TransactionInput, TxFilter, TxKind, TxStatus
} from '@shared/types'
import { CALENDAR_SPAN_MAX, INSTALLMENTS_MAX, NOTES_MAX, RESTORE_ROWS_MAX, SEARCH_MAX, TAG_MAX, TAGS_PER_TX_MAX } from '@shared/limits'
import { ACCOUNT_TYPES, CATEGORY_KINDS, RECURRENCE_UNITS, ValidationError, isMonthKey } from '@shared/validate'
import { ExpectedError } from './repo/errors'
import { TITLE_BAR_STATES, type TitleBarState } from './title-bar'

// O renderizador não é confiável: tudo o que chega por IPC passa por aqui antes de tocar o banco.
// As funções devolvem objetos novos só com as chaves conhecidas e lançam GuardError se a forma estiver errada.
// Regras de negócio (valor positivo, conta existente...) continuam nos validadores dos repositórios: aqui um
// número precisa ser inteiro (centavos, dias, parcelas, frequência), e a faixa certa é conferida lá, com o
// código que a tela entende (`valor`, `fechamento`, `parcelas`...).

export const LIMITS = { notes: NOTES_MAX, tag: TAG_MAX, tags: TAGS_PER_TX_MAX, search: SEARCH_MAX, settingKey: 64, settingValue: 4000, text: 200, description: 1000 } as const

export class GuardError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GuardError'
  }
}

const bad = (what: string): never => { throw new GuardError(`Dados inválidos: ${what}.`) }

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

function obj(v: unknown, what = 'argumento'): Obj {
  if (!isObj(v)) bad(what)
  return v as Obj
}
export function id(v: unknown, what = 'identificador'): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) bad(what)
  return v as number
}
function str(v: unknown, what: string, max: number): string {
  if (typeof v !== 'string' || v.length > max) bad(what)
  return v as string
}
function num(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) bad(what)
  return v as number
}
function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) bad(what)
  return v as T
}
function date(v: unknown, what: string): string {
  if (typeof v !== 'string' || !isISODate(v)) bad(what)
  return v as string
}
const nullableId = (v: unknown, what: string): number | null => (v === null || v === undefined ? null : id(v, what))
/** Inteiro (centavos, dia, parcelas, frequência); a faixa é do validador do repositório. */
function int(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) bad(what)
  return v as number
}
/** Data real na faixa dos lançamentos. */
function txDate(v: unknown, what: string): ISODate {
  if (typeof v !== 'string' || !isTxDate(v)) bad(what)
  return v as ISODate
}
function list(v: unknown, what: string, max: number, min = 0): unknown[] {
  if (!Array.isArray(v) || v.length < min || v.length > max) bad(what)
  return v as unknown[]
}

function present(o: Obj, key: string): boolean { return o[key] !== undefined }

const TX_KINDS = ['despesa', 'receita', 'transferencia'] as const
const TX_STATUS = ['pago', 'pendente'] as const
const PERIOD_KINDS = ['dia', 'semana', 'mes'] as const

export function accountInput(v: unknown): AccountInput {
  const o = obj(v)
  return {
    name: str(o.name, 'nome', LIMITS.text),
    type: oneOf(o.type, ACCOUNT_TYPES, 'tipo'),
    initialBalanceCents: num(o.initialBalanceCents, 'saldo')
  }
}

export function accountPatch(v: unknown): AccountPatch {
  const o = obj(v)
  const p: AccountPatch = {}
  if (present(o, 'name')) p.name = str(o.name, 'nome', LIMITS.text)
  if (present(o, 'type')) p.type = oneOf(o.type, ACCOUNT_TYPES, 'tipo')
  if (present(o, 'initialBalanceCents')) p.initialBalanceCents = num(o.initialBalanceCents, 'saldo')
  if (present(o, 'archived')) { if (typeof o.archived !== 'boolean') bad('arquivada'); p.archived = o.archived as boolean }
  return p
}

const artKey = (v: unknown): string | null => (v === null ? null : str(v, 'arte', LIMITS.settingKey))

export function categoryInput(v: unknown): CategoryInput {
  const o = obj(v)
  return {
    name: str(o.name, 'nome', LIMITS.text),
    kind: oneOf(o.kind, CATEGORY_KINDS, 'tipo'),
    parentId: nullableId(o.parentId, 'categoria mãe'),
    artKey: present(o, 'artKey') ? artKey(o.artKey) : null
  }
}

export function categoryPatch(v: unknown): CategoryPatch {
  const o = obj(v)
  const p: CategoryPatch = {}
  if (present(o, 'name')) p.name = str(o.name, 'nome', LIMITS.text)
  if (present(o, 'parentId')) p.parentId = nullableId(o.parentId, 'categoria mãe')
  if (present(o, 'artKey')) p.artKey = artKey(o.artKey)
  if (present(o, 'archived')) { if (typeof o.archived !== 'boolean') bad('arquivada'); p.archived = o.archived as boolean }
  return p
}

function tags(v: unknown): string[] {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.length > LIMITS.tags) bad('etiquetas')
  return (v as unknown[]).map((t) => {
    if (typeof t !== 'string' || t.trim().length < 1 || t.trim().length > LIMITS.tag) bad('etiqueta')
    return t as string
  })
}

/** Campos comuns ao lançamento novo e ao gravado. */
function txFields(o: Obj): Omit<TransactionInput, 'invoiceMonth' | 'installments'> {
  return {
    kind: oneOf<TxKind>(o.kind, TX_KINDS, 'tipo'),
    status: oneOf<TxStatus>(o.status, TX_STATUS, 'situação'),
    date: date(o.date, 'data'),
    amountCents: int(o.amountCents, 'valor'),
    accountId: nullableId(o.accountId, 'conta'),
    cardId: nullableId(o.cardId, 'cartão'),
    destAccountId: nullableId(o.destAccountId, 'conta de destino'),
    categoryId: nullableId(o.categoryId, 'categoria'),
    description: str(o.description ?? '', 'descrição', LIMITS.description),
    notes: str(o.notes ?? '', 'observações', LIMITS.notes),
    tags: tags(o.tags)
  }
}

/** Lançamento novo ou editado: no cartão, também a fatura escolhida e as parcelas (só ao criar). */
export function transactionInput(v: unknown): TransactionInput {
  const o = obj(v)
  const i: TransactionInput = txFields(o)
  if (o.invoiceMonth !== undefined) i.invoiceMonth = o.invoiceMonth === null ? null : monthKey(o.invoiceMonth, 'fatura')
  if (o.installments !== undefined) i.installments = int(o.installments, 'parcelas')
  return i
}

function installment(v: unknown): Installment | null {
  if (v === null || v === undefined) return null
  const o = obj(v, 'parcela')
  const count = int(o.count, 'parcelas')
  const number = int(o.number, 'parcela')
  if (count < 2 || count > INSTALLMENTS_MAX || number < 1 || number > count) bad('parcela')
  return { group: id(o.group, 'grupo de parcelas'), number, count }
}

function recurrenceLink(v: unknown): Transaction['recurrence'] {
  if (v === null || v === undefined) return null
  const o = obj(v, 'recorrência')
  return { id: id(o.id, 'recorrência'), date: txDate(o.date, 'data da recorrência') }
}

/** Lançamento completo, com o id, a fatura, a parcela e a recorrência que tinha (para restaurar depois de excluir). */
export function transaction(v: unknown): Transaction {
  const o = obj(v)
  return {
    id: id(o.id), ...txFields(o),
    destCardId: nullableId(o.destCardId, 'cartão de destino'),
    invoiceId: nullableId(o.invoiceId, 'fatura'),
    invoiceMoved: o.invoiceMoved === undefined ? false : bool(o.invoiceMoved, 'fatura movida'),
    installment: installment(o.installment),
    recurrence: recurrenceLink(o.recurrence)
  }
}

/** Linhas devolvidas por uma exclusão em grupo (até INSTALLMENTS_MAX), para desfazer. */
export function transactions(v: unknown): Transaction[] {
  return list(v, 'lançamentos', INSTALLMENTS_MAX, 1).map(transaction)
}

/** Mover para a fatura anterior (-1) ou seguinte (1). */
export function direction(v: unknown): -1 | 1 {
  if (v !== -1 && v !== 1) bad('direção')
  return v as -1 | 1
}

export function monthKey(v: unknown, what = 'mês'): MonthKey {
  if (!isMonthKey(v)) bad(what)
  return v as MonthKey
}

export function cardInput(v: unknown): CardInput {
  const o = obj(v)
  return {
    name: str(o.name, 'nome', LIMITS.text),
    limitCents: int(o.limitCents, 'limite'),
    closingDay: int(o.closingDay, 'dia de fechamento'),
    dueDay: int(o.dueDay, 'dia de vencimento'),
    payAccountId: nullableId(o.payAccountId, 'conta que paga'),
    artKey: o.artKey === undefined ? null : artKey(o.artKey)
  }
}

export function cardPatch(v: unknown): CardPatch {
  const o = obj(v)
  const p: CardPatch = {}
  if (present(o, 'name')) p.name = str(o.name, 'nome', LIMITS.text)
  if (present(o, 'limitCents')) p.limitCents = int(o.limitCents, 'limite')
  if (present(o, 'closingDay')) p.closingDay = int(o.closingDay, 'dia de fechamento')
  if (present(o, 'dueDay')) p.dueDay = int(o.dueDay, 'dia de vencimento')
  if (present(o, 'payAccountId')) p.payAccountId = nullableId(o.payAccountId, 'conta que paga')
  if (present(o, 'artKey')) p.artKey = artKey(o.artKey)
  if (present(o, 'archived')) p.archived = bool(o.archived, 'arquivado')
  return p
}

/** Pagamento de fatura. Data depois de `today` é recusada aqui também, com o código da validação. */
export function paymentInput(v: unknown, today: ISODate): PaymentInput {
  const o = obj(v)
  const p: PaymentInput = {
    cardId: id(o.cardId, 'cartão'), invoiceId: id(o.invoiceId, 'fatura'), accountId: id(o.accountId, 'conta'),
    amountCents: int(o.amountCents, 'valor'), date: txDate(o.date, 'data')
  }
  if (p.date > today) throw new ValidationError(['data'])
  return p
}

/** Pagamento antecipado de uma ocorrência de recorrência. */
export function settlement(v: unknown): { date: ISODate; accountId: number } {
  const o = obj(v)
  return { date: txDate(o.date, 'data'), accountId: id(o.accountId, 'conta') }
}

const nullableDate = (v: unknown, what: string): ISODate | null => (v === null || v === undefined ? null : txDate(v, what))

export function recurrencePatch(v: unknown): RecurrencePatch {
  const o = obj(v)
  return {
    kind: oneOf<TxKind>(o.kind, TX_KINDS, 'tipo'),
    accountId: nullableId(o.accountId, 'conta'),
    cardId: nullableId(o.cardId, 'cartão'),
    destAccountId: nullableId(o.destAccountId, 'conta de destino'),
    categoryId: nullableId(o.categoryId, 'categoria'),
    description: str(o.description, 'nome', LIMITS.text),
    notes: str(o.notes ?? '', 'observações', LIMITS.notes),
    unit: oneOf<RecurrenceUnit>(o.unit, RECURRENCE_UNITS, 'frequência'),
    every: int(o.every, 'frequência'),
    startDate: txDate(o.startDate, 'início'),
    endDate: nullableDate(o.endDate, 'fim'),
    auto: bool(o.auto, 'lançar automaticamente')
  }
}

export function recurrenceInput(v: unknown): RecurrenceInput {
  return { ...recurrencePatch(v), amountCents: int(obj(v).amountCents, 'valor') }
}

function amountSteps(v: unknown, min = 1): AmountStep[] {
  return list(v, 'valores', RESTORE_ROWS_MAX, min).map((s) => {
    const o = obj(s, 'valor')
    return { fromDate: txDate(o.fromDate, 'data do valor'), amountCents: int(o.amountCents, 'valor') }
  })
}

/** "Mudar o dia": a última data da antiga, a nova (sem data final: ela leva a da antiga) e as mudanças de valor. */
export function recurrenceMove(v: unknown): RecurrenceMove {
  const o = obj(v)
  const { endDate: _end, ...input } = recurrenceInput({ ...obj(o.input, 'nova conta fixa'), endDate: null })
  return { lastDate: txDate(o.lastDate, 'última cobrança'), input, steps: amountSteps(o.steps, 0) }
}

function recurrence(v: unknown): Recurrence {
  const o = obj(v, 'recorrência')
  return {
    id: id(o.id, 'recorrência'), ...recurrencePatch(o),
    paused: bool(o.paused, 'pausada'),
    generatedThrough: o.generatedThrough === null || o.generatedThrough === undefined ? null : date(o.generatedThrough, 'cursor'),
    amounts: amountSteps(o.amounts)
  }
}

/** O pacote devolvido por `recurrences.remove`, para desfazer. Grande demais → erro com frase própria. */
export function recurrenceRemoval(v: unknown): RecurrenceRemoval {
  const o = obj(v)
  for (const key of ['removed', 'unlinked']) {
    if (Array.isArray(o[key]) && (o[key] as unknown[]).length > RESTORE_ROWS_MAX) {
      throw new ExpectedError(
        `Esta exclusão mexeu em mais de ${RESTORE_ROWS_MAX.toLocaleString('pt-BR')} lançamentos e não dá para desfazer de uma vez. A recorrência pode ser criada de novo; os lançamentos que ficaram continuam na lista.`,
        ['desfazer-grande']
      )
    }
  }
  return {
    recurrence: recurrence(o.recurrence),
    removed: list(o.removed, 'lançamentos', RESTORE_ROWS_MAX).map(transaction),
    unlinked: list(o.unlinked, 'lançamentos', RESTORE_ROWS_MAX).map((x) => id(x, 'lançamento'))
  }
}

/** Faixa do calendário: datas reais, em ordem, de até CALENDAR_SPAN_MAX dias (contando as duas pontas). */
/** Opções do calendário: só `days` (sim/não), que pede o total de cada dia até hoje. Ausente = sem os totais. */
export function calendarOptions(v: unknown): { days: boolean } {
  if (v === undefined) return { days: false }
  const o = obj(v, 'opções do calendário')
  if (Object.keys(o).some((k) => k !== 'days')) bad('opções do calendário')
  return { days: flag(o.days, 'dias') }
}

export function calendarRange(from: unknown, to: unknown): { from: ISODate; to: ISODate } {
  const f = txDate(from, 'data inicial')
  const t = txDate(to, 'data final')
  if (t < f || addDays(f, CALENDAR_SPAN_MAX - 1) < t) bad('período do calendário')
  return { from: f, to: t }
}

function count(v: unknown, what: string, min: number): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) bad(what)
  return v as number
}

export function txFilter(v: unknown): TxFilter {
  if (v === undefined || v === null) return {}
  const o = obj(v, 'filtro')
  const f: TxFilter = {}
  if (present(o, 'from')) f.from = date(o.from, 'data inicial')
  if (present(o, 'to')) f.to = date(o.to, 'data final')
  if (present(o, 'accountId')) f.accountId = id(o.accountId, 'conta')
  if (present(o, 'categoryId')) f.categoryId = id(o.categoryId, 'categoria')
  if (present(o, 'cardId')) f.cardId = id(o.cardId, 'cartão')
  if (present(o, 'invoiceId')) f.invoiceId = id(o.invoiceId, 'fatura')
  if (present(o, 'tag')) f.tag = str(o.tag, 'etiqueta', LIMITS.tag)
  if (present(o, 'kind')) f.kind = oneOf<TxKind>(o.kind, TX_KINDS, 'tipo')
  if (present(o, 'status')) f.status = oneOf<TxStatus>(o.status, TX_STATUS, 'situação')
  if (present(o, 'search')) f.search = str(o.search, 'busca', LIMITS.search)
  if (present(o, 'limit')) f.limit = count(o.limit, 'limite', 1)
  if (present(o, 'offset')) f.offset = count(o.offset, 'deslocamento', 0)
  return f
}

/** Nome de etiqueta: texto de 1 a 40 caracteres (sem contar espaços nas pontas). */
export function tagName(v: unknown, what = 'etiqueta'): string {
  if (typeof v !== 'string' || v.trim().length < 1 || v.trim().length > LIMITS.tag) bad(what)
  return v as string
}

/** Sim/não opcional (ausente vale não). */
export function flag(v: unknown, what: string): boolean {
  return v === undefined ? false : bool(v, what)
}

/** Sim/não obrigatório. */
export function bool(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') bad(what)
  return v as boolean
}

export function periodKind(v: unknown): PeriodKind { return oneOf<PeriodKind>(v, PERIOD_KINDS, 'período') }
export function isoDate(v: unknown): string { return date(v, 'data') }
/** Data opcional (ausente ou nula vira null), na faixa dos lançamentos. */
export function optionalDate(v: unknown, what = 'data'): ISODate | null { return nullableDate(v, what) }
/** Data na faixa dos lançamentos. */
export function day(v: unknown, what = 'data'): ISODate { return txDate(v, what) }
/** Inteiro (centavos): a faixa é do repositório. */
export function cents(v: unknown, what = 'valor'): number { return int(v, what) }

export function settingKey(v: unknown): SettingKey {
  const k = str(v, 'chave', LIMITS.settingKey)
  // Chaves `interno.*` (contadores dos repositórios) nunca passam pela ponte, nem se entrarem na lista por engano.
  if (k.startsWith('interno.') || !(SETTING_KEYS as readonly string[]).includes(k)) bad('chave de configuração')
  return k as SettingKey
}
export function settingValue(v: unknown): string { return str(v, 'valor', LIMITS.settingValue) }

export function titleBarState(v: unknown): TitleBarState { return oneOf(v, TITLE_BAR_STATES, 'faixa da janela') }

/**
 * Só a própria janela do app: em desenvolvimento o servidor de dev (mesma origem), no app empacotado
 * o arquivo index.html (mesmo caminho, ignorando ? e #).
 */
export function isAppUrl(url: string, app: { devUrl?: string; fileUrl: string }): boolean {
  try {
    const u = new URL(url)
    if (app.devUrl) return u.origin !== 'null' && u.origin === new URL(app.devUrl).origin
    const f = new URL(app.fileUrl)
    return u.protocol === 'file:' && u.pathname === f.pathname
  } catch {
    return false
  }
}

/**
 * Caminho de arquivo vindo do renderizador: só vale se for exatamente o que o processo principal
 * guardou depois do diálogo de abrir (nunca um texto qualquer).
 */
export function chosenPath(v: unknown, remembered: string | null): string {
  if (typeof v !== 'string' || remembered === null || v !== remembered) bad('arquivo escolhido')
  return v as string
}

/** Caminho de cópia automática: só um dos que a lista atual devolve. */
export function listedPath(v: unknown, listed: readonly string[]): string {
  if (typeof v !== 'string' || !listed.includes(v)) bad('cópia automática')
  return v as string
}
