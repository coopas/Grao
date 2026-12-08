import { app, type BrowserWindow } from 'electron'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { answerDialogs } from './dev-shots-backup'
import { tools } from './dev-shots-cartoes'

// Conferência final da entrega 2 (Tarefa 16), só em desenvolvimento, sempre com a janela escondida:
//   GRAO_SHOTS=<pasta> GRAO_SHOTS_HIDDEN=1 GRAO_USER_DATA=<pasta nova> GRAO_SHOTS_FLOW=<roteiro> npm run dev
// - `cartoes-final`: semeia pela ponte um mês cheio (cinco contas, três cartões, parcelas, contas fixas em
//   todos os estados, pendentes e vencidos, uns trezentos lançamentos em quatro meses) e captura cada tela,
//   gaveta e diálogo nos dois tamanhos, com o menu aberto e fechado, e uma passada com "Reduzir movimento"
//   (`c-16-*.png`). No terminal, a auditoria de texto pequeno e cortado de cada captura.
// - `cartoes-final-vazio`: as telas sem dados (estados vazios).
// - `cartoes-final-recuperacao`: a tela que aparece quando o banco não abre (a pasta de dados vem com um
//   `grao.db` estragado).
// - `backup-entrega2`: o teste de fumaça (conta, compra em 3x, conta fixa, pagamento da fatura, backup e
//   CSV exportados para GRAO_SMOKE_OUT, importação do backup de volta), registrado em `c-16-fumaca.json`.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const SEED = `(async () => {
  const g = window.grao
  if ((await g.accounts.list()).length > 0) return 'já semeado'
  const must = (r, what) => { if (!r || !r.ok) throw new Error(what + ': ' + JSON.stringify(r)); return r.value }
  const pad = (n) => String(n).padStart(2, '0')
  const d = new Date()
  const on = (months, day) => { const x = new Date(d.getFullYear(), d.getMonth() + months, day); return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()) }
  const today = on(0, d.getDate())
  const cats = await g.categories.list()
  const cat = (name, kind = 'despesa') => (cats.find((c) => c.name === name && c.kind === kind) || cats.find((c) => c.kind === kind)).id
  const acc = async (name, type, cents) => must(await g.accounts.create({ name, type, initialBalanceCents: cents }), name).id
  const nubank = await acc('Nubank', 'corrente', 742000)
  const reserva = await acc('Reserva', 'poupanca', 1850000)
  const carteira = await acc('Carteira', 'dinheiro', 25000)
  const inter = await acc('Inter', 'corrente', 120000)
  const antiga = await acc('Conta antiga', 'corrente', 5000)
  const card = async (name, limit, closingDay, dueDay, pay, art) => must(await g.cards.create({ name, limitCents: limit, closingDay, dueDay, payAccountId: pay, artKey: art }), name).id
  const roxinho = await card('Roxinho', 800000, 3, 15, nubank, 'contas/carteira')
  const laranja = await card('Laranjinha', 300000, 1, 5, reserva, null)
  const azul = await card('Azul', 400000, 3, 15, inter, 'contas/investimento')
  const tx = async (over) => must(await g.transactions.create({
    kind: 'despesa', status: 'pago', amountCents: 0, accountId: null, cardId: null, destAccountId: null, categoryId: null,
    description: '', notes: '', tags: [], ...over
  }), over.description)
  // Quatro meses de conta: salário, aluguel, mercado e o miúdo de todo dia.
  const daily = [['Padaria', 'Mercado', 1890], ['Uber', 'Transporte', 2370], ['Almoço', 'Restaurante', 3290], ['Farmácia', 'Farmácia', 4560],
    ['Café', 'Restaurante', 890], ['Mercado da semana', 'Mercado', 21340], ['Pizza de sexta', 'Delivery', 6890], ['Cinema', 'Lazer', 5400]]
  let n = 0
  for (let m = -3; m <= 0; m++) {
    const last = m === 0 ? d.getDate() : 28
    await tx({ kind: 'receita', date: on(m, Math.min(5, last)), amountCents: 620000, accountId: nubank, categoryId: cat('Salário', 'receita'), description: 'Salário' })
    if (m < 0) await tx({ date: on(m, 10), amountCents: 180000, accountId: nubank, categoryId: cat('Aluguel'), description: 'Aluguel' })
    for (let day = 1; day <= last; day++) {
      for (let k = 0; k < 3; k++) {
        const [description, category, cents] = daily[(day * 3 + k + m * 7 + 64) % daily.length]
        const account = [nubank, carteira, inter][(day + k) % 3]
        await tx({ date: on(m, day), amountCents: cents + ((day * 37 + k * 11) % 900), accountId: account, categoryId: cat(category), description, tags: k === 0 ? ['dia a dia'] : [] })
        n++
      }
    }
    if (m < 0) await tx({ kind: 'transferencia', date: on(m, 12), amountCents: 50000, accountId: nubank, destAccountId: reserva, description: 'Guardar para a viagem' })
  }
  await tx({ date: on(-2, 14), amountCents: 4200, accountId: antiga, categoryId: cat('Outros'), description: 'Tarifa da conta antiga' })
  must(await g.accounts.update(antiga, { archived: true }), 'arquivar')
  // Roxinho: a fatura que fechou dia 3 vence dia 15; compras na aberta e um celular em 6x.
  await tx({ date: on(-1, 12), amountCents: 28790, cardId: roxinho, categoryId: cat('Mercado'), description: 'Mercado do mês' })
  await tx({ date: on(-1, 24), amountCents: 13440, cardId: roxinho, categoryId: cat('Restaurante'), description: 'Jantar de aniversário com a família toda' })
  await tx({ date: on(0, Math.min(4, d.getDate())), amountCents: 8990, cardId: roxinho, categoryId: cat('Delivery'), description: 'Pizza' })
  await tx({ date: on(-1, 20), amountCents: 239940, cardId: roxinho, categoryId: cat('Compras'), description: 'Celular novo', installments: 6 })
  // Laranjinha: fechou dia 1, venceu dia 5, sem pagamento (vencida).
  await tx({ date: on(-1, 9), amountCents: 21900, cardId: laranja, categoryId: cat('Combustível'), description: 'Posto' })
  // Azul: geladeira em 2x e um pagamento maior que tudo: a sobra abate a 2ª parcela e o resto fica de crédito.
  const geladeira = await tx({ date: on(0, Math.min(2, d.getDate())), amountCents: 40000, cardId: azul, categoryId: cat('Compras'), description: 'Geladeira', installments: 2 })
  must(await g.cards.pay({ cardId: azul, invoiceId: geladeira.invoiceId, accountId: inter, amountCents: 50000, date: today }), 'pagamento adiantado')
  // Pendentes: vencido, de hoje, futuros e uma receita.
  await tx({ date: on(0, Math.max(1, d.getDate() - 4)), status: 'pendente', amountCents: 9870, accountId: nubank, categoryId: cat('Contas de casa'), description: 'Conta de água' })
  await tx({ date: today, status: 'pendente', amountCents: 4590, accountId: nubank, categoryId: cat('Assinaturas'), description: 'Música' })
  await tx({ date: on(0, d.getDate() + 6), status: 'pendente', amountCents: 21350, accountId: nubank, categoryId: cat('Contas de casa'), description: 'Luz' })
  await tx({ kind: 'receita', date: on(0, d.getDate() + 9), status: 'pendente', amountCents: 150000, accountId: reserva, categoryId: cat('Freelance', 'receita'), description: 'Freela do site' })
  // Contas fixas: manual com a do mês passado vencida, automática, no cartão, pausada, encerrada e com valor novo.
  const fixed = async (over) => must(await g.recurrences.create({
    kind: 'despesa', accountId: nubank, cardId: null, destAccountId: null, categoryId: null, notes: '', unit: 'mes', every: 1,
    endDate: null, auto: false, ...over
  }), over.description)
  await fixed({ description: 'Internet', amountCents: 9990, categoryId: cat('Internet e telefone'), startDate: on(-1, 20) })
  const academia = await fixed({ description: 'Academia', amountCents: 11900, categoryId: cat('Academia'), startDate: on(-2, 5), auto: true })
  must(await g.recurrences.changeAmount(academia.id, on(1, 5), 12900), 'valor novo')
  await fixed({ description: 'Streaming', amountCents: 5590, accountId: null, cardId: roxinho, categoryId: cat('Assinaturas'), startDate: on(-1, 18), auto: true })
  const seguro = await fixed({ description: 'Seguro do carro', amountCents: 21900, categoryId: cat('Carro'), startDate: on(-2, 25), auto: true })
  must(await g.recurrences.setPaused(seguro.id, true), 'pausar')
  const curso = await fixed({ description: 'Curso de inglês', amountCents: 32000, categoryId: cat('Educação'), startDate: on(-3, 8), auto: true })
  must(await g.recurrences.end(curso.id, on(0, Math.max(1, d.getDate() - 1))), 'encerrar')
  await fixed({ kind: 'receita', description: 'Aluguel do quarto', amountCents: 90000, categoryId: cat('Aluguel recebido', 'receita'), startDate: on(-1, 28) })
  return 'ok: ' + (n + 30) + ' lançamentos'
})().catch((e) => ({ error: String(e && e.message || e) }))`

export async function runEntrega2Shots(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  try {
    mkdirSync(dir, { recursive: true })
    await wait(1500)
    if (flow === 'cartoes-final-recuperacao') return await recoveryScreen(win, dir)
    if (flow === 'cartoes-final-vazio') return await allScreens(win, dir, 'vazio')
    if (flow === 'backup-entrega2') return await smoke(win, dir)
    return await allScreens(win, dir, 'cheio')
  } finally {
    app.quit() // nunca deixar uma janela escondida viva se o roteiro quebrar
  }
}

async function recoveryScreen(win: BrowserWindow, dir: string): Promise<void> {
  const { shot, each } = tools(win, dir)
  await each(async (w) => {
    await shot(`c-16-recuperacao-${w}`, 1200)
  })
}

async function allScreens(win: BrowserWindow, dir: string, data: 'cheio' | 'vazio'): Promise<void> {
  const t = tools(win, dir)
  const { js, log, clickText, clickLabel, key, shot, sidebar, each } = t
  await js(`window.grao.settings.set('reduzirMovimento', 'false')`)
  if (data === 'cheio') log('dados:', JSON.stringify(await js(SEED, 240000)))
  const escape = async () => {
    key('Escape')
    await wait(500)
  }
  const nav = async (label: string) => {
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 }) // tira o mouse de cima de uma linha
    await clickLabel(label)
    await wait(900)
  }
  /** Passa o mouse (eventos só para esta janela) sobre o primeiro elemento do seletor. */
  const hover = async (selector: string) => {
    const at = await js<{ x: number; y: number } | null>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el) return null
      el.scrollIntoView({ block: 'center' })
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
    })()`)
    if (at) win.webContents.sendInputEvent({ type: 'mouseMove', x: at.x, y: at.y })
    await wait(300)
  }
  const todayIso = await js<string>(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') })()`)

  const pass = async (suffix: string, w: number) => {
    const name = (screen: string) => `c-16-${data === 'vazio' ? 'vazio-' : ''}${screen}-${w}${suffix}`
    await nav('Início')
    await shot(name('inicio'), 1400)
    await nav('Lançamentos')
    await shot(name('lancamentos'))
    if (data === 'vazio') {
      for (const [label, screen] of [['Calendário', 'calendario'], ['Contas', 'contas'], ['Cartões', 'cartoes'], ['Contas fixas', 'recorrentes']]) {
        await nav(label)
        await shot(name(screen))
      }
      return
    }
    await clickText('main button', 'Lançar')
    await shot(name('lancamentos-form'), 800)
    await escape()
    await clickLabel('Filtrar por tipo')
    await shot(name('lancamentos-filtro'), 600)
    await escape()
    await nav('Calendário')
    await shot(name('calendario'))
    await js(`document.querySelector('[role="grid"] [data-date="${todayIso}"]')?.click()`)
    await shot(name('calendario-dia'), 800)
    await hover('[role="dialog"] section[aria-label="O que aconteceu neste dia"] li')
    await shot(name('calendario-dia-hover'), 500)
    await escape()
    await nav('Contas')
    await shot(name('contas'))
    await nav('Cartões')
    await shot(name('cartoes'))
    await clickText('main button', 'Novo cartão')
    await shot(name('cartoes-form'), 800)
    await escape()
    await clickText('main h2 button', 'Roxinho')
    await shot(name('cartao-fatura'), 1200)
    await clickText('main section button', 'Pagar fatura')
    await shot(name('cartao-pagar'), 800)
    await escape()
    await hover('main section[aria-label="Compras desta fatura"] li')
    await shot(name('cartao-fatura-hover'), 500)
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 2 })
    await clickText('main button', 'Cartões')
    await wait(900)
    await clickText('main h2 button', 'Azul')
    await shot(name('cartao-credito'), 1200)
    await nav('Contas fixas')
    await shot(name('recorrentes'), 1200)
    await clickText('main button', 'Nova conta fixa')
    await shot(name('recorrentes-form'), 800)
    await escape()
    await js(`[...document.querySelectorAll('main li button')].find((b) => b.textContent.trim() === 'Internet')?.click()`)
    await shot(name('recorrentes-detalhe'), 900)
    await js(`[...document.querySelectorAll('[role="dialog"] ul[aria-label="Ações"] button')].find((b) => b.textContent.trim().startsWith('Encerrar'))?.click()`)
    await shot(name('recorrentes-encerrar'), 800)
    await escape()
    await escape()
    await nav('Configurações')
    for (const tab of ['Categorias', 'Etiquetas', 'Preferências', 'Backup']) {
      await clickText('[role="radio"]', tab)
      await shot(name(`configuracoes-${tab.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')}`), 800)
    }
  }

  for (const state of ['open', 'closed'] as const) {
    await sidebar(state)
    await each((w) => pass(state === 'open' ? '' : '-fechado', w))
  }
  if (data === 'cheio') {
    await js(`window.grao.settings.set('reduzirMovimento', 'true')`)
    await sidebar('open')
    await each((w) => pass('-reduzido', w))
    await js(`window.grao.settings.set('reduzirMovimento', 'false')`)
  }
}

/** Teste de fumaça pela ponte, como as telas: o resultado vai para `c-16-fumaca.json`. */
async function smoke(win: BrowserWindow, dir: string): Promise<void> {
  const { js, log } = tools(win, dir)
  const out = process.env['GRAO_SMOKE_OUT']
  if (!out) throw new Error('GRAO_SMOKE_OUT faltando')
  mkdirSync(out, { recursive: true })
  const backupFile = join(out, 'fumaca.grao')
  const csvFile = join(out, 'fumaca.csv')
  const result: Record<string, unknown> = {}
  const step = async (name: string, code: string) => {
    const value = await js(code, 30000)
    result[name] = value
    log(name, JSON.stringify(value))
    return value
  }
  const prelude = `const g = window.grao
    const must = (r, what) => { if (!r || !r.ok) throw new Error(what + ': ' + JSON.stringify(r)); return r.value }
    const pad = (n) => String(n).padStart(2, '0')
    const d = new Date()
    const today = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())`
  await step('criar', `(async () => { ${prelude}
    const cats = await g.categories.list()
    const cat = (name) => cats.find((c) => c.name === name && c.kind === 'despesa').id
    const conta = must(await g.accounts.create({ name: 'Corrente', type: 'corrente', initialBalanceCents: 500000 }), 'conta')
    const card = must(await g.cards.create({ name: 'Cartão', limitCents: 500000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null }), 'cartão')
    const compra = must(await g.transactions.create({ kind: 'despesa', status: 'pago', date: today, amountCents: 30000, accountId: null, cardId: card.id,
      destAccountId: null, categoryId: cat('Mercado'), description: 'Geladeira', notes: '', tags: [], installments: 3 }), 'compra')
    const fixa = must(await g.recurrences.create({ kind: 'despesa', accountId: conta.id, cardId: null, destAccountId: null, categoryId: cat('Internet e telefone'),
      description: 'Internet', notes: '', unit: 'mes', every: 1, startDate: today, endDate: null, auto: true, amountCents: 9990 }), 'conta fixa')
    const pago = must(await g.cards.pay({ cardId: card.id, invoiceId: compra.invoiceId, accountId: conta.id, amountCents: 10000, date: today }), 'pagamento')
    const all = (await g.transactions.list({ limit: 500 })).rows
    return { parcelas: all.filter((t) => t.installment).map((t) => t.installment.number + '/' + t.installment.count), contaFixa: fixa.id,
      pagamento: pago.amountCents, total: all.length }
  })().catch((e) => ({ error: String(e && e.message || e) }))`)

  answerDialogs({ save: backupFile })
  await step('exportar', `window.grao.backup.export()`)
  answerDialogs({ save: csvFile })
  await step('csv', `window.grao.backup.exportCsv()`)
  const csv = existsSync(csvFile) ? readFileSync(csvFile, 'utf8') : ''
  result['csvLinhas'] = csv.split('\r\n').filter(Boolean).length
  result['csvCabecalho'] = csv.split('\r\n')[0]
  result['csvParcelas'] = csv.split('\r\n').filter((l) => l.includes(' de 3;')).length
  result['backupBytes'] = existsSync(backupFile) ? statSync(backupFile).size : 0
  // Muda os dados e importa o backup de volta: a mudança some.
  await step('mudar', `(async () => { ${prelude}
    const conta = (await g.accounts.list())[0]
    const cats = await g.categories.list()
    must(await g.transactions.create({ kind: 'despesa', status: 'pago', date: today, amountCents: 100, accountId: conta.id, cardId: null, destAccountId: null,
      categoryId: cats.find((c) => c.kind === 'despesa').id, description: 'Depois do backup', notes: '', tags: [] }), 'depois')
    return (await g.transactions.list({ limit: 500 })).total
  })()`)
  answerDialogs({ open: backupFile })
  await step('escolher', `window.grao.backup.pick()`)
  const reloaded = new Promise<void>((resolve) => win.webContents.once('did-finish-load', () => resolve()))
  await step('importar', `window.grao.backup.import(${JSON.stringify(backupFile)})`)
  await Promise.race([reloaded, wait(10000)])
  await wait(1500)
  await step('depois', `(async () => {
    const rows = (await window.grao.transactions.list({ limit: 500 })).rows
    return { total: rows.length, semMudanca: !rows.some((t) => t.description === 'Depois do backup'), contasFixas: (await window.grao.recurrences.list()).length }
  })()`)
  writeFileSync(join(dir, 'c-16-fumaca.json'), JSON.stringify(result, null, 2))
}
