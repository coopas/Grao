import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { GraoApi } from '@shared/api'

// A ponte da interface para o Tauri (no lugar do preload do 0.2, em Electron): ao ser importada dentro do Tauri,
// define `window.grao` com a forma de `GraoApi` (`src/shared/api.ts`) e os canais de `channels.json` (conferidos
// em tests/ponte e no Rust), todos sobre um comando só, `grao_call`.
// Tem de ser o primeiro import de `src/renderer/main.tsx` (`src/renderer/api.ts` lê `window.grao` ao carregar).

/** Aviso da casca (o mesmo nome do 0.2). */
const DAY_CHANGED = 'grao:day-changed'

/** Corta os undefined do fim; os do meio viram null no JSON (nenhum canal de hoje tem undefined no meio). */
export function wireArgs(args: unknown[]): unknown[] {
  let end = args.length
  while (end > 0 && args[end - 1] === undefined) end--
  return args.slice(0, end)
}

/**
 * O comando rejeita com o texto do erro; a promessa da ponte rejeita com um `Error`, como no 0.2.
 * Os argumentos vão como texto JSON: um valor que o Rust não consegue ler (metade de um par substituto, aninhamento
 * fundo demais) chega ao comando, que responde com a frase genérica, em vez de o Tauri rejeitar antes com o texto
 * em inglês do leitor de JSON.
 */
async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return await invoke<T>('grao_call', { channel: `grao:${channel}`, args: JSON.stringify(wireArgs(args)) })
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }
}

/** A plataforma pelo `navigator.userAgent` (WebView2 no Windows, WebKit no macOS e no Linux). */
export function isWindows(userAgent: string): boolean {
  return /\bWindows\b/.test(userAgent)
}

/**
 * No Windows a barra de título é a nativa (31 px), pintada com a cor do fundo pelo Rust: a faixa do topo da página
 * encolhe para 5 px (31 + 5 = os 36 px do 0.2, em que os controles ficavam por cima da página). No macOS (barra
 * `Overlay`, a página por baixo dos semáforos) e no Linux, fica como está.
 */
export function fitTitleBar(root: HTMLElement, userAgent: string): void {
  if (isWindows(userAgent)) root.style.setProperty('--titlebar-h', '5px')
}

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
  // Duas assinaturas (com e sem `days`); o canal é um só e o backend decide pelos argumentos.
  calendar: { get: ((from: string, to: string, options?: { days?: boolean }) => call('calendar.get', from, to, options)) as GraoApi['calendar']['get'] },
  events: {
    // O "parar" sai na hora; o `listen` só resolve depois, e o parar espera por ele.
    onDayChange: (listener) => {
      let stopped = false
      const pending = listen<string>(DAY_CHANGED, (event) => {
        if (!stopped) listener(event.payload)
      })
      // Uma falha ao ouvir não vira rejeição solta: o aviso só deixa de chegar (o relógio da tela ainda vira o dia).
      pending.catch((error: unknown) => console.error('virada do dia:', error))
      return () => {
        if (stopped) return
        stopped = true
        void pending.then((unlisten) => unlisten()).catch(() => {})
      }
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

/** Teclas que recarregam, imprimem, buscam ou abrem as ferramentas do navegador (com Ctrl). */
const CTRL_KEYS = new Set(['r', 'u', 'p', 'j', 'g'])
const CTRL_SHIFT_KEYS = new Set(['i', 'j'])
const FUNCTION_KEYS = new Set(['F3', 'F5', 'F7', 'F12'])

/** F5, Ctrl+R, Ctrl+Shift+R, F12, Ctrl+Shift+I, Ctrl+Shift+J, Ctrl+U, Ctrl+P, Ctrl+J, Ctrl+G, F3, F7 e o menu de contexto: preventDefault. Só é instalado com import.meta.env.PROD. */
export function blockBrowserShortcuts(target: Window): void {
  target.addEventListener(
    'keydown',
    (event) => {
      const key = event.key.toLowerCase()
      const blocked =
        FUNCTION_KEYS.has(event.key) ||
        (event.ctrlKey && !event.altKey && (CTRL_KEYS.has(key) || (event.shiftKey && CTRL_SHIFT_KEYS.has(key))))
      if (blocked) event.preventDefault()
    },
    { capture: true }
  )
  target.addEventListener('contextmenu', (event) => event.preventDefault(), { capture: true })
}

/** A página roda dentro do Tauri (que põe `__TAURI_INTERNALS__` antes de qualquer script da página). */
export function inTauri(target: Window): boolean {
  return '__TAURI_INTERNALS__' in target
}

// Só no Tauri. Fora dele (num navegador, como no `npm run dev:web`) não há backend: a ponte não mexe em nada.
if (inTauri(window)) {
  window.grao = api
  fitTitleBar(document.documentElement, navigator.userAgent)
  if (import.meta.env.PROD) blockBrowserShortcuts(window)
}
