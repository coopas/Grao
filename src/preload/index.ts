import { contextBridge, ipcRenderer } from 'electron'
import type { GraoApi } from '@shared/api'

// Sandbox: aqui só `electron` pode ser carregado; os tipos de @shared são apagados na compilação.
/** Aviso do processo principal (mesmo nome em `src/main/index.ts`). */
const DAY_CHANGED = 'grao:day-changed'

const call = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(`grao:${channel}`, ...args)

const api: GraoApi = {
  accounts: {
    list: () => call('accounts.list'),
    create: (i) => call('accounts.create', i),
    update: (id, patch) => call('accounts.update', id, patch)
  },
  categories: {
    list: () => call('categories.list'),
    create: (i) => call('categories.create', i),
    update: (id, patch) => call('categories.update', id, patch),
    setArchived: (id, archived) => call('categories.setArchived', id, archived),
    usage: (id) => call('categories.usage', id),
    remove: (id, moveToId) => call('categories.remove', id, moveToId)
  },
  transactions: {
    list: (f) => call('transactions.list', f),
    create: (i) => call('transactions.create', i),
    update: (id, i) => call('transactions.update', id, i),
    remove: (id) => call('transactions.remove', id),
    restore: (t) => call('transactions.restore', t),
    updateGroup: (id, i) => call('transactions.updateGroup', id, i),
    removeGroup: (id) => call('transactions.removeGroup', id),
    restoreMany: (rows) => call('transactions.restoreMany', rows),
    move: (id, direction) => call('transactions.move', id, direction),
    daySums: (from, to) => call('transactions.daySums', from, to)
  },
  cards: {
    list: () => call('cards.list'),
    create: (i) => call('cards.create', i),
    update: (id, patch) => call('cards.update', id, patch),
    invoices: (cardId) => call('cards.invoices', cardId),
    choices: (cardId, date) => call('cards.choices', cardId, date),
    previewPayment: (cardId, cents, date) => call('cards.previewPayment', cardId, cents, date),
    pay: (p) => call('cards.pay', p)
  },
  recurrences: {
    list: () => call('recurrences.list'),
    create: (i) => call('recurrences.create', i),
    update: (id, p) => call('recurrences.update', id, p),
    setPaused: (id, paused) => call('recurrences.setPaused', id, paused),
    end: (id, lastDate) => call('recurrences.end', id, lastDate),
    changeAmount: (id, fromDate, amountCents) => call('recurrences.changeAmount', id, fromDate, amountCents),
    move: (id, plan) => call('recurrences.move', id, plan),
    repair: (id) => call('recurrences.repair', id),
    settle: (id, occurrence, pay) => call('recurrences.settle', id, occurrence, pay),
    fromTransaction: (txId, auto) => call('recurrences.fromTransaction', txId, auto),
    remove: (id, removeUnpaid) => call('recurrences.remove', id, removeUnpaid),
    restore: (r) => call('recurrences.restore', r)
  },
  // Duas assinaturas (com e sem `days`); o canal é um só e o processo principal decide pelos argumentos.
  calendar: { get: ((from: string, to: string, options?: { days?: boolean }) => call('calendar.get', from, to, options)) as GraoApi['calendar']['get'] },
  events: {
    onDayChange: (listener) => {
      const handler = (_event: unknown, today: string) => listener(today)
      ipcRenderer.on(DAY_CHANGED, handler)
      return () => { ipcRenderer.removeListener(DAY_CHANGED, handler) }
    }
  },
  tags: {
    list: () => call('tags.list'),
    listWithUsage: () => call('tags.listWithUsage'),
    rename: (name, newName, merge) => call('tags.rename', name, newName, merge),
    remove: (name) => call('tags.remove', name)
  },
  dashboard: { get: (kind, ref) => call('dashboard.get', kind, ref) },
  settings: {
    get: (key) => call('settings.get', key),
    set: (key, value) => call('settings.set', key, value)
  },
  backup: {
    export: () => call('backup.export'),
    pick: () => call('backup.pick'),
    import: (path) => call('backup.import', path),
    exportCsv: () => call('backup.exportCsv'),
    listAuto: () => call('backup.listAuto'),
    restoreAuto: (path) => call('backup.restoreAuto', path),
    otherCopies: () => call('backup.otherCopies'),
    folder: () => call('backup.folder'),
    openFolder: () => call('backup.openFolder')
  },
  window: { titleBar: (state) => call('window.titleBar', state) },
  recovery: {
    status: () => call('recovery.status'),
    retry: () => call('recovery.retry'),
    restore: (path) => call('recovery.restore', path),
    pick: () => call('recovery.pick'),
    importBackup: (path) => call('recovery.import', path),
    startFresh: () => call('recovery.startFresh'),
    openFolder: () => call('recovery.openFolder')
  }
}

contextBridge.exposeInMainWorld('grao', api)
