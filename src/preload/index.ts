import { contextBridge, ipcRenderer } from 'electron'
import type { GraoApi } from '@shared/api'

// Sandbox: aqui só `electron` pode ser carregado; os tipos de @shared são apagados na compilação.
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
    restore: (t) => call('transactions.restore', t)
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
