import { isISODate, type PeriodKind } from '@shared/dates'
import { SETTING_KEYS, type AccountInput, type AccountPatch, type CategoryInput, type CategoryPatch, type SettingKey } from '@shared/api'
import type { Transaction, TransactionInput, TxFilter, TxKind, TxStatus } from '@shared/types'
import { NOTES_MAX, SEARCH_MAX, TAG_MAX, TAGS_PER_TX_MAX } from '@shared/limits'
import { ACCOUNT_TYPES, CATEGORY_KINDS } from '@shared/validate'
import { TITLE_BAR_STATES, type TitleBarState } from './title-bar'

// O renderizador não é confiável: tudo o que chega por IPC passa por aqui antes de tocar o banco.
// As funções devolvem objetos novos só com as chaves conhecidas e lançam GuardError se a forma estiver errada.
// Regras de negócio (valor positivo, conta existente...) continuam nos validadores dos repositórios.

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

export function transactionInput(v: unknown): TransactionInput {
  const o = obj(v)
  return {
    kind: oneOf<TxKind>(o.kind, TX_KINDS, 'tipo'),
    status: oneOf<TxStatus>(o.status, TX_STATUS, 'situação'),
    date: date(o.date, 'data'),
    amountCents: num(o.amountCents, 'valor'),
    accountId: nullableId(o.accountId, 'conta'),
    cardId: nullableId(o.cardId, 'cartão'),
    destAccountId: nullableId(o.destAccountId, 'conta de destino'),
    categoryId: nullableId(o.categoryId, 'categoria'),
    description: str(o.description ?? '', 'descrição', LIMITS.description),
    notes: str(o.notes ?? '', 'observações', LIMITS.notes),
    tags: tags(o.tags)
  }
}

/** Lançamento completo, com o id que tinha (para restaurar depois de excluir). */
export function transaction(v: unknown): Transaction {
  const o = obj(v)
  // As colunas de cartão, parcela e recorrência ainda não chegam pela API (Tarefa 9): ficam vazias.
  return {
    id: id(o.id), ...transactionInput(o),
    destCardId: null, invoiceId: null, invoiceMoved: false, installment: null, recurrence: null
  }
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

export function settingKey(v: unknown): SettingKey {
  const k = str(v, 'chave', LIMITS.settingKey)
  if (!(SETTING_KEYS as readonly string[]).includes(k)) bad('chave de configuração')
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
