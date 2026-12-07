import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { existsSync, writeFileSync } from 'node:fs'
import { periodRange, todayLocal } from '@shared/dates'
import type { Dashboard, Result } from '@shared/api'
import type { PickResult } from '@shared/backup'
import { ValidationError } from '@shared/validate'
import { accountBalance, totalBalance } from '@core/balances'
import { netWorthSeries, periodSummary, spendingByCategory, upcoming } from '@core/summary'
import type { Db } from './db/connection'
import { listAutoBackups } from './backup/auto'
import { transactionsCsv } from './backup/csv'
import { exportBackup } from './backup/export'
import { removeWithSideFiles, renameRetrying, tempBeside, touchesLive } from './backup/files'
import { assertImportable, BackupRefusedError, importBackup, inspectBackup } from './backup/import'
import { recoverFromBackup, startFresh } from './backup/recover'
import { MaintenanceError, type DataHost } from './data-host'
import { createAccount, listAccounts, updateAccount } from './repo/accounts'
import { CategoryInUseError, categoryUsage, createCategory, listCategories, removeCategory, updateCategory } from './repo/categories'
import { InvalidDestinationError, NotFoundError } from './repo/errors'
import { getSetting, setSetting } from './repo/settings'
import {
  allTransactions, createTransaction, listTags, listTransactions, removeTransaction, updateTransaction
} from './repo/transactions'
import * as guard from './ipc-guards'
import { applyTitleBar } from './title-bar'

type Handler = (...args: unknown[]) => unknown

const GENERIC = 'Algo deu errado. Nada foi alterado.'

const CODE_TEXT: Record<string, string> = {
  valor: 'o valor precisa ser maior que zero', data: 'a data é inválida', conta: 'a conta é inválida',
  destino: 'a conta de destino é inválida', categoria: 'a categoria é inválida', descricao: 'a descrição é longa demais',
  nome: 'o nome é inválido', tipo: 'o tipo é inválido', saldo: 'o saldo inicial é inválido', pai: 'a categoria mãe é inválida'
}

/** Erros esperados viram mensagem em português; o resto é registrado e vira a mensagem genérica. */
function failure(e: unknown): Result<never> {
  if (e instanceof guard.GuardError) return { ok: false, error: e.message }
  if (e instanceof MaintenanceError) return { ok: false, error: e.message, codes: ['manutencao'] }
  if (e instanceof BackupRefusedError) return { ok: false, error: e.message, codes: [e.reason] }
  if (e instanceof ValidationError) {
    const motivos = e.codes.map((c) => CODE_TEXT[c] ?? c).join('; ')
    return { ok: false, error: `Confira os dados: ${motivos}.`, codes: e.codes }
  }
  if (e instanceof CategoryInUseError) {
    return {
      ok: false,
      error: `Esta categoria está em uso por ${e.count} lançamento(s) ou subcategoria(s). Escolha outra categoria para receber os itens.`
    }
  }
  if (e instanceof NotFoundError) return { ok: false, error: 'Esse item já não existe.', codes: ['nao-encontrado'] }
  if (e instanceof InvalidDestinationError) {
    return { ok: false, error: 'Escolha outra categoria de destino: ela precisa ser do mesmo tipo, não pode ser a própria categoria nem uma subcategoria dela e, para receber subcategorias, precisa ser uma categoria principal.', codes: ['destino'] }
  }
  console.error('ipc:', e)
  return { ok: false, error: GENERIC }
}

/** Para chamadas que devolvem um Result. */
function safe<T>(fn: () => T): Result<T> {
  try {
    return { ok: true, value: fn() }
  } catch (e) {
    return failure(e)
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

  return {
    'grao:accounts.list': () => plain(() => {
      const db = getDb()
      const txs = allTransactions(db)
      const asOf = today()
      return listAccounts(db).map((a) => ({ ...a, balanceCents: accountBalance(a, txs, asOf) }))
    }),
    'grao:accounts.create': (i) => safe(() => createAccount(getDb(), guard.accountInput(i))),
    'grao:accounts.update': (id, patch) => safe(() => updateAccount(getDb(), guard.id(id), guard.accountPatch(patch))),

    'grao:categories.list': () => plain(() => listCategories(getDb())),
    'grao:categories.create': (i) => safe(() => createCategory(getDb(), guard.categoryInput(i))),
    'grao:categories.update': (id, patch) => safe(() => updateCategory(getDb(), guard.id(id), guard.categoryPatch(patch))),
    'grao:categories.usage': (id) => safe(() => categoryUsage(getDb(), guard.id(id))),
    'grao:categories.remove': (id, moveToId) =>
      safe(() => removeCategory(getDb(), guard.id(id), moveToId === undefined ? undefined : guard.id(moveToId, 'categoria de destino'))),

    'grao:transactions.list': (f) => plain(() => listTransactions(getDb(), guard.txFilter(f))),
    'grao:transactions.create': (i) => safe(() => createTransaction(getDb(), guard.transactionInput(i))),
    'grao:transactions.update': (id, i) => safe(() => updateTransaction(getDb(), guard.id(id), guard.transactionInput(i))),
    'grao:transactions.remove': (id) => safe(() => removeTransaction(getDb(), guard.id(id))),

    'grao:tags.list': () => plain(() => listTags(getDb())),

    'grao:dashboard.get': (kind, ref) => plain((): Dashboard => {
      const k = guard.periodKind(kind)
      const r = guard.isoDate(ref)
      const db = getDb()
      const asOf = today()
      const range = periodRange(k, r)
      const txs = allTransactions(db) // já vem da mais recente para a mais antiga
      const accounts = listAccounts(db)
      return {
        totalCents: totalBalance(accounts, txs, asOf),
        ...periodSummary(txs, range),
        byCategory: spendingByCategory(txs, listCategories(db), range),
        netWorth: netWorthSeries(accounts, txs, 6, asOf),
        recent: txs.filter((t) => t.status === 'pago' && t.date <= asOf).slice(0, 6),
        upcoming: upcoming(txs, asOf, 5)
      }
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
const STILL_FAILING = 'A cópia foi colocada no lugar, mas o Grão ainda não conseguiu abrir os dados. Tente outra cópia.'

/**
 * Canais de backup e de recuperação. Caminhos de arquivo nunca vêm do renderizador como texto livre:
 * importar só aceita o arquivo escolhido no diálogo (guardado aqui), restaurar só uma cópia da lista.
 */
export function buildBackupHandlers(host: DataHost, ui: BackupUi, now: () => Date = () => new Date()): Record<string, Handler> {
  let picked: string | null = null
  const today = () => todayLocal(now())
  const autoPaths = () => listAutoBackups(host.backupsDir).map((b) => b.path)

  /** Grava no caminho escolhido no diálogo de salvar (que já perguntou se pode substituir). */
  function saveTo(dest: string, write: (temp: string) => void): void {
    if (touchesLive(dest, host.livePath)) throw new guard.GuardError(NOT_OVER_LIVE)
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
  function replaceData(work: () => void): void {
    const wasOpen = host.status() === null
    let error: unknown = null
    try {
      host.swap(work)
    } catch (e) {
      error = e
    }
    const isOpen = host.status() === null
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
    })
  }

  return {
    'grao:backup.export': () => save('backup', `grao-backup-${today()}.grao`, (temp) => exportBackup(host.db(), temp)),
    'grao:backup.exportCsv': () =>
      save('csv', `grao-lancamentos-${today()}.csv`, (temp) => writeFileSync(temp, transactionsCsv(host.db()), 'utf8')),
    'grao:backup.pick': async () => {
      picked = null
      const path = await ui.chooseBackupFile()
      if (!path) return null
      picked = path
      const result: PickResult = touchesLive(path, host.livePath) ? { ok: false, reason: 'banco-atual' } : inspectBackup(path)
      return { path, result }
    },
    'grao:backup.import': (p) => safe(() => {
      const path = guard.chosenPath(p, picked)
      picked = null
      assertImportable(path, host.livePath) // recusa sem fechar o banco
      replaceData(() => importBackup({ livePath: host.livePath, backupPath: path, backupsDir: host.backupsDir, now: now() }))
    }),
    'grao:backup.listAuto': () => plain(() => listAutoBackups(host.backupsDir)),
    'grao:backup.restoreAuto': (p) => safe(() => {
      const path = guard.listedPath(p, autoPaths())
      assertImportable(path, host.livePath)
      replaceData(() => importBackup({ livePath: host.livePath, backupPath: path, backupsDir: host.backupsDir, now: now() }))
    }),
    'grao:backup.folder': () => host.dataDir,
    'grao:backup.openFolder': () => ui.openFolder(host.dataDir),

    // Recuperação: funciona sem banco aberto e só enquanto a abertura estiver falhando.
    'grao:recovery.status': () => host.status(),
    'grao:recovery.restore': (p) => safe(() => {
      const status = host.status()
      if (!status) throw new guard.GuardError('Os dados já estão abertos. Para voltar uma cópia, use Configurações › Backup.')
      const path = guard.listedPath(p, status.autoBackups.map((b) => b.path))
      const prefix = status.reason === 'corrompido' ? 'corrompido' : 'anterior'
      replaceData(() => recoverFromBackup({ livePath: host.livePath, backupPath: path, now: now(), prefix }))
    }),
    'grao:recovery.startFresh': () => safe(() => {
      const status = host.status()
      if (status?.reason !== 'corrompido' || !existsSync(host.livePath)) {
        throw new guard.GuardError('Começar do zero só vale quando o arquivo de dados está danificado.')
      }
      replaceData(() => startFresh({ livePath: host.livePath, now: now(), prefix: 'corrompido' }))
    }),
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
