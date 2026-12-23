import type { GraoApi } from '@shared/api'

// A forma da `GraoApi` sobre um transporte qualquer: cada método vira uma chamada do canal `<grupo>.<método>`, com
// os argumentos (os canais de `channels.json`, sem o prefixo `grao:`). Usada pela ponte do Tauri (`tauri.ts`, o
// `invoke`) e pela do celular (`ws.ts`, o WebSocket do servidor local).

export type Call = <T>(channel: string, ...args: unknown[]) => Promise<T>
export type Events = GraoApi['events']
export type OnDayChange = Events['onDayChange']

export function buildApi(call: Call, events: Events): GraoApi {
  return {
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
      pay: (p) => call('cards.pay', p),
      installments: () => call('cards.installments')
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
      remove: (id, removeUnpaid, removePaid) =>
        removePaid === undefined ? call('recurrences.remove', id, removeUnpaid) : call('recurrences.remove', id, removeUnpaid, removePaid),
      restore: (r) => call('recurrences.restore', r)
    },
    people: {
      list: () => call('people.list'),
      summary: (month) => call('people.summary', month),
      create: (name) => call('people.create', name),
      rename: (id, name) => call('people.rename', id, name),
      usage: (id) => call('people.usage', id),
      remove: (id, removePayments) => call('people.remove', id, removePayments)
    },
    budgets: {
      list: () => call('budgets.list'),
      set: (categoryId, limitCents) => call('budgets.set', categoryId, limitCents)
    },
    goals: {
      list: () => call('goals.list'),
      set: (accountId, patch) => call('goals.set', accountId, patch),
      yields: () => call('goals.yields'),
      launchYield: (accountId, month) => call('goals.launchYield', accountId, month)
    },
    investments: {
      overview: () => call('investments.overview'),
      detail: (accountId, page) => call('investments.detail', accountId, page),
      curve: (accountId, range) => call('investments.curve', accountId, range),
      previewLink: (i) => call('investments.previewLink', i),
      link: (i) => call('investments.link', i),
      edit: (i) => call('investments.edit', i),
      toManual: (accountId, verified) => call('investments.toManual', accountId, verified),
      unlink: (accountId) => call('investments.unlink', accountId),
      setClosed: (accountId, closed) => call('investments.setClosed', accountId, closed),
      contribute: (i) => call('investments.contribute', i),
      simulate: (i) => call('investments.simulate', i),
      redeem: (i) => call('investments.redeem', i),
      settle: (i) => call('investments.settle', i),
      reconcile: (i) => call('investments.reconcile', i),
      revert: (eventId, reason, expectedVersion) => call('investments.revert', eventId, reason, expectedVersion),
      check: (i) => call('investments.check', i),
      changeRate: (i) => call('investments.changeRate', i),
      simulateGoal: (i) => call('investments.simulateGoal', i),
      alerts: () => call('investments.alerts'),
      dismissAlert: (key) => call('investments.dismissAlert', key)
    },
    contributions: {
      list: (accountId, month, count) => call('contributions.list', accountId, month, count),
      save: (i) => call('contributions.save', i),
      setMonth: (i) => call('contributions.setMonth', i),
      postpone: (accountId, month) => call('contributions.postpone', accountId, month),
      remove: (accountId) => call('contributions.remove', accountId)
    },
    month: {
      summary: (horizon) => call('month.summary', horizon),
      simulatePurchase: (i) => call('month.simulatePurchase', i)
    },
    rates: {
      status: () => call('rates.status'),
      list: (from, to) => call('rates.list', from, to),
      refresh: () => call('rates.refresh')
    },
    planning: { months: (end, count) => call('planning.months', end, count) },
    repair: {
      check: () => call('repair.check'),
      apply: (fixes) => call('repair.apply', fixes),
      undo: (removed) => call('repair.undo', removed)
    },
    // Duas assinaturas (com e sem `days`); o canal é um só e o backend decide pelos argumentos.
    calendar: { get: ((from: string, to: string, options?: { days?: boolean }) => call('calendar.get', from, to, options)) as GraoApi['calendar']['get'] },
    events,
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
    lan: {
      status: () => call('lan.status'),
      setEnabled: (enabled) => call('lan.setEnabled', enabled),
      rotateToken: () => call('lan.rotateToken')
    },
    banks: {
      available: () => call('banks.available'),
      logo: (id) => call('banks.logo', id),
      download: () => call('banks.download'),
      remove: () => call('banks.remove')
    },
    log: { report: (text) => call('log.report', text) },
    window: { titleBar: (state, theme) => call('window.titleBar', state, theme) },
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
}
