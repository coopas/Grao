import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { periodRange, todayLocal } from '@shared/dates'
import type { Dashboard, Result } from '@shared/api'
import { ValidationError } from '@shared/validate'
import { accountBalance, totalBalance } from '@core/balances'
import { netWorthSeries, periodSummary, spendingByCategory, upcoming } from '@core/summary'
import type { Db } from './db/connection'
import { createAccount, listAccounts, updateAccount } from './repo/accounts'
import { CategoryInUseError, categoryUsage, createCategory, listCategories, removeCategory, updateCategory } from './repo/categories'
import { InvalidDestinationError, NotFoundError } from './repo/errors'
import { getSetting, setSetting } from './repo/settings'
import {
  allTransactions, createTransaction, listTags, listTransactions, removeTransaction, updateTransaction
} from './repo/transactions'
import * as guard from './ipc-guards'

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
    return { ok: false, error: 'Escolha outra categoria de destino: ela precisa ser do mesmo tipo e não pode ser a própria categoria nem uma subcategoria dela.', codes: ['destino'] }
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
    if (e instanceof guard.GuardError) throw new Error(e.message)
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

/** Registra os canais; chamadas de qualquer outra janela, quadro ou origem são recusadas. */
export function registerIpc(getDb: () => Db, getWindow: () => BrowserWindow | null, origin: AppOrigin): void {
  for (const [channel, handler] of Object.entries(buildHandlers(getDb))) {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedSender(event, getWindow(), origin)) {
        console.error(`ipc: chamada recusada em ${channel} (origem não autorizada)`)
        throw new Error('Origem não autorizada.')
      }
      return handler(...args)
    })
  }
}
