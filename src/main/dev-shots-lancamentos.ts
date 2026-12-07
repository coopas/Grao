import { app, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Roteiro de capturas da tela Lançamentos (só em desenvolvimento, com GRAO_SHOTS e
// GRAO_SHOTS_FLOW=lancamentos). Lança pela própria interface, então usa o banco de
// GRAO_USER_DATA: aponte para uma pasta vazia. Com GRAO_SHOTS_FLOW=lancamentos-muitos
// só rola a lista até o fim (banco semeado por scripts/semear-lancamentos.mjs) e mede.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SIZES: [number, number][] = [
  [1280, 820],
  [1040, 680]
]

function within<T>(promise: Promise<T>, ms = 5000): Promise<T | undefined> {
  return Promise.race([promise.catch(() => undefined), wait(ms).then(() => undefined)])
}

function isoDaysAgo(n: number): string {
  const d = new Date()
  d.setDate(d.getDate() - n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

interface Entry {
  kind: 'Despesa' | 'Receita' | 'Transferência'
  amount: string
  description: string
  daysAgo: number
  account: string
  dest?: string
  category?: string
  pending?: boolean
  tags?: string[]
}

export async function runLancamentosShots(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  win.webContents.setBackgroundThrottling(false)
  win.setAlwaysOnTop(true)
  win.focus()
  const js = <T = unknown>(code: string, ms?: number) => within(win.webContents.executeJavaScript(code, true) as Promise<T>, ms)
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
    if (keyCode === 'Return' && modifiers.length === 0) win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }
  const typeText = async (text: string) => {
    for (const ch of text) {
      win.webContents.sendInputEvent({ type: 'char', keyCode: ch })
      await wait(15)
    }
  }
  const shot = async (name: string, settle = 900) => {
    await wait(settle)
    for (let attempt = 0; attempt < 3; attempt++) {
      win.webContents.invalidate()
      const image = await within(win.webContents.capturePage(), 3000)
      if (image) {
        writeFileSync(join(dir, `${name}.png`), image.toPNG())
        return
      }
    }
    console.error(`capturas: ${name} não capturada`)
  }
  const bothSizes = async (name: string, settle = 900) => {
    for (const [w, h] of SIZES) {
      if (win.isMaximized()) win.unmaximize()
      win.setSize(w, h)
      await shot(`t10-${name}-${w}x${h}`, settle)
    }
    win.setSize(SIZES[0][0], SIZES[0][1])
  }
  const dialog = '[role="dialog"][aria-labelledby]'
  const openPicker = (index: number) =>
    js(`document.querySelectorAll('${dialog} button[aria-haspopup="listbox"]')[${index}]?.click()`)

  async function enter(e: Entry, submit: 'click' | 'none' = 'click'): Promise<void> {
    key('N', ['control'])
    await wait(700)
    if (e.kind !== 'Despesa') await clickText(`${dialog} [role="radio"]`, e.kind)
    await fill(`${dialog} input[inputmode="decimal"]`, e.amount)
    await fill(`${dialog} input[placeholder^="Ex.:"]:not([maxlength])`, e.description)
    await fill(`${dialog} input[type="date"]`, isoDaysAgo(e.daysAgo))
    await openPicker(0)
    await wait(250)
    await clickText(`${dialog} [role="option"]`, e.account)
    await wait(150)
    if (e.dest || e.category) {
      await openPicker(1)
      await wait(250)
      await clickText(`${dialog} [role="option"]`, (e.dest ?? e.category)!)
      await wait(150)
    }
    if (e.pending) await clickText(`${dialog} [role="radio"]`, 'Pendente')
    for (const tag of e.tags ?? []) {
      await js(`document.querySelector('${dialog} input[maxlength="40"]')?.focus()`)
      await typeText(tag)
      key('Return')
      await wait(100)
    }
    if (submit === 'click') {
      await clickText(`${dialog} button[type="submit"]`, 'Lançar')
      await wait(1000)
    }
  }

  await js(`localStorage.setItem('grao.sidebar', 'open')`)
  await wait(500)

  if (flow === 'lancamentos-muitos') {
    await clickLabel('Lançamentos')
    await wait(1200)
    await bothSizes('muitos-inicio', 600)
    // Mês semeado inteiro: rola até o fim, página por página, medindo.
    const started = Date.now()
    let lastCount = -1
    for (let i = 0; i < 200; i++) {
      const state = await js<{ rows: number; total: string; end: boolean }>(`(() => {
        const scroller = [...document.querySelectorAll('main *')].find(e => getComputedStyle(e).overflowY === 'auto')
        scroller.scrollTop = scroller.scrollHeight
        const rows = document.querySelectorAll('main li[data-kind]').length
        return { rows, total: document.querySelector('main p')?.textContent ?? '', end: document.body.textContent.includes('Fim da lista') }
      })()`)
      if (state?.end) {
        console.log(`capturas: fim da lista com ${state.rows} linhas (${state.total}) em ${Date.now() - started} ms`)
        break
      }
      if (state && state.rows !== lastCount) lastCount = state.rows
      await wait(120)
    }
    // Tempo de um quadro com tudo carregado: rola de cima a baixo e mede o pior intervalo.
    const jank = await js<number>(
      `new Promise((resolve) => {
        const scroller = [...document.querySelectorAll('main *')].find(e => getComputedStyle(e).overflowY === 'auto')
        let worst = 0, last = performance.now(), y = 0
        function step(now) {
          worst = Math.max(worst, now - last); last = now
          y += 400; scroller.scrollTop = scroller.scrollHeight - y
          if (y < scroller.scrollHeight) requestAnimationFrame(step); else resolve(Math.round(worst))
        }
        requestAnimationFrame(step)
      })`,
      60000
    )
    console.log(`capturas: pior quadro rolando a lista inteira: ${jank} ms`)
    await js(`(() => { const s = [...document.querySelectorAll('main *')].find(e => getComputedStyle(e).overflowY === 'auto'); s.scrollTop = s.scrollHeight })()`)
    await bothSizes('muitos-fim', 900)
    app.quit()
    return
  }

  // Lista vazia, sem conta nenhuma.
  await clickLabel('Lançamentos')
  await wait(800)
  await bothSizes('vazio')

  // Contas criadas pela gaveta de Contas (que já tem o próprio roteiro de capturas).
  await clickLabel('Contas')
  await wait(800)
  for (const [name, type, money] of [
    ['Nubank', 'Conta corrente', '1.000,00'],
    ['Carteira', 'Dinheiro', '50,00']
  ]) {
    await clickText('button', 'Nova conta')
    await wait(700)
    await fill(`${dialog} input[type="text"]:not([inputmode])`, name)
    await clickText(`${dialog} [role="radio"]`, type)
    await fill(`${dialog} input[inputmode="decimal"]`, money)
    await wait(200)
    await clickText(`${dialog} button[type="submit"]`, 'Criar conta')
    await wait(1200)
  }
  await clickLabel('Lançamentos')
  await wait(800)

  const entries: Entry[] = [
    { kind: 'Despesa', amount: '45,00', description: 'Pizza', daysAgo: 3, account: 'Nubank', category: 'Delivery', tags: ['viagem'] },
    { kind: 'Despesa', amount: '189,90', description: 'Conta de internet', daysAgo: 3, account: 'Nubank', category: 'Internet', pending: true },
    { kind: 'Transferência', amount: '200,00', description: 'Saque', daysAgo: 1, account: 'Nubank', dest: 'Carteira' },
    { kind: 'Despesa', amount: '32,90', description: 'Almoço', daysAgo: 1, account: 'Carteira', category: 'Restaurante' },
    { kind: 'Receita', amount: '4.200,00', description: 'Salário', daysAgo: 0, account: 'Nubank', category: 'Salário' },
    { kind: 'Despesa', amount: '86,40', description: 'Mercado da semana', daysAgo: 0, account: 'Nubank', category: 'Mercado', tags: ['casa'] }
  ]
  for (const e of entries) await enter(e)
  await bothSizes('lista', 1200)

  // Gaveta de despesa com o seletor de categoria aberto e uma busca digitada.
  await enter({ kind: 'Despesa', amount: '23,50', description: 'Farmácia', daysAgo: 0, account: 'Nubank' }, 'none')
  await openPicker(1)
  await wait(300)
  await bothSizes('gaveta-categorias', 700)
  await typeText('far')
  await bothSizes('gaveta-categorias-busca', 500)
  key('Escape')
  await wait(300)
  await clickText(`${dialog} [role="radio"]`, 'Transferência')
  await wait(200)
  await openPicker(1)
  await wait(250)
  await clickText(`${dialog} [role="option"]`, 'Carteira')
  await bothSizes('gaveta-transferencia', 700)
  // Esc com o formulário preenchido: pede confirmação.
  key('Escape')
  await bothSizes('gaveta-descartar', 600)
  await clickText('[role="dialog"] button', 'Descartar')
  await wait(700)

  // Filtros ativos.
  await clickLabel('Filtrar por tipo')
  await wait(300)
  await bothSizes('filtro-aberto', 500)
  await clickText('[role="option"]', 'Despesas')
  await wait(300)
  await clickLabel('Filtrar por conta')
  await wait(300)
  await clickText('[role="option"]', 'Nubank')
  await wait(700)
  await bothSizes('filtros', 700)

  // Busca sem resultado.
  await fill('input[type="search"]', 'passagem aérea')
  await wait(900)
  await bothSizes('busca-vazia', 700)
  await clickText('main button', 'Limpar filtros')
  await wait(900)

  // Excluir e o aviso com "Desfazer".
  await js(`document.querySelector('[aria-label="Excluir Pizza"]')?.click()`)
  await wait(400)
  await bothSizes('desfazer', 400)
  await clickText('[role="status"] button', 'Desfazer')
  await wait(1200)
  await bothSizes('depois-de-desfazer', 900)

  // Ctrl+N a partir de Contas, e os saldos.
  await clickLabel('Contas')
  await wait(900)
  await bothSizes('contas-saldos', 1200)
  key('N', ['control'])
  await bothSizes('contas-ctrl-n', 900)
  key('Escape')
  await wait(500)
  app.quit()
}
