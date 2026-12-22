import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { GraoApi, UpdateStatus } from '@shared/api'
import { buildApi, type Events, type OnDayChange } from './build'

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
export async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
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

/** O aviso de virada do dia, pelo evento do Tauri. */
// O "parar" sai na hora; o `listen` só resolve depois, e o parar espera por ele.
const onDayChange: OnDayChange = (listener) => {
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

/** Um celular mudou os dados (o servidor local avisa a janela). */
const DATA_CHANGED = 'grao:data-changed'

const onDataChange: Events['onDataChange'] = (listener) => {
  let stopped = false
  const pending = listen<{ tables: string[] | null }>(DATA_CHANGED, (event) => {
    if (!stopped) listener(event.payload.tables ?? null)
  })
  pending.catch((error: unknown) => console.error('dados mudados:', error))
  return () => {
    if (stopped) return
    stopped = true
    void pending.then((unlisten) => unlisten()).catch(() => {})
  }
}

/** A atualização mudou de estado (a casca avisa a janela). */
const UPDATE_CHANGED = 'grao:update-changed'

const onUpdateChange: NonNullable<GraoApi['update']>['onChange'] = (listener) => {
  let stopped = false
  const pending = listen<UpdateStatus>(UPDATE_CHANGED, (event) => {
    if (!stopped) listener(event.payload)
  })
  pending.catch((error: unknown) => console.error('atualização:', error))
  return () => {
    if (stopped) return
    stopped = true
    void pending.then((unlisten) => unlisten()).catch(() => {})
  }
}

/** A pessoa fechou a janela pela primeira vez (a casca pede o aviso). */
const CLOSE_NOTICE = 'grao:background-notice'

const onCloseNotice: NonNullable<GraoApi['background']>['onCloseNotice'] = (listener) => {
  let stopped = false
  const pending = listen(CLOSE_NOTICE, () => {
    if (!stopped) listener()
  })
  pending.catch((error: unknown) => console.error('segundo plano:', error))
  return () => {
    if (stopped) return
    stopped = true
    void pending.then((unlisten) => unlisten()).catch(() => {})
  }
}

// A atualização, o segundo plano e o acesso da IA só existem aqui, no PC: a ponte do celular (`ws.ts`) usa o mesmo `buildApi`, sem
// estes grupos.
const api: GraoApi = {
  ...buildApi(call, { onDayChange, onDataChange }),
  update: {
    status: () => call('update.status'),
    check: () => call('update.check'),
    install: () => call('update.install'),
    setAuto: (auto) => call('update.setAuto', auto),
    openPage: () => call('update.openPage'),
    onChange: onUpdateChange
  },
  background: {
    status: () => call('background.status'),
    setKeep: (keep) => call('background.setKeep', keep),
    setAutostart: (on) => call('background.setAutostart', on),
    hide: () => call('background.hide'),
    quit: () => call('background.quit'),
    onCloseNotice
  },
  ai: {
    status: () => call('ai.status'),
    setEnabled: (on) => call('ai.setEnabled', on),
    setWrite: (on) => call('ai.setWrite', on),
    rotateKey: () => call('ai.rotateKey')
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
