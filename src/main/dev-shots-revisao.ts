import { app, type BrowserWindow, type Rectangle } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Revisão 1 (menu claro com blocos, botão no menu, valores mais firmes), só em desenvolvimento:
// GRAO_SHOTS=<pasta> GRAO_SHOTS_FLOW=revisao GRAO_SHOTS_HIDDEN=1 com GRAO_USER_DATA numa pasta de
// teste já semeada (scripts/semear-lancamentos.mjs <pasta> --realista). Grava `r1-*.png` nos dois
// tamanhos e, no terminal, a auditoria de texto pequeno e de cortes.
// GRAO_SHOTS_FLOW=revisao-abrir só abre e fecha (cria o banco da pasta nova).

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SIZES: [number, number][] = [
  [1280, 820],
  [1040, 680]
]

function within<T>(promise: Promise<T>, ms = 5000): Promise<T | undefined> {
  return Promise.race([promise.catch(() => undefined), wait(ms).then(() => undefined)])
}

/** Texto abaixo de 11px e texto cortado que não esteja escondido de propósito. */
const AUDIT = `(() => {
  const out = []
  const seen = new Set()
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('.visually-hidden, [aria-hidden="true"] svg')) continue
    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').trim()
    if (!text) continue
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > innerHeight) continue
    const size = parseFloat(cs.fontSize)
    if (size < 11) { const k = 'pequeno ' + size + 'px: ' + text.slice(0, 40); if (!seen.has(k)) { seen.add(k); out.push(k) } }
    if (el.scrollWidth > el.clientWidth + 1 && (cs.overflow.includes('hidden') || cs.textOverflow === 'ellipsis')) {
      const k = 'cortado: ' + text.slice(0, 50) + ' (' + el.clientWidth + '/' + el.scrollWidth + ')'
      if (!seen.has(k)) { seen.add(k); out.push(k) }
    }
  }
  const nav = document.querySelector('nav[aria-label="Menu"]')
  if (nav && nav.getBoundingClientRect().bottom > innerHeight) out.push('menu passa da janela')
  const list = document.querySelector('nav[aria-label="Menu"] ul')
  if (list) out.push('contas: ' + list.clientHeight + '/' + list.scrollHeight + 'px visíveis')
  return out
})()`

export async function runRevisaoShots(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  try {
    if (flow === 'revisao-abrir') {
      await wait(2500)
      return
    }
    await run(win, dir)
  } finally {
    app.quit() // nunca deixar uma janela (escondida) viva se o roteiro quebrar
  }
}

async function run(win: BrowserWindow, dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  win.webContents.setBackgroundThrottling(false)
  const js = <T = unknown>(code: string, ms?: number) => within(win.webContents.executeJavaScript(code, true) as Promise<T>, ms)
  const log = (...a: unknown[]) => console.log('revisao:', ...a)
  const clickLabel = (label: string) => js(`document.querySelector('[aria-label=${JSON.stringify(label)}]')?.click()`)

  const capture = async (name: string, rect?: Rectangle) => {
    await within(win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))', true), 2000)
    for (let attempt = 0; attempt < 3; attempt++) {
      win.webContents.invalidate()
      const image = await within(rect ? win.webContents.capturePage(rect) : win.webContents.capturePage(), 3000)
      if (image) {
        writeFileSync(join(dir, `${name}.png`), image.toPNG())
        return true
      }
    }
    console.error(`capturas: ${name} não capturada`)
    return false
  }
  const shot = async (name: string, settle = 900) => {
    await wait(settle)
    if (await capture(name)) {
      const audit = await js<string[]>(AUDIT)
      log(name, !audit ? 'auditoria falhou' : audit.length ? `\n    ${audit.join('\n    ')}` : 'ok')
    }
  }
  const size = (w: number, h: number) => {
    if (win.isMaximized()) win.unmaximize()
    win.setSize(w, h)
  }
  const go = async (label: string) => {
    await clickLabel(label)
    await wait(700)
  }
  const sidebar = async (state: 'open' | 'closed') => {
    await js(`localStorage.setItem('grao.sidebar', '${state}')`)
    win.webContents.reload()
    await wait(1800)
  }
  const toggle = () => js(`document.querySelector('button[aria-expanded][aria-label$="menu"]')?.click()`)
  const weight = (w: number | null) =>
    js(`(() => {
      let s = document.getElementById('r1-peso')
      if (!s) { s = document.createElement('style'); s.id = 'r1-peso'; document.head.appendChild(s) }
      s.textContent = ${w === null ? "''" : `':root { --fw-amount: ${w} !important }'`}
    })()`)
  const rectOf = (selector: string) =>
    js<Rectangle | null>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.floor(r.left) - 8, y: Math.floor(r.top) - 8, width: Math.ceil(r.width) + 16, height: Math.ceil(r.height) + 16 }
    })()`)

  await js(`window.grao.settings.set('reduzirMovimento', 'false')`)
  await sidebar('open')
  for (const [w, h] of SIZES) {
    const tag = `${w}x${h}`
    size(w, h)
    await go('Início')
    await shot(`r1-inicio-aberto-${tag}`, 1400)
    await go('Contas')
    await shot(`r1-contas-${tag}`)
    await go('Lançamentos')
    await shot(`r1-lancamentos-${tag}`)
    // Conta clicada no menu, com Lançamentos já na tela.
    await js(`document.querySelector('nav[aria-label="Menu"] ul button')?.click()`)
    await shot(`r1-conta-no-menu-${tag}`)
    await go('Início')
    await wait(600)
    await toggle()
    await shot(`r1-transicao-fechando-${tag}`, 140)
    await shot(`r1-inicio-fechado-${tag}`, 1200)
    await toggle()
    await shot(`r1-transicao-abrindo-${tag}`, 120)
    await wait(1200)
  }

  // Totais lado a lado nos pesos 500 e 600 (só o recorte da linha dos três cartões).
  size(1280, 820)
  await go('Início')
  await wait(1200)
  for (const w of [500, 600]) {
    await weight(w)
    await wait(400)
    const rect = await rectOf('main [class*="totals"]')
    if (rect) await capture(`r1-totais-peso-${w}`, rect)
  }
  await weight(null)
  // Dica do botão do menu (hover simulado no próprio webContents).
  const t = await rectOf('button[aria-expanded][aria-label$="menu"]')
  if (t) win.webContents.sendInputEvent({ type: 'mouseMove', x: t.x + t.width / 2, y: t.y + t.height / 2 })
  await shot('r1-dica-botao-1280x820', 500)
}
