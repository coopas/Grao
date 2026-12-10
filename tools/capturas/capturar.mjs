// As capturas de tela do README (`npm run capturas`): a interface de verdade (o build de produção do renderizador,
// `npm run build:web`) falando com o backend de verdade (o `Api` do `grao-data`, pelo exemplo `capturas` da crate
// `grao`) sobre um banco descartável com dados de demonstração, num Chromium sem cabeça. Nenhuma janela aparece,
// nenhuma entrada de teclado ou mouse de verdade é enviada e a pasta de dados de verdade nunca é lida.
//
// Passos: build do renderizador → build do exemplo → pasta descartável `grao-capturas-*` na pasta temporária →
// backend (relógio parado em AGORA) → dados de demonstração (`semente.mjs`) → navegador sem cabeça → uma captura por
// tela → PNG otimizado em docs/imagens/ → fecha tudo o que abriu (pelo PID) e apaga a pasta.
//
// Opções: `--sem-build` pula os dois builds (usa os que já existem); `--escuro` captura no tema escuro, em
// docs/imagens/escuro/; `--celular`, na tela de um celular, em docs/imagens/celular/.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, isAbsolute, join, normalize, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { findBrowser, launch } from './navegador.mjs'
import { seed } from './semente.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const webDir = join(root, 'out', 'renderer')
// `--escuro`: as mesmas telas no tema escuro (o sistema emulado em escuro, com o tema em Sistema), em
// docs/imagens/escuro/.
const dark = process.argv.includes('--escuro')
// `--celular`: a tela de um celular (390×844, toque), como o Grão aparece pelo servidor local, em
// docs/imagens/celular/ (com `--escuro`, celular-escuro/).
const phone = process.argv.includes('--celular')
const outDir = join(root, 'docs', 'imagens', ...(phone ? [dark ? 'celular-escuro' : 'celular'] : dark ? ['escuro'] : []))
/** O "agora" das capturas, no backend (relógio parado) e na página (o mesmo dia e hora locais). */
const AGORA = '2026-12-10T09:30:00'
const TIMEZONE = 'America/Sao_Paulo'
/** O tamanho padrão da janela do app (`tauri.conf.json`), em dobro para a imagem ficar nítida. */
const VIEWPORT = phone ? { width: 390, height: 844, deviceScaleFactor: 2 } : { width: 1280, height: 820, deviceScaleFactor: 2 }
/** Uma origem inventada: as requisições para ela são respondidas daqui (de `out/renderer`); as outras, recusadas. */
const ORIGIN = 'http://grao.localhost'
const SHOTS = [
  { file: 'inicio.png', label: 'Início' },
  { file: 'lancamentos.png', label: 'Lançamentos' },
  { file: 'cartoes.png', label: 'Cartões', after: openFirstCard },
  { file: 'calendario.png', label: 'Calendário' },
  { file: 'contas-fixas.png', label: 'Contas fixas' }
]
const skipBuild = process.argv.includes('--sem-build')

/** O que esta rodada abriu: só isto é fechado (pelo PID) e apagado no fim. */
const opened = { server: null, browser: null, tmp: null }

function log(message) {
  console.log(`capturas: ${message}`)
}

function run(command, args, cwd = root) {
  const r = spawnSync(command, args, { cwd, stdio: 'inherit', windowsHide: true })
  if (r.status !== 0) throw new Error(`${[command, ...args].join(' ')} saiu com ${r.status ?? r.signal}`)
}

/** Mata o processo e os filhos dele, só pelo PID que esta rodada criou. */
function killTree(pid) {
  if (!pid) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // já saiu
    }
  }
}

// ---- O backend ----

function exampleExe() {
  const target = process.env.CARGO_TARGET_DIR
    ? (isAbsolute(process.env.CARGO_TARGET_DIR) ? process.env.CARGO_TARGET_DIR : join(root, 'src-tauri', process.env.CARGO_TARGET_DIR))
    : join(root, 'src-tauri', 'target')
  return join(target, 'debug', 'examples', process.platform === 'win32' ? 'capturas.exe' : 'capturas')
}

/** Abre o backend na pasta descartável e devolve `call(canal, argsJson)` → `{ ok, value | error }`. */
function startServer(dir) {
  const child = spawn(exampleExe(), [dir, AGORA], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  const pending = new Map()
  let nextId = 0
  let exited = false
  const exit = new Promise((resolve) => child.on('exit', (code) => {
    exited = true
    for (const { reject } of pending.values()) reject(new Error(`o backend saiu (código ${code})`))
    pending.clear()
    resolve(code)
  }))
  child.on('error', (error) => {
    for (const { reject } of pending.values()) reject(error)
    pending.clear()
  })
  createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line)
    const waiting = pending.get(reply.id)
    pending.delete(reply.id)
    waiting?.resolve(reply)
  })
  function call(channel, argsJson) {
    if (exited) return Promise.reject(new Error('o backend já saiu'))
    const id = ++nextId
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      child.stdin.write(JSON.stringify({ id, channel, args: argsJson }) + '\n')
    })
  }
  /** Fecha a entrada (o backend fecha o banco e sai); se não sair em 10 s, mata. */
  async function stop() {
    if (exited) return
    child.stdin.end()
    const code = await Promise.race([exit, new Promise((resolve) => setTimeout(() => resolve('tempo'), 10_000))])
    if (code === 'tempo') killTree(child.pid)
  }
  return { call, stop, pid: child.pid }
}

/** Para a semente: `call(canal, ...args)` como a ponte (resolve o valor ou lança com a mensagem). */
function seedCaller(server) {
  return async (channel, ...args) => {
    const reply = await server.call(channel, JSON.stringify(wireArgs(args)))
    if (!reply.ok) throw new Error(`${channel}: ${reply.error}`)
    return reply.value
  }
}

/** Os `undefined` do fim saem, como `wireArgs` de `src/bridge/tauri.ts`. */
function wireArgs(args) {
  let end = args.length
  while (end > 0 && args[end - 1] === undefined) end--
  return args.slice(0, end)
}

// ---- A ponte na página ----

/**
 * O `window.grao` da página, com a mesma forma de `src/bridge/tauri.ts` (os canais de `src/bridge/channels.json`),
 * entra antes de qualquer script do app. Cada chamada vai ao backend pelo `__graoPonte` (um "binding" do CDP) e
 * volta por `__graoVolta`: resolve com o valor, ou rejeita com um `Error` com a mensagem, como o `invoke` do Tauri.
 * O relógio da página começa em AGORA (no fuso TIMEZONE) e anda normalmente dali.
 */
function bridgeScript() {
  const channels = JSON.parse(readFileSync(join(root, 'src', 'bridge', 'channels.json'), 'utf8'))
  const [date, time] = AGORA.split('T')
  const [y, mo, d] = date.split('-').map(Number)
  const [h, mi, s] = time.split(':').map(Number)
  return `(() => {
  const RealDate = Date
  const offset = new RealDate(${y}, ${mo - 1}, ${d}, ${h}, ${mi}, ${s}).getTime() - RealDate.now()
  const now = () => RealDate.now() + offset
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [now()], newTarget),
    apply: () => new RealDate(now()).toString(),
    get: (target, key, receiver) => (key === 'now' ? now : Reflect.get(target, key, receiver))
  })

  const channels = ${JSON.stringify(channels)}
  const waiting = new Map()
  let nextId = 0
  window.__graoPendentes = 0
  window.__graoVolta = (id, ok, text) => {
    const w = waiting.get(id)
    waiting.delete(id)
    window.__graoPendentes--
    if (!w) return
    if (ok) w.resolve(JSON.parse(text))
    else w.reject(new Error(text))
  }
  const wireArgs = (args) => {
    let end = args.length
    while (end > 0 && args[end - 1] === undefined) end--
    return args.slice(0, end)
  }
  const call = (channel, args) => new Promise((resolve, reject) => {
    let argsJson
    try {
      argsJson = JSON.stringify(wireArgs(args))
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      return
    }
    const id = ++nextId
    waiting.set(id, { resolve, reject })
    window.__graoPendentes++
    window.__graoPonte(JSON.stringify({ id, channel, args: argsJson }))
  })
  const api = { events: { onDayChange: () => () => {} } }
  for (const [name, channel] of Object.entries(channels)) {
    const [space, method] = name.split('.')
    api[space] ??= {}
    api[space][method] = (...args) => call(channel, args)
  }
  window.grao = api

  // A faixa do topo como no Windows (fitTitleBar): 5 px abaixo da barra nativa, que a captura não tem.
  const fit = () => document.documentElement?.style.setProperty('--titlebar-h', '5px')
  fit()
  document.addEventListener('DOMContentLoaded', fit)

  // Para saber quando a tela parou de mudar (dados chegaram, animações acabaram).
  window.__graoUltimaMudanca = performance.now()
  const watch = () => new MutationObserver(() => { window.__graoUltimaMudanca = performance.now() })
    .observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
  if (document.documentElement) watch()
  else document.addEventListener('readystatechange', watch, { once: true })
})()`
}

// ---- O navegador ----

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json'
}

/** O arquivo de `out/renderer` para a URL (só dentro da pasta), ou `null`. */
function staticFile(url) {
  const path = decodeURIComponent(new URL(url).pathname)
  const file = normalize(join(webDir, path === '/' ? 'index.html' : path))
  if (!file.startsWith(webDir + sep) || !existsSync(file) || !statSync(file).isFile()) return null
  return file
}

async function openPage(browser, server) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
  const send = (method, params) => browser.send(method, params, sessionId)
  const errors = []

  browser.on('Fetch.requestPaused', (p, sid) => {
    if (sid !== sessionId) return
    const file = p.request.url.startsWith(ORIGIN + '/') ? staticFile(p.request.url) : null
    if (!file) {
      // Nada sai para a rede: o que não é do app é recusado (e anotado, para a captura falhar).
      if (!p.request.url.startsWith('data:')) errors.push(`requisição recusada: ${p.request.url}`)
      send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {})
      return
    }
    send('Fetch.fulfillRequest', {
      requestId: p.requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: MIME[extname(file)] ?? 'application/octet-stream' }],
      body: readFileSync(file).toString('base64')
    }).catch(() => {})
  })
  browser.on('Runtime.bindingCalled', async (p, sid) => {
    if (sid !== sessionId || p.name !== '__graoPonte') return
    const { id, channel, args } = JSON.parse(p.payload)
    let reply
    try {
      reply = await server.call(channel, args)
    } catch (error) {
      reply = { ok: false, error: error.message }
    }
    if (!reply.ok) errors.push(`${channel} rejeitou: ${reply.error}`)
    else if (reply.value && reply.value.ok === false) errors.push(`${channel} recusou: ${reply.value.error}`)
    const text = reply.ok ? JSON.stringify(reply.value) : reply.error
    send('Runtime.evaluate', { expression: `window.__graoVolta(${id}, ${reply.ok}, ${JSON.stringify(text)})` }).catch(() => {})
  })
  browser.on('Runtime.exceptionThrown', (p, sid) => {
    if (sid === sessionId) errors.push(`exceção na página: ${p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text}`)
  })
  browser.on('Runtime.consoleAPICalled', (p, sid) => {
    if (sid === sessionId && p.type === 'error') errors.push(`console.error: ${p.args.map((a) => a.value ?? a.description).join(' ')}`)
  })

  await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  await send('Runtime.enable')
  await send('Page.enable')
  await send('Runtime.addBinding', { name: '__graoPonte' })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: bridgeScript() })
  await send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, mobile: phone })
  // Sem a barra de rolagem por cima da tela (a captura é da janela inteira, sem rolar).
  await send('Emulation.setScrollbarsHidden', { hidden: true })
  await send('Emulation.setTimezoneOverride', { timezoneId: TIMEZONE })
  await send('Emulation.setLocaleOverride', { locale: 'pt-BR' })
  await send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })
  await send('Page.navigate', { url: `${ORIGIN}/index.html` })

  async function evaluate(expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(`na página: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
    return r.result.value
  }

  /** Espera `expression` ficar verdadeira (conferida a cada 100 ms), até `ms`. */
  async function waitFor(what, expression, ms = 20_000) {
    const until = Date.now() + ms
    for (;;) {
      if (await evaluate(expression)) return
      if (Date.now() > until) throw new Error(`esperando ${what}: tempo esgotado`)
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }

  /**
   * A tela pronta: fontes carregadas, nenhuma chamada ao backend em andamento, nenhum bloco carregando, todas as
   * imagens carregadas e nada mudou no documento nem há animação rodando há 700 ms.
   */
  const settled = () =>
    waitFor(
      'a tela parar',
      `document.fonts.status === 'loaded' &&
       window.__graoPendentes === 0 &&
       !document.querySelector('[aria-busy="true"]') &&
       [...document.images].every((i) => i.complete && i.naturalWidth > 0) &&
       document.getAnimations().every((a) => a.playState !== 'running') &&
       performance.now() - window.__graoUltimaMudanca > 700`
    )

  return { send, evaluate, waitFor, settled, errors }
}

/** Clica (um clique sintético, dentro da página) no item do menu lateral com este rótulo. */
async function goTo(page, label) {
  const clicked = await page.evaluate(`(() => {
    const b = document.querySelector('nav[aria-label="Menu"] button[aria-label=${JSON.stringify(label)}]')
    if (!b) return false
    b.click()
    return true
  })()`)
  if (!clicked) throw new Error(`o menu não tem ${label}`)
  await page.waitFor(`a tela ${label}`, `document.querySelector('nav[aria-label="Menu"] button[aria-current="page"]')?.getAttribute('aria-label') === ${JSON.stringify(label)}`)
}

/** Em Cartões, abre o Cartão Azul (clique sintético no nome): as faturas dele, a aberta à mostra. */
async function openFirstCard(page) {
  await page.waitFor('a lista de cartões', `[...document.querySelectorAll('main h2 button')].some((x) => x.textContent.trim() === 'Cartão Azul')`)
  const clicked = await page.evaluate(`(() => {
    const b = [...document.querySelectorAll('main h2 button')].find((x) => x.textContent.trim() === 'Cartão Azul')
    if (!b) return false
    b.click()
    return true
  })()`)
  if (!clicked) throw new Error('Cartões não mostra o Cartão Azul')
  await page.waitFor('o detalhe do cartão', `[...document.querySelectorAll('main h1')].some((h) => h.textContent.trim() === 'Cartão Azul')`)
}

// ---- As imagens ----

/** PNG com paleta (libimagequant, do `sharp` que o projeto já usa); se não ficar menor, o original comprimido. */
async function optimise(png) {
  const palette = await sharp(png).png({ palette: true, quality: 95, effort: 10, compressionLevel: 9 }).toBuffer()
  const full = await sharp(png).png({ compressionLevel: 9, effort: 10 }).toBuffer()
  return palette.length < full.length ? palette : full
}

// ---- A rodada ----

async function main() {
  if (!skipBuild) {
    log('build do renderizador (build:web)')
    run(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'])
    log('build do backend (exemplo capturas, depuração)')
    run(process.execPath, [join(root, 'scripts', 'with-cargo.mjs'), 'cargo', 'build', '--example', 'capturas', '-j', '4'])
  }
  if (!existsSync(join(webDir, 'index.html'))) throw new Error(`falta ${webDir}: rode sem --sem-build`)
  if (!existsSync(exampleExe())) throw new Error(`falta ${exampleExe()}: rode sem --sem-build`)
  const executable = findBrowser()
  if (!executable) throw new Error('nenhum Chromium achado: `npx playwright install chromium-headless-shell` ou defina GRAO_CAPTURAS_NAVEGADOR')

  opened.tmp = mkdtempSync(join(tmpdir(), 'grao-capturas-'))
  log(`pasta descartável ${opened.tmp}`)
  const server = startServer(opened.tmp)
  opened.server = server
  const call = seedCaller(server)
  if ((await call('grao:recovery.status')) !== null) throw new Error('o banco de demonstração não abriu')
  await seed(call, AGORA)
  log('dados de demonstração gravados')

  const profile = join(opened.tmp, 'navegador')
  mkdirSync(profile)
  log(`navegador sem cabeça: ${executable}`)
  const browser = launch(executable, profile)
  opened.browser = browser
  const page = await openPage(browser, server)
  await page.waitFor('o app abrir', `!!document.querySelector('nav[aria-label="Menu"]')`)

  mkdirSync(outDir, { recursive: true })
  for (const shot of SHOTS) {
    await goTo(page, shot.label)
    if (shot.after) await shot.after(page)
    await page.settled()
    if (page.errors.length) throw new Error(`na tela ${shot.label}:\n  ${page.errors.join('\n  ')}`)
    const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    const png = await optimise(Buffer.from(data, 'base64'))
    writeFileSync(join(outDir, shot.file), png)
    log(`${shot.file} (${Math.round(png.length / 1024)} KB)`)
  }
}

async function shutdown() {
  if (opened.browser) {
    const browser = opened.browser
    opened.browser = null
    if (!(await browser.close())) killTree(browser.pid)
  }
  if (opened.server) {
    const server = opened.server
    opened.server = null
    await server.stop()
  }
  if (opened.tmp) {
    const tmp = opened.tmp
    opened.tmp = null
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch (error) {
      console.error(`capturas: não deu para apagar ${tmp}: ${error.message}`)
    }
  }
}

process.on('SIGINT', () => {
  void shutdown().finally(() => process.exit(130))
})

let code = 0
try {
  await main()
  log('pronto')
} catch (error) {
  console.error(`capturas: ${error.stack ?? error.message}`)
  code = 1
} finally {
  await shutdown()
}
process.exit(code)
