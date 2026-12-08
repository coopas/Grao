import { app, clipboard, ClipboardItem, Menu, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Conferência da rodada final de correções, só em desenvolvimento e sempre escondida:
// GRAO_SHOTS=<pasta> GRAO_SHOTS_FLOW=tf GRAO_SHOTS_HIDDEN=1 GRAO_USER_DATA=<pasta vazia>.
// Tira o menu (como no app empacotado), confere no próprio webContents os atalhos de edição dos
// campos e os do app, e grava as capturas `tf-*.png` nos dois tamanhos.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SIZES: [number, number][] = [
  [1280, 820],
  [1040, 680]
]

function within<T>(promise: Promise<T>, ms = 5000): Promise<T | undefined> {
  return Promise.race([promise.catch(() => undefined), wait(ms).then(() => undefined)])
}

/** Contas, lançamentos com etiquetas e uma conta a pagar daqui a dois dias. */
const SEED = `(async () => {
  const g = window.grao
  if ((await g.accounts.list()).length > 0) return 'já semeado'
  const iso = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
  const acc = async (name, type, cents) => (await g.accounts.create({ name, type, initialBalanceCents: cents })).value.id
  const nubank = await acc('Nubank', 'corrente', 420000)
  const carteira = await acc('Carteira', 'dinheiro', 15000)
  const cats = await g.categories.list()
  const cat = (name, kind = 'despesa') => cats.find((c) => c.name === name && c.kind === kind).id
  const tx = (o) => g.transactions.create({ status: 'pago', destAccountId: null, notes: '', tags: [], ...o })
  await tx({ kind: 'receita', date: iso(-2), amountCents: 620000, accountId: nubank, categoryId: cat('Salário', 'receita'), description: 'Salário' })
  await tx({ kind: 'despesa', date: iso(0), amountCents: 4676, accountId: nubank, categoryId: cat('Transporte'), description: 'Uber', tags: ['trabalho'] })
  await tx({ kind: 'despesa', date: iso(0), amountCents: 3032, accountId: carteira, categoryId: cat('Restaurante'), description: 'Almoço', tags: ['Trabalho', 'casa'] })
  await tx({ kind: 'despesa', date: iso(-1), amountCents: 32296, accountId: nubank, categoryId: cat('Mercado'), description: 'Mercado da semana', tags: ['casa'] })
  await tx({ kind: 'despesa', date: iso(-1), amountCents: 8900, accountId: nubank, categoryId: cat('Restaurante'), description: 'Jantar', tags: ['viagem'] })
  await tx({ kind: 'despesa', status: 'pendente', date: iso(2), amountCents: 12990, accountId: nubank, categoryId: cat('Internet e telefone'), description: 'Internet' })
  return 'semeado'
})()`

export async function runFixShots(win: BrowserWindow, dir: string): Promise<void> {
  try {
    await run(win, dir)
  } finally {
    app.quit() // nunca deixar uma janela (escondida) viva se o roteiro quebrar
  }
}

async function run(win: BrowserWindow, dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  // Como no app empacotado no Windows: nenhum menu, nenhum acelerador do menu padrão.
  Menu.setApplicationMenu(null)
  win.webContents.setBackgroundThrottling(false)
  const js = <T = unknown>(code: string, ms?: number) => within(win.webContents.executeJavaScript(code, true) as Promise<T>, ms)
  const log = (...a: unknown[]) => console.log('tf:', ...a)
  const clickText = (selector: string, text: string) =>
    js(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)}))?.click()`)
  const clickLabel = (label: string) => js(`document.querySelector('[aria-label=${JSON.stringify(label)}]')?.click()`)
  const fill = (selector: string, value: string) =>
    js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return 'sem campo'
      el.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return 'ok'
    })()`)
  type Mod = 'control' | 'shift'
  const key = (keyCode: string, modifiers: Mod[] = []) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    if (keyCode === 'Return') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }
  const type = async (text: string) => {
    for (const ch of text) {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: ch })
      win.webContents.sendInputEvent({ type: 'char', keyCode: ch })
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: ch })
      await wait(20)
    }
  }
  const shot = async (name: string, settle = 900) => {
    await wait(settle)
    await within(win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))', true), 2000)
    for (let attempt = 0; attempt < 3; attempt++) {
      win.webContents.invalidate()
      const image = await within(win.webContents.capturePage(), 3000)
      if (image) {
        writeFileSync(join(dir, `${name}.png`), image.toPNG())
        log('captura', name)
        return
      }
    }
    console.error(`capturas: ${name} não capturada`)
  }
  const size = (w: number, h: number) => {
    if (win.isMaximized()) win.unmaximize()
    win.setSize(w, h)
  }
  const go = async (label: string) => {
    await clickLabel(label)
    await wait(700)
  }
  const closeDialogs = async () => {
    for (let i = 0; i < 3; i++) {
      key('Escape')
      await wait(350)
      await clickText('[role="dialog"] button', 'Descartar')
    }
    await wait(300)
  }

  await wait(1200)
  log('dados:', await js(SEED, 15000))
  await js(`localStorage.setItem('grao.sidebar', 'open'); window.grao.settings.set('reduzirMovimento', 'false')`)
  win.webContents.reload()
  await wait(1800)

  // CSP do index.html e a tela de pé com ela.
  log('csp:', await js(`document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content`))
  log('renderizou:', await js(`!!document.querySelector('main') && document.querySelectorAll('nav button').length`))
  log('menu do app:', Menu.getApplicationMenu() === null ? 'nenhum' : 'existe')

  // Atalhos sem menu: os do app e os de edição de texto do Chromium.
  size(1280, 820)
  await go('Início')
  win.webContents.focus()
  const sidebarBefore = await js(`localStorage.getItem('grao.sidebar')`)
  key('B', ['control'])
  await wait(700)
  log('Ctrl+B (menu lateral):', sidebarBefore, '->', await js(`localStorage.getItem('grao.sidebar')`))
  key('B', ['control'])
  await wait(700)
  key('N', ['control'])
  await wait(800)
  log('Ctrl+N abre o lançamento rápido:', await js(`!!document.querySelector('[role="dialog"]')`))
  await js(`document.querySelector('[role="dialog"] input[type="text"]:not([inputmode])')?.focus()`)
  await type('feira')
  const value = () => js<string>(`document.activeElement?.value`)
  log('digitado:', await value())
  key('A', ['control'])
  await wait(150)
  log('Ctrl+A seleciona tudo:', await js(`[document.activeElement.selectionStart, document.activeElement.selectionEnd].join('-')`))
  key('Z', ['control'])
  await wait(200)
  log('Ctrl+Z desfaz a digitação:', JSON.stringify(await value()))
  key('Z', ['control', 'shift'])
  await wait(200)
  log('Ctrl+Shift+Z refaz:', JSON.stringify(await value()))

  // Copiar e colar passam pela área de transferência do sistema: guarda o que havia e devolve logo
  // depois. Com imagem ou arquivos lá, o teste é pulado para não mexer no que a pessoa copiou.
  // No Windows, texto copiado vem também embrulhado em formatos OLE: contam como texto.
  const OLE = /^electron application\/osclipboard;format="(DataObject|Ole Private Data)"$/
  const saved = await clipboard.read().catch(() => null)
  const types = (saved ?? []).flatMap((item) => item.types)
  if (saved && types.every((t) => t.startsWith('text/') || OLE.test(t))) {
    const htmlItem = saved.find((item) => item.types.includes('text/html'))
    const before = {
      text: await clipboard.readText(),
      html: htmlItem ? await ((await htmlItem.getType('text/html')) as Blob).text() : null
    }
    try {
      await js(`document.activeElement.select()`)
      key('C', ['control'])
      await wait(250)
      const copied = await clipboard.readText()
      await js(`(() => { const el = document.activeElement; el.setSelectionRange(el.value.length, el.value.length) })()`)
      key('V', ['control'])
      await wait(250)
      log('Ctrl+C / Ctrl+V:', JSON.stringify(copied), '->', JSON.stringify(await value()))
      await js(`document.activeElement.select()`)
      key('X', ['control'])
      await wait(250)
      log('Ctrl+X recorta:', JSON.stringify(await value()), JSON.stringify(await clipboard.readText()))
    } finally {
      const data: Record<string, string> = { 'text/plain': before.text }
      if (before.html !== null) data['text/html'] = before.html
      await clipboard.write([new ClipboardItem(data)])
      log('área de transferência devolvida:', (await clipboard.readText()) === before.text)
    }
  } else {
    log('Ctrl+C / Ctrl+V: pulado (a área de transferência tem', types.join(', ') || 'algo ilegível', ')')
  }
  // Ctrl+R e Ctrl+W sem menu: a página continua a mesma e a janela, aberta.
  const marker = await js(`window.__tf = Date.now()`)
  key('R', ['control'])
  key('W', ['control'])
  key('I', ['control', 'shift'])
  await wait(1200)
  log(
    'Ctrl+R / Ctrl+W / Ctrl+Shift+I sem efeito:',
    (await js(`window.__tf`)) === marker,
    !win.isDestroyed(),
    !win.webContents.isDevToolsOpened()
  )
  await closeDialogs()

  for (const [w, h] of SIZES) {
    size(w, h)
    const tag = `${w}x${h}`
    await wait(400)

    // "Marcar como pago": pede a data (hoje, para a pendente futura) e a conta.
    await go('Lançamentos')
    await clickLabel('Marcar como pago')
    await shot(`tf-marcar-pago-${tag}`, 900)
    log('data sugerida:', await js(`document.querySelector('[role="dialog"] input[type="date"]')?.value`))
    await closeDialogs()

    // Configurações › Etiquetas: lista, juntar e excluir.
    await go('Configurações')
    await clickText('[role="radio"]', 'Etiquetas')
    await shot(`tf-etiquetas-${tag}`, 900)
    await clickLabel('Renomear casa')
    await wait(600)
    await fill('[role="dialog"] input[type="text"]', 'Trabalho')
    await clickText('[role="dialog"] button[type="submit"]', 'Salvar')
    await shot(`tf-etiquetas-juntar-${tag}`, 900)
    await closeDialogs()
    await clickLabel('Excluir casa')
    await shot(`tf-etiquetas-excluir-${tag}`, 900)
    await closeDialogs()

    // Conta com saldo ilegível: "Valor inválido" no campo, nada gravado.
    await go('Contas')
    await clickText('main button', 'Nova conta')
    await wait(700)
    await fill('[role="dialog"] input[type="text"]:not([inputmode])', 'Poupança da viagem')
    await clickText('[role="dialog"] [role="radio"]', 'Poupança')
    await fill('[role="dialog"] input[inputmode="decimal"]', '1.23,45')
    await clickText('[role="dialog"] button[type="submit"]', 'Criar conta')
    await shot(`tf-conta-valor-invalido-${tag}`, 900)
    await closeDialogs()

    // Barra do Início em Semana: Lançamentos com a pílula "Período".
    await go('Início')
    await clickText('[role="radio"]', 'Semana')
    await wait(1200)
    await js(`document.querySelector('button[aria-label$="Ver lançamentos"]')?.click()`)
    await shot(`tf-periodo-${tag}`, 1400)
    log('pílula:', await js(`[...document.querySelectorAll('button[aria-label^="Remover filtro Período"]')].map(b => b.textContent).join(' | ')`))
    await go('Início')
    await clickText('[role="radio"]', 'Mês')
    await wait(500)
  }
  log('contas gravadas (a do saldo ilegível não entra):', await js(`window.grao.accounts.list().then(l => l.map(a => a.name).join(', '))`))
}
