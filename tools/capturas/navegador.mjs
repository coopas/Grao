// Um Chromium sem cabeça (headless), falado pelo protocolo de depuração (CDP) num cano (`--remote-debugging-pipe`):
// sem porta, sem rede e sem janela em momento nenhum. Sem dependências: só o Node.
//
// Qual navegador: GRAO_CAPTURAS_NAVEGADOR (o caminho do executável), senão o chrome-headless-shell ou o Chromium
// que o Playwright baixa (`npx playwright install chromium`), senão o Chrome, o Edge ou o Chromium do sistema.

import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** A pasta em que o Playwright guarda os navegadores, por sistema. */
function playwrightDir() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'ms-playwright')
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Caches', 'ms-playwright')
  return join(homedir(), '.cache', 'ms-playwright')
}

/** Os executáveis do Playwright, do mais novo para o mais velho: primeiro o headless-shell, depois o Chromium. */
function playwrightCandidates() {
  const dir = playwrightDir()
  if (!existsSync(dir)) return []
  const byRevision = (prefix) =>
    readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
      .sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)))
      .map((name) => join(dir, name))
  const shells = byRevision('chromium_headless_shell-').flatMap((d) => [
    join(d, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
    join(d, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
    join(d, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
    join(d, 'chrome-headless-shell-mac-x64', 'chrome-headless-shell')
  ])
  const chromiums = byRevision('chromium-').flatMap((d) => [
    join(d, 'chrome-win64', 'chrome.exe'),
    join(d, 'chrome-win', 'chrome.exe'),
    join(d, 'chrome-linux64', 'chrome'),
    join(d, 'chrome-linux', 'chrome'),
    join(d, 'chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
    join(d, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium')
  ])
  return [...shells, ...chromiums]
}

function systemCandidates() {
  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)
    return roots.flatMap((r) => [
      join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ])
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    ]
  }
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
}

/** O executável do navegador; `null` se não achou nenhum. */
export function findBrowser() {
  const forced = process.env.GRAO_CAPTURAS_NAVEGADOR
  if (forced) return existsSync(forced) ? forced : null
  return [...playwrightCandidates(), ...systemCandidates()].find((p) => existsSync(p)) ?? null
}

/**
 * Abre o navegador sem cabeça com o perfil em `profileDir` (uma pasta descartável) e devolve a conexão CDP:
 * `send(method, params, sessionId)`, `on(method, handler)`, `pid` e `close()`.
 */
export function launch(executable, profileDir) {
  const args = [
    // `--headless` no headless-shell (que só sabe ser sem cabeça); `--headless=new` no Chrome e no Edge.
    executable.includes('headless-shell') ? '--headless' : '--headless=new',
    '--remote-debugging-pipe',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--mute-audio',
    '--force-color-profile=srgb',
    'about:blank'
  ]
  // fd 3: o que o navegador lê; fd 4: o que ele escreve. Mensagens JSON terminadas em \0.
  const child = spawn(executable, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true })
  const toBrowser = child.stdio[3]
  const fromBrowser = child.stdio[4]
  let stderr = ''
  child.stderr.on('data', (d) => {
    stderr = (stderr + d).slice(-4000)
  })

  let nextId = 0
  const pending = new Map()
  const handlers = new Map()
  let buffer = Buffer.alloc(0)
  let closed = false

  const failAll = (error) => {
    for (const { reject } of pending.values()) reject(error)
    pending.clear()
  }
  child.on('exit', (code) => {
    closed = true
    failAll(new Error(`o navegador saiu (código ${code}). ${stderr.trim()}`))
  })
  child.on('error', (error) => {
    closed = true
    failAll(error)
  })

  fromBrowser.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    let end
    while ((end = buffer.indexOf(0)) !== -1) {
      const message = JSON.parse(buffer.subarray(0, end).toString('utf8'))
      buffer = buffer.subarray(end + 1)
      if (message.id !== undefined) {
        const waiting = pending.get(message.id)
        pending.delete(message.id)
        if (!waiting) continue
        if (message.error) waiting.reject(new Error(`${waiting.method}: ${message.error.message}`))
        else waiting.resolve(message.result)
      } else {
        for (const handler of handlers.get(message.method) ?? []) handler(message.params, message.sessionId)
      }
    }
  })

  function send(method, params = {}, sessionId) {
    if (closed) return Promise.reject(new Error(`${method}: o navegador já saiu`))
    const id = ++nextId
    const message = { id, method, params, ...(sessionId ? { sessionId } : {}) }
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, method })
      toBrowser.write(JSON.stringify(message) + '\0')
    })
  }

  function on(method, handler) {
    if (!handlers.has(method)) handlers.set(method, [])
    handlers.get(method).push(handler)
  }

  /** Pede para fechar e espera sair (até `ms`); devolve se saiu. */
  async function close(ms = 10_000) {
    if (closed) return true
    const exited = new Promise((resolve) => child.once('exit', () => resolve(true)))
    send('Browser.close').catch(() => {})
    return Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(closed), ms))])
  }

  return { send, on, close, pid: child.pid, exited: () => closed }
}
