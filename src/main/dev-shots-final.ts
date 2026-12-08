import { app, screen, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Conferência final (Tarefa 14), só em desenvolvimento: GRAO_SHOTS=<pasta> GRAO_SHOTS_FLOW=final
// com GRAO_USER_DATA numa pasta vazia. Semeia dados pela própria ponte (window.grao), percorre
// todas as telas nos dois tamanhos e grava `t14-*.png`; no terminal, a auditoria de texto
// pequeno e de cortes de cada tela.
// GRAO_SHOTS_FLOW=final-ajustes refaz só Preferências, Backup e os avisos com gaveta ou modal;
// final-reduzido, só as capturas com "Reduzir movimento"; final-arte, a conferência das artes.
// Com GRAO_SHOTS_HIDDEN=1 a janela fica fora da tela (sem aparecer nem roubar o foco).
// GRAO_SHOTS_FLOW=final-janela é para um teste à mão, com o mouse de verdade: deixa a janela em
// 100,100 por 90 s e registra posição, maximizada, menu e diálogo sempre que mudam (arrastar a
// faixa, duplo clique nela, botão do menu, "+ Lançar").

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SIZES: [number, number][] = [
  [1280, 820],
  [1040, 680]
]

function within<T>(promise: Promise<T>, ms = 5000): Promise<T | undefined> {
  return Promise.race([promise.catch(() => undefined), wait(ms).then(() => undefined)])
}

/** Dados de exemplo: três contas, cinco meses de lançamentos e contas a pagar. */
const SEED = `(async () => {
  const g = window.grao
  if ((await g.accounts.list()).length > 0) return 'já semeado'
  const iso = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
  const acc = async (name, type, cents) => (await g.accounts.create({ name, type, initialBalanceCents: cents })).value.id
  const nubank = await acc('Nubank', 'corrente', 420000)
  const carteira = await acc('Carteira', 'dinheiro', 15000)
  const reserva = await acc('Reserva', 'poupanca', 1800000)
  const cats = await g.categories.list()
  const cat = (name, kind = 'despesa') => cats.find((c) => c.name === name && c.kind === kind).id
  const tx = (o) => g.transactions.create({ status: 'pago', destAccountId: null, notes: '', tags: [], ...o })
  for (let m = 4; m >= 1; m--) {
    await tx({ kind: 'receita', date: iso(-30 * m - 2), amountCents: 620000, accountId: nubank, categoryId: cat('Salário', 'receita'), description: 'Salário' })
    await tx({ kind: 'despesa', date: iso(-30 * m), amountCents: 180000 + m * 9000, accountId: nubank, categoryId: cat('Aluguel'), description: 'Aluguel' })
    await tx({ kind: 'despesa', date: iso(-30 * m + 3), amountCents: 52000 - m * 3000, accountId: nubank, categoryId: cat('Mercado'), description: 'Mercado do mês' })
  }
  await tx({ kind: 'receita', date: iso(-2), amountCents: 620000, accountId: nubank, categoryId: cat('Salário', 'receita'), description: 'Salário' })
  await tx({ kind: 'despesa', date: iso(0), amountCents: 4676, accountId: nubank, categoryId: cat('Transporte'), description: 'Uber', tags: ['trabalho'] })
  await tx({ kind: 'despesa', date: iso(-1), amountCents: 32296, accountId: nubank, categoryId: cat('Mercado'), description: 'Mercado da semana', tags: ['casa'] })
  await tx({ kind: 'despesa', date: iso(-1), amountCents: 3032, accountId: carteira, categoryId: cat('Restaurante'), description: 'Almoço' })
  await tx({ kind: 'despesa', date: iso(-3), amountCents: 11990, accountId: nubank, categoryId: cat('Academia'), description: 'Academia' })
  await tx({ kind: 'despesa', date: iso(-4), amountCents: 6890, accountId: nubank, categoryId: cat('Delivery'), description: 'Pizza de sexta' })
  await tx({ kind: 'despesa', date: iso(-5), amountCents: 3990, accountId: nubank, categoryId: cat('Assinaturas'), description: 'Streaming' })
  await tx({ kind: 'transferencia', date: iso(-6), amountCents: 50000, accountId: nubank, destAccountId: reserva, categoryId: null, description: 'Guardar para a viagem' })
  await tx({ kind: 'despesa', status: 'pendente', date: iso(-3), amountCents: 9870, accountId: nubank, categoryId: cat('Contas de casa'), description: 'Conta de água' })
  await tx({ kind: 'despesa', status: 'pendente', date: iso(0), amountCents: 4590, accountId: nubank, categoryId: cat('Assinaturas'), description: 'Música' })
  await tx({ kind: 'despesa', status: 'pendente', date: iso(5), amountCents: 12990, accountId: nubank, categoryId: cat('Internet e telefone'), description: 'Internet' })
  await tx({ kind: 'receita', status: 'pendente', date: iso(9), amountCents: 150000, accountId: nubank, categoryId: cat('Freelance', 'receita'), description: 'Pagamento do cliente' })
  await tx({ kind: 'despesa', status: 'pendente', date: iso(12), amountCents: 89000, accountId: nubank, categoryId: cat('Impostos e taxas'), description: 'IPTU' })
  await g.categories.create({ name: 'Padaria', kind: 'despesa', parentId: cat('Mercado'), artKey: null })
  return 'semeado'
})()`

/**
 * Auditoria da tela visível: texto abaixo de 11px e texto cortado (reticências ou corte) que
 * não esteja de propósito escondido. Devolve linhas para o terminal.
 */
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
  return out
})()`

export async function runFinalShots(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  try {
    await runFinal(win, dir, flow)
  } finally {
    if (flow !== 'final-janela') app.quit() // nunca deixar uma janela (escondida) viva se o roteiro quebrar
  }
}

async function runFinal(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  win.webContents.setBackgroundThrottling(false)
  const js = <T = unknown>(code: string, ms?: number) => within(win.webContents.executeJavaScript(code, true) as Promise<T>, ms)
  const log = (...a: unknown[]) => console.log('final:', ...a)

  if (flow === 'final-janela') return windowCheck(win, js, log)
  if (flow === 'final-arte') return artCheck(win, dir, js, log)

  // Com GRAO_SHOTS_HIDDEN=1 a janela é fora da tela: nada de trazer para a frente.
  if (process.env['GRAO_SHOTS_HIDDEN'] !== '1') {
    win.setAlwaysOnTop(true)
    win.focus()
  }
  const clickText = (selector: string, text: string) =>
    js(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)}))?.click()`)
  const clickLabel = (label: string) => js(`document.querySelector('[aria-label=${JSON.stringify(label)}]')?.click()`)
  const fill = (selector: string, value: string) =>
    js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return
      el.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
  const key = (keyCode: string, modifiers: ('control' | 'shift')[] = []) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }
  const shot = async (name: string, settle = 900) => {
    await wait(settle)
    await within(win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))', true), 2000)
    for (let attempt = 0; attempt < 3; attempt++) {
      win.webContents.invalidate()
      const image = await within(win.webContents.capturePage(), 3000)
      if (image) {
        writeFileSync(join(dir, `${name}.png`), image.toPNG())
        const audit = await js<string[]>(AUDIT)
        log(name, !audit ? 'auditoria falhou' : audit.length ? `\n    ${audit.join('\n    ')}` : 'ok')
        return
      }
    }
    console.error(`capturas: ${name} não capturada`)
  }
  const size = (w: number, h: number) => {
    if (win.isMaximized()) win.unmaximize()
    win.setSize(w, h)
  }
  const scrollTo = (where: 'top' | 'bottom') =>
    js(`(() => {
      const s = [...document.querySelectorAll('main *')].find(e => getComputedStyle(e).overflowY === 'auto')
      if (s) s.scrollTop = ${where === 'top' ? 0 : 's.scrollHeight'}
    })()`)
  const go = async (label: string) => {
    await clickLabel(label)
    await wait(700)
    await scrollTo('top')
  }
  const sidebar = async (state: 'open' | 'closed') => {
    await js(`localStorage.setItem('grao.sidebar', '${state}')`)
    win.webContents.reload()
    await wait(1800)
  }
  const mouseTo = async (selector: string) => {
    const p = await js<{ x: number; y: number } | null>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.left + r.width * 0.45), y: Math.round(r.top + r.height / 2) }
    })()`)
    if (p) win.webContents.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y })
  }
  const mouseAway = () => win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 300 })
  const reduceMotion = (on: boolean) => js(`window.grao.settings.set('reduzirMovimento', '${on}')`)

  // Avisos com uma janela aberta, nos dois tamanhos.
  const dialogShots = async () => {
    const tag = Date.now() % 10000
    // Modal com aviso à vista: cria uma conta (aviso "Conta criada") e logo pede para arquivá-la.
    for (const [w, h] of SIZES) {
      size(w, h)
      await go('Contas')
      await clickText('main button', 'Nova conta')
      await wait(700)
      await fill('[role="dialog"] input[type="text"]:not([inputmode])', `Viagem ${w}-${tag}`)
      await clickText('[role="dialog"] [role="radio"]', 'Poupança')
      await wait(200)
      await clickText('[role="dialog"] button[type="submit"]', 'Criar conta')
      await wait(900)
      await clickLabel(`Arquivar Viagem ${w}-${tag}`)
      await shot(`t14-modal-aviso-${w}x${h}`, 700)
      key('Escape')
      await wait(500)
      // Gaveta com aviso: editar a conta logo depois de outro aviso.
      await clickLabel(`Arquivar Viagem ${w}-${tag}`)
      await wait(500)
      await clickText('[role="dialog"] button', 'Arquivar')
      await wait(400)
      await clickText('main button', 'Nova conta')
      await shot(`t14-gaveta-aviso-${w}x${h}`, 700)
      key('Escape')
      await wait(600)
    }
  }

  // Configurações em uma coluna: Preferências e Backup.
  const settingsShots = async () => {
    for (const [w, h] of SIZES) {
      size(w, h)
      await go('Configurações')
      await clickText('[role="radio"]', 'Preferências')
      await shot(`t14-preferencias-${w}x${h}`, 700)
      await clickText('[role="radio"]', 'Backup')
      await shot(`t14-backup-${w}x${h}`, 900)
    }
  }

  // Movimento reduzido ligado (GRAO_SHOTS_FLOW=final-reduzido roda só esta parte).
  const reducedShots = async () => {
    await reduceMotion(true)
    await sidebar('open')
    for (const [w, h] of SIZES) {
      size(w, h)
      await go('Início')
      await shot(`t14-reduzido-inicio-${w}x${h}`, 1000)
      await go('Configurações')
      await shot(`t14-reduzido-configuracoes-${w}x${h}`, 800)
    }
    await reduceMotion(false)
  }

  log('dados:', await js(SEED, 15000))
  if (flow === 'final-ajustes') {
    await reduceMotion(false)
    await sidebar('open')
    await settingsShots()
    await dialogShots()
    app.quit()
    return
  }
  if (flow === 'final-reduzido') {
    await reducedShots()
    app.quit()
    return
  }
  await reduceMotion(false)
  await sidebar('open')

  for (const [w, h] of SIZES) {
    size(w, h)
    await wait(400)
    const tag = `${w}x${h}`
    await go('Início')
    await shot(`t14-inicio-${tag}`, 1400)
    await scrollTo('bottom')
    await shot(`t14-inicio-fim-${tag}`)

    await go('Lançamentos')
    await shot(`t14-lancamentos-${tag}`, 1200)
    await mouseTo('main li[data-kind]')
    await shot(`t14-lancamentos-hover-${tag}`, 500)
    mouseAway()
    // Foco pelo teclado de verdade: Tab até a ferramenta "Duplicar" da primeira linha.
    await js(`document.activeElement?.blur(); document.querySelector('main input')?.focus()`)
    for (let i = 0; i < 40; i++) {
      const label = await js<string>(`document.activeElement?.getAttribute('aria-label') ?? ''`)
      if (label?.startsWith('Duplicar')) break
      key('Tab')
      await wait(60)
    }
    await shot(`t14-lancamentos-foco-${tag}`, 400)
    await js(`document.activeElement?.blur()`)

    key('N', ['control'])
    await wait(700)
    await fill('[role="dialog"] input[inputmode="decimal"]', '42,90')
    await fill('[role="dialog"] input[type="text"]:not([inputmode])', 'Farmácia')
    await shot(`t14-rapido-${tag}`, 700)
    key('Escape')
    await wait(300)
    await clickText('[role="dialog"] button', 'Descartar')
    await wait(600)

    await go('Contas')
    await shot(`t14-contas-${tag}`, 1000)

    await go('Configurações')
    await shot(`t14-configuracoes-${tag}`, 1000)
    await mouseTo('main li [aria-label^="Renomear Restaurante"]')
    await shot(`t14-configuracoes-hover-${tag}`, 500)
    mouseAway()
    await clickText('[role="radio"]', 'Preferências')
    await shot(`t14-preferencias-${tag}`, 700)
    await clickText('[role="radio"]', 'Backup')
    await shot(`t14-backup-${tag}`, 900)
  }

  await dialogShots()

  // Menu fechado.
  await sidebar('closed')
  for (const [w, h] of SIZES) {
    size(w, h)
    await go('Início')
    await shot(`t14-menu-fechado-inicio-${w}x${h}`, 1400)
    await go('Lançamentos')
    await shot(`t14-menu-fechado-lancamentos-${w}x${h}`, 1000)
  }
  await reducedShots()
  app.quit()
}

/**
 * Conferência das artes (com uma arte de categoria tirada do lugar antes de abrir): em
 * Configurações, quais categorias mostram imagem e quais mostram o substituto.
 */
async function artCheck(
  win: BrowserWindow,
  dir: string,
  js: <T = unknown>(code: string, ms?: number) => Promise<T | undefined>,
  log: (...a: unknown[]) => void
): Promise<void> {
  if (win.isMaximized()) win.unmaximize()
  win.setSize(1280, 820)
  await wait(1200)
  await js(`document.querySelector('[aria-label="Configurações"]')?.click()`)
  await wait(1500)
  const rows = await js<string[]>(`[...document.querySelectorAll('main li')].slice(0, 6).map((li) => {
    const name = li.querySelector('[class*="name"]')?.textContent?.trim()
    const img = li.querySelector('img')
    return name + ': ' + (img && img.naturalWidth > 0 ? 'imagem ' + img.getAttribute('src') : 'substituto')
  })`)
  log('artes:', `\n    ${(rows ?? []).join('\n    ')}`)
  const image = await within(win.webContents.capturePage(), 3000)
  if (image) writeFileSync(join(dir, 't14-arte-ausente-1280x820.png'), image.toPNG())
  app.quit()
}

/** Janela parada em lugar conhecido; o estado sai no terminal para conferir um teste com o mouse real. */
async function windowCheck(
  win: BrowserWindow,
  js: <T = unknown>(code: string, ms?: number) => Promise<T | undefined>,
  log: (...a: unknown[]) => void
): Promise<void> {
  if (win.isMaximized()) win.unmaximize()
  win.setBounds({ x: 100, y: 100, width: 1040, height: 680 })
  await wait(800)
  log('escala', screen.getDisplayMatching(win.getBounds()).scaleFactor)
  let last = ''
  const until = Date.now() + 90_000
  while (Date.now() < until) {
    const b = win.getBounds()
    const ui = await js<string>(
      `localStorage.getItem('grao.sidebar') + ' dialogo=' + !!document.querySelector('[role="dialog"]')`,
      1000
    )
    const now = `janela x=${b.x} y=${b.y} w=${b.width} h=${b.height} maximizada=${win.isMaximized()} menu=${ui}`
    if (now !== last) log(now)
    last = now
    await wait(250)
  }
  app.quit()
}
