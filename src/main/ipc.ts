import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { todayLocal } from '@shared/dates'
import type { Result } from '@shared/api'
import { bestCopy, FRESH_START_REASONS, type PickResult } from '@shared/backup'
import { GENERIC_ERROR } from '@shared/limits'
import { AmountDateError, ValidationError } from '@shared/validate'
import { accountBalance } from '@core/balances'
import type { Db } from './db/connection'
import { listAutoBackups } from './backup/auto'
import { transactionsCsv } from './backup/csv'
import { exportBackup } from './backup/export'
import { isInside, removeWithSideFiles, renameRetrying, tempBeside, touchesLive } from './backup/files'
import { assertImportable, BackupRefusedError, DataAtRiskError, importBackup, inspectBackup, ReplaceUndoneError } from './backup/import'
import { countKeptCopies } from './backup/kept'
import { recoverFromBackup, startFresh } from './backup/recover'
import { MaintenanceError, type DataHost } from './data-host'
import { createAccount, listAccounts, updateAccount } from './repo/accounts'
import {
  CategoryInUseError, categoryUsage, type CategoryUsage, createCategory, listCategories, removeCategory, setCategoryArchived, updateCategory
} from './repo/categories'
import { ExpectedError, InvalidDestinationError, NotFoundError } from './repo/errors'
import { createCard, getCard, updateCard } from './repo/cards'
import {
  changeAmount, createRecurrence, endRecurrence, fromTransaction, generateDue, moveRecurrence, prepareArchive, prepareUnarchive, removeRecurrence,
  repairRecurrence, restoreRecurrence, setPaused, settleOccurrence, updateRecurrence
} from './repo/recurrences'
import { calendar, cardInvoices, cardPaymentPreview, cardSummaries, dashboard, invoiceOptions, recurrenceSummaries } from './views'
import { getSetting, setSetting } from './repo/settings'
import { listTagsWithUsage, removeTag, renameTag, TagExistsError } from './repo/tags'
import {
  allTransactions, createTransaction, daySums, listTags, listTransactions, moveToInvoice, payInvoice, removeGroup, removeTransaction, restoreMany,
  restoreTransaction, updateGroup, updateTransaction
} from './repo/transactions'
import * as guard from './ipc-guards'
import { applyTitleBar } from './title-bar'

type Handler = (...args: unknown[]) => unknown

const GENERIC = GENERIC_ERROR

const CODE_TEXT: Record<string, string> = {
  valor: 'o valor precisa ser maior que zero', data: 'a data é inválida', conta: 'a conta é inválida',
  destino: 'a conta de destino é inválida', categoria: 'a categoria é inválida', descricao: 'a descrição é longa demais',
  nome: 'o nome é inválido', tipo: 'o tipo é inválido', saldo: 'o saldo inicial é inválido', pai: 'a categoria mãe é inválida',
  cartao: 'o cartão é inválido ou está arquivado', fatura: 'a fatura escolhida não serve para essa data ou esse lançamento',
  parcelas: 'o número de parcelas é inválido (de 2 a 24, só em compra nova no cartão e com pelo menos 1 centavo por parcela)',
  limite: 'o limite é inválido', fechamento: 'o dia de fechamento precisa ser de 1 a 31', vencimento: 'o dia de vencimento precisa ser de 1 a 31',
  arte: 'a arte escolhida não existe', frequencia: 'a frequência é inválida', inicio: 'a data de início é inválida ou antiga demais',
  fim: 'a data de fim é inválida', arquivado: 'arquivado precisa ser sim ou não',
  'valor-data': 'o novo valor só pode valer para cobranças que ainda não foram feitas',
  reparo: 'esta recorrência não precisa de reparo',
  'frequencia-paga': 'a frequência não pode mudar enquanto houver uma cobrança paga antes do dia; desfaça esse pagamento ou crie outra recorrência'
}

/**
 * Erros esperados viram mensagem em português; o resto é registrado e vira `fallback` (por padrão a
 * mensagem genérica, que promete que nada mudou: os canais que trocam o banco passam outra).
 */
function failure(e: unknown, fallback = GENERIC): Result<never> {
  if (e instanceof guard.GuardError) return { ok: false, error: e.message }
  if (e instanceof MaintenanceError) return { ok: false, error: e.message, codes: ['manutencao'] }
  if (e instanceof BackupRefusedError) return { ok: false, error: e.message, codes: [e.reason] }
  if (e instanceof DataAtRiskError) {
    console.error('ipc:', e)
    return { ok: false, error: e.message, codes: ['dados-em-risco'] }
  }
  if (e instanceof ReplaceUndoneError) return { ok: false, error: e.message, codes: ['desfeito'] }
  if (e instanceof AmountDateError) {
    const [y, m, d] = e.firstAllowed.split('-')
    const extra = e.codes.includes('valor') ? ` E ${CODE_TEXT.valor}.` : ''
    return { ok: false, error: `O novo valor só vale para cobranças ainda não feitas: ele pode valer a partir de ${d}/${m}/${y}.${extra}`, codes: e.codes }
  }
  if (e instanceof ValidationError) {
    const motivos = e.codes.map((c) => CODE_TEXT[c] ?? c).join('; ')
    return { ok: false, error: `Confira os dados: ${motivos}.`, codes: e.codes }
  }
  if (e instanceof CategoryInUseError) {
    return { ok: false, error: `Esta categoria tem ${usageWords(e.usage)}. Escolha outra categoria para receber os itens.` }
  }
  if (e instanceof TagExistsError) {
    return { ok: false, error: `Já existe a etiqueta “${e.existing}”. Confirme para juntar as duas.`, codes: ['existe'] }
  }
  if (e instanceof ExpectedError) return { ok: false, error: e.message, codes: e.codes }
  if (e instanceof NotFoundError) return { ok: false, error: 'Esse item já não existe.', codes: ['nao-encontrado'] }
  if (e instanceof InvalidDestinationError) {
    return { ok: false, error: 'Escolha outra categoria de destino: ela precisa ser do mesmo tipo, não pode ser a própria categoria nem uma subcategoria dela e, para receber subcategorias, precisa ser uma categoria principal.', codes: ['destino'] }
  }
  console.error('ipc:', e)
  return { ok: false, error: fallback }
}

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
/** "1 lançamento e 2 contas fixas": só o que existe, no singular ou no plural. */
function usageWords(u: CategoryUsage): string {
  const parts = [
    u.transactions > 0 ? counted(u.transactions, 'lançamento', 'lançamentos') : '',
    u.children > 0 ? counted(u.children, 'subcategoria', 'subcategorias') : '',
    u.recurrences > 0 ? counted(u.recurrences, 'conta fixa', 'contas fixas') : ''
  ].filter(Boolean)
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}` : parts[0]
}

/** Troca a mensagem de um código de validação por uma frase própria daquela ação. */
function explained<T>(fn: () => T, messages: Record<string, string>): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof ValidationError && e.codes.length === 1 && messages[e.codes[0]]) throw new ExpectedError(messages[e.codes[0]], e.codes)
    throw e
  }
}

const REPEAT_TEXT: Record<string, string> = {
  frequencia: 'Este lançamento já se repete: ele já faz parte de uma recorrência.',
  destino: 'Pagamento de fatura não se repete sozinho. Pague cada fatura quando ela fechar.',
  cartao: 'Compra parcelada não se repete: as parcelas já estão lançadas.'
}
const SETTLE_TEXT: Record<string, string> = {
  cartao: 'Recorrência no cartão entra sozinha na fatura no dia; não há o que pagar antes.',
  data: 'Confira as datas: a ocorrência precisa ser uma cobrança futura ainda não lançada, e o pagamento, de hoje ou antes.'
}

/** Para chamadas que devolvem um Result. */
function safe<T>(fn: () => T, fallback?: string): Result<T> {
  try {
    return { ok: true, value: fn() }
  } catch (e) {
    return failure(e, fallback)
  }
}

/** Para chamadas sem Result: a falha vira uma promessa rejeitada com mensagem simples. */
function plain<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof guard.GuardError || e instanceof MaintenanceError) throw new Error(e.message)
    console.error('ipc:', e)
    throw new Error(GENERIC)
  }
}

/** Lógica pura dos canais `grao:<grupo>.<método>`; não depende do Electron. */
export function buildHandlers(getDb: () => Db, now: () => Date = () => new Date()): Record<string, Handler> {
  const today = () => todayLocal(now())

  /** O banco aberto, com as cobranças das recorrências em dia (uma consulta quando já está). */
  const fresh = () => {
    const db = getDb()
    generateDue(db, today())
    return db
  }

  /**
   * Arquivar ou desarquivar conta, cartão ou categoria. Antes de arquivar, a geração cobra o que vence até hoje
   * com a referência ainda ativa (`prepareArchive`); antes de desarquivar, anda o cursor das bloqueadas sem
   * cobrar o período parado (`prepareUnarchive`); depois de desarquivar, a geração normal cobra o que voltou a
   * valer (inclusive a cobrança de hoje).
   */
  function archiving<T>(archived: boolean | undefined, apply: (db: Db) => T): T {
    const db = getDb()
    if (archived === true) prepareArchive(db, today())
    if (archived === false) prepareUnarchive(db, today())
    const result = apply(db)
    if (archived === false) generateDue(db, today())
    return result
  }

  return {
    'grao:accounts.list': () => plain(() => {
      const db = fresh()
      const txs = allTransactions(db)
      const asOf = today()
      return listAccounts(db).map((a) => ({ ...a, balanceCents: accountBalance(a, txs, asOf) }))
    }),
    'grao:accounts.create': (i) => safe(() => createAccount(getDb(), guard.accountInput(i))),
    'grao:accounts.update': (id, patch) => safe(() => {
      const accountId = guard.id(id)
      const p = guard.accountPatch(patch)
      return archiving(p.archived, (db) => updateAccount(db, accountId, p))
    }),

    'grao:categories.list': () => plain(() => listCategories(getDb())),
    'grao:categories.create': (i) => safe(() => createCategory(getDb(), guard.categoryInput(i))),
    'grao:categories.update': (id, patch) => safe(() => {
      const categoryId = guard.id(id)
      const p = guard.categoryPatch(patch)
      return archiving(p.archived, (db) => updateCategory(db, categoryId, p))
    }),
    'grao:categories.setArchived': (id, archived) => safe(() => {
      const categoryId = guard.id(id)
      const value = guard.bool(archived, 'arquivada')
      return archiving(value, (db) => setCategoryArchived(db, categoryId, value))
    }),
    'grao:categories.usage': (id) => safe(() => categoryUsage(getDb(), guard.id(id))),
    'grao:categories.remove': (id, moveToId) =>
      safe(() => removeCategory(getDb(), guard.id(id), moveToId === undefined ? undefined : guard.id(moveToId, 'categoria de destino'))),

    'grao:transactions.list': (f) => plain(() => {
      const filter = guard.txFilter(f)
      return listTransactions(fresh(), filter)
    }),
    'grao:transactions.create': (i) => safe(() => createTransaction(getDb(), guard.transactionInput(i))),
    'grao:transactions.update': (id, i) => safe(() => updateTransaction(getDb(), guard.id(id), guard.transactionInput(i))),
    'grao:transactions.remove': (id) => safe(() => removeTransaction(getDb(), guard.id(id))),
    'grao:transactions.restore': (t) => safe(() => restoreTransaction(getDb(), guard.transaction(t))),
    'grao:transactions.updateGroup': (id, i) => safe(() => updateGroup(getDb(), guard.id(id), guard.transactionInput(i))),
    'grao:transactions.removeGroup': (id) => safe(() => removeGroup(getDb(), guard.id(id))),
    'grao:transactions.restoreMany': (rows) => safe(() => restoreMany(getDb(), guard.transactions(rows))),
    'grao:transactions.daySums': (from, to) => plain(() => {
      const range = guard.calendarRange(from, to)
      return daySums(fresh(), range.from, range.to)
    }),
    'grao:transactions.move': (id, direction) => safe(() => moveToInvoice(getDb(), guard.id(id), guard.direction(direction))),

    'grao:tags.list': () => plain(() => listTags(getDb())),
    'grao:tags.listWithUsage': () => plain(() => listTagsWithUsage(getDb())),
    'grao:tags.rename': (name, newName, merge) =>
      safe(() => renameTag(getDb(), guard.tagName(name), guard.tagName(newName, 'novo nome'), guard.flag(merge, 'juntar'))),
    'grao:tags.remove': (name) => safe(() => removeTag(getDb(), guard.tagName(name))),

    'grao:cards.list': () => plain(() => cardSummaries(fresh(), today())),
    'grao:cards.create': (i) => safe(() => createCard(getDb(), guard.cardInput(i))),
    'grao:cards.update': (id, patch) => safe(() => {
      const cardId = guard.id(id)
      const p = guard.cardPatch(patch)
      return archiving(p.archived, (db) => updateCard(db, cardId, p, today()))
    }),
    'grao:cards.invoices': (cardId) => safe(() => {
      const id = guard.id(cardId, 'cartão')
      const db = fresh()
      return cardInvoices(db, getCard(db, id), today())
    }),
    'grao:cards.choices': (cardId, date) => safe(() => invoiceOptions(getDb(), guard.id(cardId, 'cartão'), guard.day(date))),
    'grao:cards.previewPayment': (cardId, cents, date) => safe(() =>
      cardPaymentPreview(getDb(), guard.id(cardId, 'cartão'), guard.cents(cents), guard.day(date), today())),
    'grao:cards.pay': (p) => safe(() => payInvoice(getDb(), guard.paymentInput(p, today()), today())),

    'grao:recurrences.list': () => plain(() => recurrenceSummaries(fresh(), today())),
    'grao:recurrences.create': (i) => safe(() => createRecurrence(getDb(), guard.recurrenceInput(i), today())),
    'grao:recurrences.update': (id, p) => safe(() => updateRecurrence(getDb(), guard.id(id), guard.recurrencePatch(p), today())),
    'grao:recurrences.setPaused': (id, paused) => safe(() => setPaused(getDb(), guard.id(id), guard.bool(paused, 'pausada'), today())),
    'grao:recurrences.end': (id, lastDate) =>
      safe(() => endRecurrence(getDb(), guard.id(id), guard.optionalDate(lastDate, 'última cobrança'), today())),
    'grao:recurrences.changeAmount': (id, fromDate, amountCents) =>
      safe(() => changeAmount(getDb(), guard.id(id), guard.day(fromDate, 'a partir de'), guard.cents(amountCents))),
    'grao:recurrences.move': (id, plan) =>
      safe(() => moveRecurrence(getDb(), guard.id(id), guard.recurrenceMove(plan), today())),
    'grao:recurrences.repair': (id) => safe(() => repairRecurrence(getDb(), guard.id(id), today())),
    'grao:recurrences.settle': (id, occurrence, pay) => safe(() => explained(() =>
      settleOccurrence(getDb(), guard.id(id), guard.day(occurrence, 'ocorrência'), guard.settlement(pay), today()), SETTLE_TEXT)),
    'grao:recurrences.fromTransaction': (txId, auto) => safe(() => explained(() =>
      fromTransaction(getDb(), guard.id(txId, 'lançamento'), guard.bool(auto, 'lançar automaticamente'), today()), REPEAT_TEXT)),
    'grao:recurrences.remove': (id, removeUnpaid) =>
      safe(() => removeRecurrence(getDb(), guard.id(id), guard.bool(removeUnpaid, 'apagar os pendentes'))),
    'grao:recurrences.restore': (r) => safe(() => restoreRecurrence(getDb(), guard.recurrenceRemoval(r))),

    'grao:calendar.get': (from, to, options) => plain(() => {
      const range = guard.calendarRange(from, to)
      const opts = guard.calendarOptions(options)
      return calendar(fresh(), range.from, range.to, today(), opts)
    }),

    'grao:dashboard.get': (kind, ref) => plain(() => {
      const k = guard.periodKind(kind)
      const r = guard.isoDate(ref)
      return dashboard(fresh(), k, r, today())
    }),

    'grao:settings.get': (key) => plain(() => getSetting(getDb(), guard.settingKey(key))),
    'grao:settings.set': (key, value) => plain(() => setSetting(getDb(), guard.settingKey(key), guard.settingValue(value)))
  }
}

/** Origem permitida: o servidor de dev (em desenvolvimento) ou o index.html empacotado. */
export interface AppOrigin { devUrl?: string; fileUrl: string }

export function isTrustedSender(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>, win: BrowserWindow | null, origin: AppOrigin): boolean {
  if (!win || win.isDestroyed()) return false
  const frame = event.senderFrame
  return (
    event.sender === win.webContents &&
    frame !== null && frame === win.webContents.mainFrame &&
    guard.isAppUrl(frame.url, origin)
  )
}

/** Diálogos e ações de janela de que o backup precisa; nos testes, falsos. */
export interface BackupUi {
  /** Diálogo de salvar; `null` se a pessoa cancelar. */
  chooseSavePath(kind: 'backup' | 'csv', suggestedName: string): Promise<string | null>
  /** Diálogo de abrir um backup; `null` se a pessoa cancelar. */
  chooseBackupFile(): Promise<string | null>
  openFolder(path: string): Promise<void>
  /** Recarrega o renderizador (depois de trocar o banco). */
  reload(): void
}

const NOT_OVER_LIVE = 'Escolha outro nome ou lugar: esse é o arquivo de dados que o Grão está usando.'
const NOT_IN_DATA_DIR = 'Escolha outra pasta: a pasta dos dados do Grão (com as cópias) é cuidada pelo próprio app. Salve, por exemplo, em Documentos ou num pendrive.'
/** Falha sem diagnóstico ao trocar o banco: não dá para prometer que nada mudou. */
const REPLACE_UNKNOWN =
  'Algo deu errado durante a troca dos dados. Antes de trocar, o Grão guarda uma cópia na pasta backups; abra a pasta dos dados para conferir antes de continuar.'
/** O que a tela de recuperação diz depois de uma troca que deixou o arquivo estragado. */
export function atRiskDetail(e: Pick<DataAtRiskError, 'stage' | 'keptAt'>): string {
  if (e.stage === 'importacao') {
    return 'A troca dos dados não terminou e o arquivo de dados ficou estragado. Logo antes, o Grão guardou uma cópia com os seus dados até aquele momento: é a cópia marcada "de logo antes da falha" na lista abaixo. Restaure essa cópia para voltar ao ponto em que você estava.'
  }
  return `A troca não terminou e o arquivo de dados não voltou para o lugar. Ele está guardado na pasta dos dados como ${basename(e.keptAt)}; não apague esse arquivo.`
}
const SAVE_UNKNOWN = 'Não foi possível salvar o arquivo. Os seus dados não foram alterados.'
const STILL_FAILING = 'A cópia foi colocada no lugar, mas o Grão ainda não conseguiu abrir os dados. Tente outra cópia.'

/**
 * Canais de backup e de recuperação. Caminhos de arquivo nunca vêm do renderizador como texto livre:
 * importar só aceita o arquivo escolhido no diálogo (guardado aqui), restaurar só uma cópia da lista.
 */
export function buildBackupHandlers(host: DataHost, ui: BackupUi, now: () => Date = () => new Date()): Record<string, Handler> {
  let picked: string | null = null
  const today = () => todayLocal(now())
  const autoPaths = () => listAutoBackups(host.backupsDir, now()).map((b) => b.path)

  /** Grava no caminho escolhido no diálogo de salvar (que já perguntou se pode substituir). */
  function saveTo(dest: string, write: (temp: string) => void): void {
    if (touchesLive(dest, host.livePath)) throw new guard.GuardError(NOT_OVER_LIVE)
    if (isInside(dest, host.dataDir)) throw new guard.GuardError(NOT_IN_DATA_DIR)
    const temp = tempBeside(dest, now())
    try {
      write(temp)
      renameRetrying(temp, dest)
    } catch (e) {
      removeWithSideFiles(temp)
      throw e
    }
  }

  /**
   * Troca o banco com a conexão fechada. Recarrega a janela quando ela precisa mostrar outra coisa:
   * os dados novos (sucesso) ou a tela de recuperação (o banco não reabriu). Numa falha que não
   * muda nada, não recarrega, para a mensagem de erro continuar à vista.
   */
  function replaceData(work: () => void, options?: { allowFresh?: boolean }): void {
    const wasOpen = host.status() === null
    let error: unknown = null
    try {
      host.swap(work, options)
    } catch (e) {
      error = e
    }
    const isOpen = host.status() === null
    // O arquivo ficou estragado: a tela de recuperação que vem depois da recarga precisa contar o que
    // houve e apontar a cópia de logo antes, senão a mensagem some com a recarga.
    if (error instanceof DataAtRiskError && !isOpen) host.markAtRisk(atRiskDetail(error), error.keptAt)
    if (isOpen !== wasOpen || (isOpen && error === null)) ui.reload()
    if (error !== null) throw error
    if (!isOpen) throw new guard.GuardError(STILL_FAILING)
  }

  async function save(kind: 'backup' | 'csv', name: string, write: (temp: string) => void): Promise<Result<{ path: string }> | null> {
    const dest = await ui.chooseSavePath(kind, name)
    if (!dest) return null
    return safe(() => {
      saveTo(dest, write)
      return { path: dest }
    }, SAVE_UNKNOWN)
  }

  /**
   * Troca pelos dados de um backup com o banco aberto (Configurações › Backup). Uma recusa por dados ilegíveis
   * acontece antes da troca: o banco em uso continua abrindo, e a mensagem diz isso (na recuperação não diria).
   */
  function importOpen(path: string): void {
    try {
      replaceData(() => importBackup({ livePath: host.livePath, backupPath: path, backupsDir: host.backupsDir, now: now() }))
    } catch (e) {
      if (e instanceof ExpectedError && e.codes.includes('dados-ilegiveis') && host.status() === null) {
        throw new ExpectedError(`${e.message} Os dados que estão em uso continuam abrindo.`, e.codes)
      }
      throw e
    }
  }

  /** Diálogo de abrir; o caminho fica guardado aqui e só ele é aceito depois. */
  async function pick(): Promise<{ path: string; result: PickResult } | null> {
    picked = null
    const path = await ui.chooseBackupFile()
    if (!path) return null
    picked = path
    const result: PickResult = touchesLive(path, host.livePath) ? { ok: false, reason: 'banco-atual' } : inspectBackup(path)
    return { path, result }
  }

  /** Com o arquivo em uso por outro programa, nenhuma troca: ela poderia estragá-lo. */
  function notWhileLocked(action: string): void {
    if (host.status()?.reason === 'inacessivel') {
      throw new guard.GuardError(`O arquivo de dados está em uso agora; ${action} poderia estragá-lo. Use "Tentar de novo" depois de fechar o outro programa.`)
    }
  }

  /** O banco está fora do ar (recuperação); só aí valem os canais `recovery.*` que mexem em algo. */
  function inRecovery() {
    const status = host.status()
    if (!status) throw new guard.GuardError('Os dados já estão abertos. Para voltar uma cópia, use Configurações › Backup.')
    return status
  }

  /** Estado da recuperação, exigido pelos canais que trocam o arquivo. */
  function recovering(action: string) {
    const status = inRecovery()
    if (status.reason === 'inacessivel') {
      throw new guard.GuardError(`O arquivo de dados está em uso agora; ${action} poderia estragá-lo. Use "Tentar de novo" depois de fechar o outro programa.`)
    }
    return { status, prefix: status.reason === 'corrompido' ? 'corrompido' : 'anterior' }
  }

  return {
    'grao:backup.export': () => save('backup', `grao-backup-${today()}.grao`, (temp) => exportBackup(host.db(), temp)),
    'grao:backup.exportCsv': () =>
      save('csv', `grao-lancamentos-${today()}.csv`, (temp) => writeFileSync(temp, transactionsCsv(host.db()), 'utf8')),
    'grao:backup.pick': () => pick(),
    'grao:backup.import': (p) => safe(() => {
      notWhileLocked('importar')
      const path = guard.chosenPath(p, picked)
      picked = null
      assertImportable(path, host.livePath) // recusa sem fechar o banco
      importOpen(path)
    }, REPLACE_UNKNOWN),
    'grao:backup.listAuto': () => plain(() => listAutoBackups(host.backupsDir, now())),
    'grao:backup.restoreAuto': (p) => safe(() => {
      notWhileLocked('restaurar')
      const path = guard.listedPath(p, autoPaths())
      assertImportable(path, host.livePath)
      importOpen(path)
    }, REPLACE_UNKNOWN),
    /** Quantas cópias além das automáticas (de antes de importar, restaurar ou atualizar). */
    'grao:backup.otherCopies': () => plain(() => countKeptCopies(host.dataDir, host.backupsDir)),
    'grao:backup.folder': () => host.dataDir,
    'grao:backup.openFolder': () => ui.openFolder(host.dataDir),

    // Recuperação: funciona sem banco aberto e só enquanto a abertura estiver falhando.
    'grao:recovery.status': () => host.status(),
    'grao:recovery.retry': () => plain(() => {
      inRecovery() // com o banco aberto, "tentar de novo" fecharia e reabriria à toa
      host.start()
      const status = host.status()
      if (!status) ui.reload()
      return status
    }),
    'grao:recovery.restore': (p) => safe(() => {
      const { status, prefix } = recovering('trocar o arquivo')
      const path = guard.listedPath(p, status.copies.map((b) => b.path))
      replaceData(() => recoverFromBackup({ livePath: host.livePath, backupPath: path, now: now(), prefix }))
    }, REPLACE_UNKNOWN),
    'grao:recovery.pick': () => {
      recovering('importar')
      return pick()
    },
    'grao:recovery.import': (p) => safe(() => {
      const { prefix } = recovering('importar')
      const path = guard.chosenPath(p, picked)
      picked = null
      assertImportable(path, host.livePath)
      replaceData(() => recoverFromBackup({ livePath: host.livePath, backupPath: path, now: now(), prefix }))
    }, REPLACE_UNKNOWN),
    'grao:recovery.startFresh': () => safe(() => {
      const status = host.status()
      if (!status || !FRESH_START_REASONS.includes(status.reason) || bestCopy(status.copies)) {
        throw new guard.GuardError('Começar do zero só vale quando o arquivo de dados está danificado ou sumiu e não há cópia que dê para usar.')
      }
      replaceData(() => startFresh({ livePath: host.livePath, now: now(), prefix: 'corrompido' }), { allowFresh: true })
    }, REPLACE_UNKNOWN),
    'grao:recovery.openFolder': () => ui.openFolder(host.dataDir)
  }
}

/** Registra os canais; chamadas de qualquer outra janela, quadro ou origem são recusadas. */
export function registerIpc(host: DataHost, ui: BackupUi, getWindow: () => BrowserWindow | null, origin: AppOrigin): void {
  const handlers: Record<string, Handler> = {
    ...buildHandlers(() => host.db()),
    ...buildBackupHandlers(host, ui),
    'grao:window.titleBar': (state: unknown) => plain(() => applyTitleBar(getWindow(), guard.titleBarState(state)))
  }
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedSender(event, getWindow(), origin)) {
        console.error(`ipc: chamada recusada em ${channel} (origem não autorizada)`)
        throw new Error('Origem não autorizada.')
      }
      return handler(...args)
    })
  }
}
