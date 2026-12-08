import { app, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Roteiros escondidos desta entrega (cartões, recorrências, calendário), só em desenvolvimento:
// GRAO_SHOTS=<pasta> GRAO_SHOTS_FLOW=cartoes-api GRAO_SHOTS_HIDDEN=1 GRAO_USER_DATA=<pasta nova> npm run dev
// `cartoes-api`: do próprio renderizador, pela ponte `window.grao`, cria uma conta, um cartão, uma compra em
// 3x, paga parte da fatura, cria uma conta fixa no cartão e outra na conta e lê o painel e o calendário. Grava
// tudo em `<pasta>/c-9-api.json` e fecha o app. `cartoes` (Tarefa 10) e `cartoes-fatura` (Tarefa 11): ver abaixo.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Roda no renderizador: só a ponte, como as telas. Devolve o que leu (ou o erro). */
const SCRIPT = `(async () => {
  const g = window.grao
  const must = (r, what) => { if (!r || !r.ok) throw new Error(what + ': ' + JSON.stringify(r)); return r.value }
  const pad = (n) => String(n).padStart(2, '0')
  const d = new Date()
  const today = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
  const cats = await g.categories.list()
  const cat = (name) => cats.find((c) => c.name === name && c.kind === 'despesa').id
  const conta = must(await g.accounts.create({ name: 'Corrente', type: 'corrente', initialBalanceCents: 500000 }), 'conta')
  const card = must(await g.cards.create({ name: 'Nubank', limitCents: 500000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null }), 'cartão')
  const choices = must(await g.cards.choices(card.id, today), 'escolhas')
  const compra = must(await g.transactions.create({
    kind: 'despesa', status: 'pago', date: today, amountCents: 30000, accountId: null, cardId: card.id, destAccountId: null,
    categoryId: cat('Mercado'), description: 'Geladeira', notes: '', tags: [], installments: 3
  }), 'compra')
  const firstInvoice = compra.invoiceId
  const pagamento = must(await g.cards.pay({ cardId: card.id, invoiceId: firstInvoice, accountId: conta.id, amountCents: 4000, date: today }), 'pagamento')
  const noCartao = must(await g.recurrences.create({
    kind: 'despesa', accountId: null, cardId: card.id, destAccountId: null, categoryId: cat('Assinaturas'), description: 'Streaming',
    notes: '', unit: 'mes', every: 1, startDate: today, endDate: null, auto: true, amountCents: 5000
  }), 'fixa no cartão')
  const due = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7)
  const dueDate = due.getFullYear() + '-' + pad(due.getMonth() + 1) + '-' + pad(due.getDate())
  const naConta = must(await g.recurrences.create({
    kind: 'despesa', accountId: conta.id, cardId: null, destAccountId: null, categoryId: cat('Internet e telefone'), description: 'Internet',
    notes: '', unit: 'mes', every: 1, startDate: dueDate, endDate: null, auto: false, amountCents: 9990
  }), 'fixa na conta')
  const from = new Date(d.getFullYear(), d.getMonth(), 1 - new Date(d.getFullYear(), d.getMonth(), 1).getDay())
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 41)
  const iso = (x) => x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate())
  const dashboard = await g.dashboard.get('mes', today)
  const calendar = await g.calendar.get(iso(from), iso(to))
  const cards = await g.cards.list()
  const invoices = must(await g.cards.invoices(card.id), 'faturas')
  const recurrences = await g.recurrences.list()
  let refused = null
  try { await g.calendar.get(iso(from), '2999-12-31') } catch (e) { refused = String(e.message || e) }
  return {
    today, choices, compra, pagamento, noCartao: noCartao.id, naConta: naConta.id,
    dashboard: {
      totalCents: dashboard.totalCents, accountsCents: dashboard.accountsCents, cardsOwedCents: dashboard.cardsOwedCents,
      cardsCommittedCents: dashboard.cardsCommittedCents, incomeCents: dashboard.incomeCents, expenseCents: dashboard.expenseCents,
      monthToPayCents: dashboard.monthToPayCents, pendingCount: dashboard.pendingCount, netWorth: dashboard.netWorth,
      agenda: dashboard.agenda.map((i) => [i.type, i.date, i.amountCents ?? i.remainingCents ?? i.tx?.amountCents])
    },
    calendar: calendar.map((i) => [i.type, i.date, i.amountCents ?? i.remainingCents ?? i.tx?.amountCents ?? null]),
    cards: cards.map((c) => ({ name: c.name, position: c.position, current: c.current && [c.current.closeMonth, c.current.remainingCents, c.current.state] })),
    invoices: invoices.map((v) => [v.closeMonth, v.purchasesCents, v.paymentsCents, v.remainingCents, v.state]),
    recurrences: recurrences.map((r) => ({ description: r.description, state: r.state, nextDate: r.nextDate, monthCents: r.monthCents })),
    refused
  }
})().catch((e) => ({ error: String(e && e.message || e) }))`

// `cartoes` (Tarefa 10): tela Cartões vazia; semeia pela ponte três contas, dois cartões (um com a fatura de
// dezembro fechada e paga em parte, compras na aberta e uma compra em 6x; outro com a fatura vencida) e
// captura a grade, a gaveta nova preenchida, a edição com a explicação do fechamento, a confirmação de
// arquivar, o detalhe e o menu fechado, nos dois tamanhos (`c-10-*.png`). No terminal, a auditoria de
// texto pequeno e cortado de cada captura.

const SEED = `(async () => {
  const g = window.grao
  if ((await g.cards.list()).length > 0) return 'já semeado'
  const must = (r, what) => { if (!r || !r.ok) throw new Error(what + ': ' + JSON.stringify(r)); return r.value }
  const pad = (n) => String(n).padStart(2, '0')
  const d = new Date()
  const on = (monthsBack, day) => { const x = new Date(d.getFullYear(), d.getMonth() - monthsBack, day); return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()) }
  const today = on(0, d.getDate())
  const cats = await g.categories.list()
  const cat = (name) => cats.find((c) => c.name === name && c.kind === 'despesa').id
  const acc = async (name, type, cents) => must(await g.accounts.create({ name, type, initialBalanceCents: cents }), name).id
  const nubank = await acc('Nubank', 'corrente', 742000)
  await acc('Carteira', 'dinheiro', 15000)
  const reserva = await acc('Reserva', 'poupanca', 1850000)
  const roxinho = must(await g.cards.create({ name: 'Roxinho', limitCents: 800000, closingDay: 3, dueDay: 15, payAccountId: nubank, artKey: 'contas/carteira' }), 'roxinho')
  const laranja = must(await g.cards.create({ name: 'Laranjinha', limitCents: 300000, closingDay: 1, dueDay: 5, payAccountId: reserva, artKey: null }), 'laranja')
  const buy = async (card, date, cents, category, description, installments = 1) => must(await g.transactions.create({
    kind: 'despesa', status: 'pago', date, amountCents: cents, accountId: null, cardId: card, destAccountId: null,
    categoryId: cat(category), description, notes: '', tags: [], ...(installments > 1 ? { installments } : {})
  }), description)
  const refund = async (card, date, cents, description) => must(await g.transactions.create({
    kind: 'receita', status: 'pago', date, amountCents: cents, accountId: null, cardId: card, destAccountId: null,
    categoryId: (cats.find((c) => c.kind === 'receita' && c.name === 'Outros') || cats.find((c) => c.kind === 'receita') || {}).id ?? null, description, notes: '', tags: []
  }), description)
  // Roxinho: fatura que fechou dia 3 deste mês (vence dia 15), paga em parte; compras na aberta; 6x no fim.
  const mercado = await buy(roxinho.id, on(1, 12), 48790, 'Mercado', 'Mercado do mês')
  await buy(roxinho.id, on(1, 20), 12990, 'Assinaturas', 'Streaming')
  await buy(roxinho.id, on(1, 27), 23450, 'Restaurante', 'Jantar')
  must(await g.cards.pay({ cardId: roxinho.id, invoiceId: mercado.invoiceId, accountId: nubank, amountCents: 40000, date: today }), 'pagamento parcial')
  await buy(roxinho.id, on(0, 4), 8990, 'Delivery', 'Pizza')
  await buy(roxinho.id, on(0, 6), 120000, 'Roupas', 'Casaco', 6)
  await refund(roxinho.id, on(0, 7), 3000, 'Estorno da loja')
  // Laranjinha: a fatura de novembro paga em parte (o resto foi levado para a de dezembro); a que fechou
  // dia 1 e venceu dia 5, paga em parte e vencida.
  const velha = await buy(laranja.id, on(2, 18), 15990, 'Farmácia', 'Farmácia')
  must(await g.cards.pay({ cardId: laranja.id, invoiceId: velha.invoiceId, accountId: reserva, amountCents: 10000, date: on(1, 4) }), 'pagamento parcial de novembro')
  const posto = await buy(laranja.id, on(1, 9), 21900, 'Combustível', 'Posto')
  await buy(laranja.id, on(1, 22), 6450, 'Transporte', 'Uber')
  must(await g.cards.pay({ cardId: laranja.id, invoiceId: posto.invoiceId, accountId: reserva, amountCents: 10000, date: on(0, Math.min(6, d.getDate())) }), 'pagamento parcial de dezembro')
  return (await g.cards.list()).map((c) => [c.name, c.position, c.current && c.current.state, c.due && [c.due.dueDate, c.due.state, c.due.remainingCents]])
})().catch((e) => ({ error: String(e && e.message || e) }))`

const AUDIT = `(() => {
  const out = []
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('.visually-hidden, [aria-hidden="true"] svg')) continue
    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').trim()
    if (!text) continue
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > innerHeight) continue
    if (parseFloat(cs.fontSize) < 11) out.push('pequeno ' + cs.fontSize + ': ' + text.slice(0, 40))
    if (el.scrollWidth > el.clientWidth + 1 && (cs.overflow.includes('hidden') || cs.textOverflow === 'ellipsis')) out.push('cortado: ' + text.slice(0, 50))
  }
  return out
})()`

const SIZES: [number, number][] = [
  [1280, 820],
  [1040, 680]
]

function within<T>(promise: Promise<T>, ms = 5000): Promise<T | undefined> {
  return Promise.race([promise.catch(() => undefined), wait(ms).then(() => undefined)])
}

/** Ferramentas dos roteiros: só janela escondida e entrada pelo próprio webContents. */
function tools(win: BrowserWindow, dir: string) {
  win.webContents.setBackgroundThrottling(false)
  const js = <T = unknown>(code: string, ms?: number) => within(win.webContents.executeJavaScript(code, true) as Promise<T>, ms)
  const log = (...a: unknown[]) => console.log('cartoes:', ...a)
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
  const fillLabel = (label: string, value: string) =>
    js(`(() => {
      const l = [...document.querySelectorAll('[role="dialog"] label')].find((x) => x.textContent.trim() === ${JSON.stringify(label)})
      const el = l && document.getElementById(l.htmlFor)
      if (!el) return
      el.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
  const key = (keyCode: string) => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode })
  }
  const shot = async (name: string, settle = 900) => {
    await wait(settle)
    await js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))', 2000)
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
  const sidebar = async (state: 'open' | 'closed') => {
    await js(`localStorage.setItem('grao.sidebar', '${state}')`)
    win.webContents.reload()
    await wait(1800)
  }
  const go = async () => {
    await clickLabel('Início')
    await wait(500)
    await clickLabel('Cartões')
    await wait(900)
  }
  const each = async (body: (w: number) => Promise<void>) => {
    for (const [w, h] of SIZES) {
      size(w, h)
      await wait(300)
      await body(w)
    }
  }
  return { js, log, clickText, clickLabel, fill, fillLabel, key, shot, size, sidebar, go, each }
}

/** Tela Cartões (Tarefa 10). */
async function cartoesScreen(win: BrowserWindow, dir: string): Promise<void> {
  const { js, log, clickText, clickLabel, fill, fillLabel, key, shot, sidebar, go, each } = tools(win, dir)
  await js(`window.grao.settings.set('reduzirMovimento', 'false')`)
  await sidebar('open')
  await each(async (w) => {
    await go()
    await shot(`c-10-vazio-${w}`)
  })

  log('dados:', JSON.stringify(await js(SEED, 20000)))
  await sidebar('open')

  await each(async (w) => {
    await go()
    await shot(`c-10-cartoes-${w}`, 1400)

    await clickText('main button', 'Novo cartão')
    await wait(700)
    await fillLabel('Nome', 'Viagens')
    await fill('[role="dialog"] input[inputmode="decimal"]', '2.500,00')
    await fillLabel('Fecha no dia', '30')
    await fillLabel('Vence no dia', '7')
    await clickText('[role="dialog"] button[aria-haspopup="listbox"]', '')
    await wait(300)
    await clickText('[role="dialog"] [role="option"]', 'Nubank')
    await clickLabel('Cofrinho')
    await js(`document.activeElement?.blur()`)
    await shot(`c-10-novo-${w}`, 700)
    key('Escape')
    await wait(700)

    await clickLabel('Editar Roxinho')
    await wait(700)
    await fillLabel('Fecha no dia', '20')
    await js(`document.activeElement?.blur()`)
    await shot(`c-10-editar-${w}`, 700)
    await fillLabel('Fecha no dia', '5')
    await js(`document.activeElement?.blur()`)
    await shot(`c-10-editar-passou-${w}`, 500)
    key('Escape')
    await wait(700)

    await clickLabel('Arquivar Laranjinha')
    await shot(`c-10-arquivar-${w}`, 700)
    key('Escape')
    await wait(700)

    await clickText('main h2 button', 'Roxinho')
    await shot(`c-10-detalhe-${w}`, 1000)
    await clickText('main button', 'Cartões')
    await wait(500)
  })

  await sidebar('closed')
  await each(async (w) => {
    await go()
    await shot(`c-10-menu-fechado-${w}`, 1200)
  })
  await sidebar('open')
}

/**
 * Fatura e pagamento (Tarefa 11): semeia como `cartoes` e captura a aberta com parcela e estorno, a fechada
 * paga em parte, a vencida com saldo anterior, a que levou o saldo adiante, as ferramentas de uma linha, a
 * escolha "só esta / esta e as próximas", o modal de pagar (preenchido e pagando a mais) e o estado depois
 * de pagar (com o "Desfazer", que então é usado para voltar ao estado de antes), nos dois tamanhos.
 */
async function faturaScreen(win: BrowserWindow, dir: string): Promise<void> {
  const { js, log, clickText, clickLabel, fill, key, shot, sidebar, go, each } = tools(win, dir)
  const top = () => js(`document.querySelectorAll('*').forEach((el) => { if (el.scrollTop > 0) el.scrollTop = 0 })`)
  const open = async (name: string) => {
    await clickText('main h2 button', name)
    await wait(1200)
    await top()
  }
  const back = async () => {
    await clickText('main button', 'Cartões')
    await wait(600)
  }
  const strip = (label: string) => clickLabel(label)
  const text = () => js<string>(`document.querySelector('main section[aria-label^="Fatura"]')?.innerText`)

  await js(`window.grao.settings.set('reduzirMovimento', 'false')`)
  log('dados:', JSON.stringify(await js(SEED, 20000)))
  await sidebar('open')

  await each(async (w) => {
    await go()
    await open('Roxinho')
    log('roxinho (abre em):', JSON.stringify(await text()))
    await shot(`c-11-fechada-${w}`, 800)
    await js(`[...document.querySelectorAll('nav[aria-label="Faturas do cartão"] button')].find((b) => b.getAttribute('aria-label')?.includes('aberta'))?.click()`)
    await wait(900)
    log('roxinho aberta:', JSON.stringify(await text()))
    await shot(`c-11-aberta-${w}`, 600)
    await js(`document.querySelector('main section[aria-label="Compras desta fatura"]')?.scrollIntoView({ block: 'start' })`)
    await js(`document.querySelector('button[aria-label="Mover Pizza para a fatura anterior"]')?.focus()`)
    await shot(`c-11-acoes-${w}`, 500)
    await clickLabel('Excluir Casaco')
    await shot(`c-11-escopo-${w}`, 700)
    key('Escape')
    await wait(600)
    await back()

    await open('Laranjinha')
    log('laranjinha (abre em):', JSON.stringify(await text()))
    await shot(`c-11-vencida-${w}`, 800)
    await strip('Fatura anterior')
    await wait(800)
    await top()
    log('laranjinha anterior:', JSON.stringify(await text()))
    await shot(`c-11-levada-${w}`, 600)
    await strip('Próxima fatura')
    await wait(800)
    await clickText('main section button', 'Pagar fatura')
    await shot(`c-11-pagar-${w}`, 900)
    await fill('[role="dialog"] input[inputmode="decimal"]', '500,00')
    await shot(`c-11-pagar-mais-${w}`, 500)
    await fill('[role="dialog"] input[inputmode="decimal"]', '243,40')
    await clickText('[role="dialog"] button[type="submit"]', 'Pagar')
    await wait(900)
    log('laranjinha paga:', JSON.stringify(await text()))
    await shot(`c-11-pago-${w}`, 700)
    await clickText('button', 'Desfazer')
    await wait(1200)
    log('laranjinha desfeito:', JSON.stringify(await text()))
    await back()
  })
}

/**
 * Revisão da Tarefa 10 (`c-10b-*`): a grade com dois cartões, as gavetas (cartão novo, edição, conta e
 * lançamento rápido) com o corpo rolado e o rodapé fixo, a confirmação de arquivar e, por último, tudo
 * arquivado com o "Novo cartão" no cabeçalho, nos dois tamanhos.
 */
async function revisaoScreen(win: BrowserWindow, dir: string): Promise<void> {
  const { js, log, clickText, clickLabel, fill, fillLabel, key, shot, sidebar, go, each } = tools(win, dir)
  const scrollBody = (to: 'middle' | 'end') =>
    js(`(() => {
      const b = [...document.querySelectorAll('[data-dialog-body]')].pop()
      if (b) b.scrollTop = ${to === 'end' ? 'b.scrollHeight' : 'Math.round((b.scrollHeight - b.clientHeight) / 2)'}
    })()`)
  const closeDrawer = async () => {
    key('Escape')
    await wait(700)
  }

  await js(`window.grao.settings.set('reduzirMovimento', 'false')`)
  log('dados:', JSON.stringify(await js(SEED, 20000)))
  await sidebar('open')

  await each(async (w) => {
    await go()
    await shot(`c-10b-cartoes-${w}`, 1400)

    await clickText('main button', 'Novo cartão')
    await wait(700)
    await fillLabel('Nome', 'Viagens')
    await fill('[role="dialog"] input[inputmode="decimal"]', '2.500,00')
    await fillLabel('Fecha no dia', '30')
    await fillLabel('Vence no dia', '31')
    await js(`document.activeElement?.blur()`)
    await scrollBody('middle')
    await shot(`c-10b-novo-${w}`, 700)
    await closeDrawer()

    await clickLabel('Editar Roxinho')
    await wait(700)
    await fillLabel('Fecha no dia', '20')
    await js(`document.activeElement?.blur()`)
    await scrollBody('middle')
    await shot(`c-10b-editar-${w}`, 700)
    await closeDrawer()

    await clickLabel('Arquivar Laranjinha')
    await shot(`c-10b-arquivar-${w}`, 700)
    await closeDrawer()

    await clickLabel('Contas')
    await wait(900)
    await clickText('main button', 'Nova conta')
    await wait(700)
    await fillLabel('Nome', 'Viagem')
    await scrollBody('middle')
    await shot(`c-10b-conta-${w}`, 700)
    await closeDrawer()

    await clickText('main button', 'Lançar')
    await wait(900)
    await fill('[role="dialog"] input[inputmode="decimal"]', '42,90')
    await js(`document.activeElement?.blur()`)
    await scrollBody('middle')
    await shot(`c-10b-lancar-${w}`, 700)
    key('Escape')
    await wait(400)
    await clickText('[role="dialog"] button', 'Descartar')
    await wait(700)
  })

  // Tudo arquivado: o "Novo cartão" fica no cabeçalho.
  log('arquivar:', JSON.stringify(await js(`(async () => {
    for (const c of await window.grao.cards.list()) await window.grao.cards.update(c.id, { archived: true })
    return (await window.grao.cards.list()).map((c) => [c.name, c.archived])
  })()`, 10000)))
  await sidebar('open')
  await each(async (w) => {
    await go()
    await shot(`c-10b-arquivados-${w}`, 1200)
  })
}

export async function runCartoesShots(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  try {
    mkdirSync(dir, { recursive: true })
    if (flow === 'cartoes-revisao') {
      await wait(1500)
      await revisaoScreen(win, dir)
      return
    }
    if (flow === 'cartoes-fatura') {
      await wait(1500)
      await faturaScreen(win, dir)
      return
    }
    if (flow === 'cartoes') {
      await wait(1500)
      await cartoesScreen(win, dir)
      return
    }
    if (flow !== 'cartoes-api') return
    await wait(1500)
    const result = await Promise.race([win.webContents.executeJavaScript(SCRIPT, true), wait(20_000).then(() => ({ error: 'tempo esgotado' }))])
    writeFileSync(join(dir, 'c-9-api.json'), JSON.stringify(result, null, 2), 'utf8')
  } catch (e) {
    console.error('capturas:', e)
  } finally {
    app.quit() // nunca deixar uma janela (escondida) viva
  }
}
