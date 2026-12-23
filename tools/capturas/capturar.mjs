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
//
// `--revisao <pasta>`: a revisão do celular (fora do repositório). Todas as telas e os principais formulários
// abertos, em dois celulares (390×844 e 360×780, escala 3, toque) e nos dois temas, uma imagem por altura de tela
// rolada, em <pasta>/<largura>-<tema>/. Com `--so 390-claro,360-escuro` e `--roteiros inicio,lancar`, só esses;
// com `--sem-dados`, o banco vazio (os estados vazios).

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
const reviewAt = process.argv.indexOf('--revisao')
/** `--revisao <pasta>`: a pasta da revisão do celular (absoluta ou relativa à pasta atual). */
const reviewDir = reviewAt >= 0 ? process.argv[reviewAt + 1] : null
if (reviewAt >= 0 && (!reviewDir || reviewDir.startsWith('--'))) throw new Error('--revisao pede a pasta das imagens')
// `--celular`: a tela de um celular (390×844, toque), como o Grão aparece pelo servidor local, em
// docs/imagens/celular/ (com `--escuro`, celular-escuro/).
const phone = process.argv.includes('--celular') || reviewDir !== null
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
  { file: 'contas-fixas.png', label: 'Contas fixas' },
  { file: 'investimentos.png', label: 'Investimentos' }
]
/** Os celulares da revisão: largura, altura e tema. */
const REVIEW_VARIANTS = [
  { name: '390-claro', width: 390, height: 844, dark: false },
  { name: '390-escuro', width: 390, height: 844, dark: true },
  { name: '360-claro', width: 360, height: 780, dark: false },
  { name: '360-escuro', width: 360, height: 780, dark: true }
]
/** O valor de `--nome a,b` como lista; `null` sem a opção. */
function listOption(name) {
  const at = process.argv.indexOf(name)
  return at >= 0 ? (process.argv[at + 1] ?? '').split(',').filter(Boolean) : null
}
const onlyVariants = listOption('--so')
const onlyShots = listOption('--roteiros')
/**
 * O roteiro da revisão: cada tela (rolada até o fim, uma imagem por altura) e os formulários abertos. `open` abre
 * o diálogo (clique sintético num botão pelo texto ou rótulo); `scroll: false` fica só na primeira altura.
 */
const REVIEW_SHOTS = [
  { file: 'inicio', label: 'Início' },
  { file: 'lancamentos', label: 'Lançamentos' },
  { file: 'calendario', label: 'Calendário' },
  { file: 'calendario-dia', label: 'Calendário', open: openToday },
  { file: 'contas', label: 'Contas' },
  { file: 'cartoes', label: 'Cartões' },
  { file: 'cartao', label: 'Cartões', after: openFirstCard },
  { file: 'pagar-fatura', label: 'Cartões', after: openFirstCard, open: (p) => clickButton(p, ['Pagar fatura', 'Adiantar pagamento']) },
  { file: 'contas-fixas', label: 'Contas fixas' },
  { file: 'planejar', label: 'Planejar' },
  { file: 'metas', label: 'Metas' },
  { file: 'investimentos', label: 'Investimentos' },
  { file: 'caixinha', label: 'Investimentos', after: openFirstBox },
  { file: 'resgate', label: 'Investimentos', open: (p) => clickButton(p, ['Resgate']) },
  { file: 'aporte', label: 'Investimentos', open: (p) => clickButton(p, ['Aporte']) },
  { file: 'nova-caixinha', label: 'Investimentos', open: (p) => clickButton(p, ['Nova caixinha']) },
  { file: 'pessoas', label: 'Pessoas' },
  { file: 'configuracoes', label: 'Configurações' },
  { file: 'menu-mais', label: 'Início', open: openMore, scroll: false },
  { file: 'lancar', label: 'Início', open: (p) => clickButton(p, ['Novo lançamento', 'Lançar']) },
  { file: 'nova-conta', label: 'Contas', open: (p) => clickButton(p, ['Nova conta']) },
  { file: 'novo-cartao', label: 'Cartões', open: (p) => clickButton(p, ['Novo cartão']) },
  { file: 'nova-conta-fixa', label: 'Contas fixas', open: (p) => clickButton(p, ['Nova conta fixa']) },
  { file: 'nova-pessoa', label: 'Pessoas', open: (p) => clickButton(p, ['Nova pessoa']), scroll: false },
  { file: 'nova-meta', label: 'Metas', open: (p) => clickButton(p, ['Nova meta']) }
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
    // A resposta de um pedido feito antes de a página recarregar não é desta conta.
    if (!w) return
    window.__graoPendentes--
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
    // O que é da casca do PC (o backend das capturas não tem, como o celular): a tela some com cada parte.
    if (['update', 'background', 'ai'].includes(space)) continue
    api[space] ??= {}
    api[space][method] = (...args) => call(channel, args)
  }
  window.grao = api
  // No celular, a página é a do servidor local do PC: a ligação com ele (sempre conectada aqui) faz a tela ser a
  // do celular de verdade (sem Backup e Celular nas Configurações, por exemplo).
  if (${phone}) window.graoLan = { state: 'conectado', subscribe: () => () => {} }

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
  if (phone) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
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
    ).catch(async (error) => {
      // O que não parou, para o erro dizer onde olhar.
      const why = await evaluate(`JSON.stringify({
        fontes: document.fonts.status, pendentes: window.__graoPendentes,
        ocupado: !!document.querySelector('[aria-busy="true"]'),
        imagens: [...document.images].filter((i) => !(i.complete && i.naturalWidth > 0)).map((i) => i.src).slice(0, 3),
        animacoes: document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.animationName ?? a.transitionProperty ?? a.id ?? a.constructor.name).slice(0, 5),
        mudouHa: Math.round(performance.now() - window.__graoUltimaMudanca)
      })`).catch(() => '?')
      throw new Error(`${error.message} (${why})`)
    })

  return { send, evaluate, waitFor, settled, errors }
}

/**
 * Clica (um clique sintético, dentro da página) no item do menu com este rótulo. No celular, uma tela que não está
 * na barra de baixo fica em "Mais": abre a folha e clica nela.
 */
async function goTo(page, label) {
  const name = JSON.stringify(label)
  const clicked = await page.evaluate(`(() => {
    const b = document.querySelector('nav[aria-label="Menu"] button[aria-label=' + ${JSON.stringify(name)} + ']')
    if (!b) return false
    b.click()
    return true
  })()`)
  if (!clicked) {
    await openMore(page)
    const inSheet = await page.evaluate(`(() => {
      const b = [...document.querySelectorAll('[role="dialog"] button')].find((x) => x.getAttribute('aria-label') === ${name} || x.textContent.trim() === ${name})
      if (!b) return false
      b.click()
      return true
    })()`)
    if (!inSheet) throw new Error(`o menu não tem ${label}`)
  }
  await page.waitFor(`a tela ${label}`, `document.querySelector('main')?.getAttribute('aria-label') === ${name} && !document.querySelector('[role="dialog"]')`)
}

/** Abre a folha "Mais" da barra de baixo do celular. */
async function openMore(page) {
  const opened = await page.evaluate(`(() => {
    const b = document.querySelector('nav[aria-label="Menu"] button[aria-label="Mais"]')
    if (!b) return false
    b.click()
    return true
  })()`)
  if (!opened) throw new Error('a barra de baixo não tem "Mais"')
  await page.waitFor('a folha Mais', `!!document.querySelector('[role="dialog"]')`)
}

/** Clica no primeiro botão da tela com um destes textos ou rótulos e espera um diálogo abrir. */
async function clickButton(page, names) {
  const clicked = await page.evaluate(`(() => {
    const names = ${JSON.stringify(names)}
    const all = [...document.querySelectorAll('button')]
    for (const n of names) {
      const b = all.find((x) => !x.disabled && (x.getAttribute('aria-label') === n || x.textContent.trim() === n))
      if (b) { b.click(); return true }
    }
    return false
  })()`)
  if (!clicked) throw new Error(`nenhum botão ${names.join(' / ')}`)
  await page.waitFor('o diálogo abrir', `!!document.querySelector('[role="dialog"]')`)
}

/** Em Investimentos, abre a primeira caixinha, com o gráfico. */
async function openFirstBox(page) {
  await page.waitFor('as caixinhas', `!!document.querySelector('main h2 button')`)
  await page.evaluate(`document.querySelector('main h2 button').click()`)
  await page.waitFor('a caixinha', `document.querySelector('main')?.textContent.includes('Plano de aportes')`)
  await page.evaluate(`[...document.querySelectorAll('main button')].find((b) => b.textContent.trim() === 'Ver gráfico').click()`)
  await page.waitFor('o gráfico', `!!document.querySelector('main [role="slider"] svg')`)
}

/** No Calendário, abre o dia de hoje. */
async function openToday(page) {
  const clicked = await page.evaluate(`(() => {
    const b = document.querySelector('main [aria-current="date"]') ?? document.querySelector('main [data-today]')
    const target = b?.closest('button') ?? b
    if (!target) return false
    target.click()
    return true
  })()`)
  if (!clicked) throw new Error('o calendário não marca hoje')
  await page.waitFor('o dia abrir', `!!document.querySelector('[role="dialog"]')`)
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

/** Fecha os diálogos abertos (o X de cada um, de cima para baixo) e espera sumirem. */
async function closeDialogs(page) {
  for (let i = 0; i < 4; i++) {
    const closed = await page.evaluate(`(() => {
      const all = [...document.querySelectorAll('[role="dialog"] [data-dialog-close]')]
      const last = all.at(-1)
      if (!last) return false
      last.click()
      return true
    })()`)
    if (!closed) break
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  await page.waitFor('os diálogos fecharem', `!document.querySelector('[role="dialog"]')`)
}

/** Uma imagem PNG da tela como está agora (sem otimizar: a revisão não vai para o repositório). */
async function grab(page, file) {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  writeFileSync(file, Buffer.from(data, 'base64'))
}

/**
 * Rola o que está à vista (o corpo do diálogo aberto, senão a rolagem da tela) uma altura para baixo; devolve se
 * andou.
 */
async function scrollDown(page) {
  return page.evaluate(`(() => {
    const dialogs = [...document.querySelectorAll('[role="dialog"] [data-dialog-body]')]
    const el = dialogs.at(-1) ?? document.querySelector('main [data-scroll]') ?? document.querySelector('main > div')
    if (!el) return false
    const before = el.scrollTop
    el.scrollTop = before + el.clientHeight - 96
    return el.scrollTop > before
  })()`)
}

/** A revisão do celular: cada variante (tamanho e tema) com todas as telas e formulários. */
async function review(page) {
  for (const variant of REVIEW_VARIANTS.filter((v) => !onlyVariants || onlyVariants.includes(v.name))) {
    const dir = join(reviewDir, variant.name)
    mkdirSync(dir, { recursive: true })
    await page.send('Emulation.setDeviceMetricsOverride', { width: variant.width, height: variant.height, deviceScaleFactor: 3, mobile: true })
    await page.send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-color-scheme', value: variant.dark ? 'dark' : 'light' }] })
    await page.send('Page.reload', {})
    await page.waitFor('o app abrir', `!!document.querySelector('nav[aria-label="Menu"]')`)
    for (const shot of REVIEW_SHOTS.filter((x) => !onlyShots || onlyShots.includes(x.file))) {
      try {
        await reviewShot(page, shot, dir)
      } catch (error) {
        // Um roteiro que falha não para a revisão: anota, fecha o que ficou aberto e segue.
        console.error(`capturas: ${variant.name}/${shot.file}: ${error.message}`)
        page.errors.length = 0
        await closeDialogs(page).catch(() => {})
      }
    }
    log(`revisão ${variant.name} pronta`)
  }
}

/**
 * `--auditoria`: o que a imagem não mostra direito, ao lado de cada captura (`<roteiro>.json`): campos com fonte
 * menor que 16 px (o iPhone dá zoom), alvos de toque à vista menores que 40 px e o que passa da largura da tela.
 * Só o que está na camada de cima (o diálogo aberto, senão a tela e a barra).
 */
const AUDIT = `(() => {
  const dialogs = [...document.querySelectorAll('[role="dialog"]')]
  const scope = dialogs.at(-1) ?? document
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && r.bottom > 0 && r.top < innerHeight
  }
  const name = (el) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.tagName).trim().slice(0, 40)
  const small = [...scope.querySelectorAll('input:not([type=checkbox]):not([type=radio]), textarea, select')]
    .filter(visible).filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
    .map((el) => name(el) + ' ' + getComputedStyle(el).fontSize)
  const targets = [...scope.querySelectorAll('button, a[href], [role="button"], [role="tab"], [role="radio"], [role="gridcell"], input, select')]
    .filter(visible)
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ el, r }) => (r.width < 40 || r.height < 40) && !el.closest('[aria-hidden="true"]'))
    .map(({ el, r }) => name(el) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height))
  const wide = [...scope.querySelectorAll('*')].filter(visible)
    .filter((el) => el.getBoundingClientRect().right > innerWidth + 1 && !el.closest('[data-scroll-x]'))
    .map((el) => el.tagName + '.' + String(el.className).slice(0, 40) + ' ' + Math.round(el.getBoundingClientRect().right))
  return { campos: small, alvos: [...new Set(targets)], largura: wide.slice(0, 15) }
})()`

/** Um roteiro da revisão: a tela, o diálogo (se houver) e as alturas roladas. */
async function reviewShot(page, shot, dir) {
  await goTo(page, shot.label)
  if (shot.after) await shot.after(page)
  await page.settled()
  if (shot.open) {
    await shot.open(page)
    await page.settled()
  }
  if (page.errors.length) throw new Error(`na tela ${shot.label}:\n  ${page.errors.join('\n  ')}`)
  await grab(page, join(dir, `${shot.file}.png`))
  if (process.argv.includes('--auditoria')) writeFileSync(join(dir, `${shot.file}.json`), JSON.stringify(await page.evaluate(AUDIT), null, 1))
  if (shot.scroll !== false) {
    for (let n = 2; n <= 6 && (await scrollDown(page)); n++) {
      await page.settled()
      await grab(page, join(dir, `${shot.file}-${n}.png`))
    }
  }
  if (shot.open) await closeDialogs(page)
}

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
  // `--sem-dados`: o banco vazio (os estados vazios de cada tela).
  if (!process.argv.includes('--sem-dados')) {
    await seed(call, AGORA)
    log('dados de demonstração gravados')
  }

  const profile = join(opened.tmp, 'navegador')
  mkdirSync(profile)
  log(`navegador sem cabeça: ${executable}`)
  const browser = launch(executable, profile)
  opened.browser = browser
  const page = await openPage(browser, server)
  await page.waitFor('o app abrir', `!!document.querySelector('nav[aria-label="Menu"]')`)

  if (reviewDir) {
    await review(page)
    return
  }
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
