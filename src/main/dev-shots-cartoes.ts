import { app, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { calendarioScreen } from './dev-shots-calendario'
import { inicioCartoesScreen } from './dev-shots-inicio-cartoes'
import { recorrentesScreen } from './dev-shots-recorrentes'

// Roteiros escondidos desta entrega (cartões, recorrências, calendário), só em desenvolvimento:
// GRAO_SHOTS=<pasta> GRAO_SHOTS_FLOW=cartoes-api GRAO_SHOTS_HIDDEN=1 GRAO_USER_DATA=<pasta nova> npm run dev
// `cartoes-api`: do próprio renderizador, pela ponte `window.grao`, cria uma conta, um cartão, uma compra em
// 3x, paga parte da fatura, cria uma conta fixa no cartão e outra na conta e lê o painel e o calendário. Grava
// tudo em `<pasta>/c-9-api.json` e fecha o app. `cartoes` (Tarefa 10), `cartoes-fatura` (Tarefa 11) e
// `cartoes-lancar` (Tarefa 12): ver abaixo. `cartoes-recorrentes` (Tarefa 13): em `dev-shots-recorrentes.ts`;
// `cartoes-calendario` (Tarefa 14): em `dev-shots-calendario.ts`. `cartoes-inicio` e `cartoes-inicio-vazio`
// (Tarefa 15): em `dev-shots-inicio-cartoes.ts`.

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
      agenda: dashboard.agenda.map((i) => [i.type, i.date, i.amountCents])
    },
    calendar: calendar.map((i) => [i.type, i.date, i.amountCents ?? null]),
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
  // Laranjinha: a fatura de novembro paga em parte (o resto passou para a de dezembro); a que fechou
  // dia 1 e venceu dia 5, sem pagamento e vencida.
  const velha = await buy(laranja.id, on(2, 18), 15990, 'Farmácia', 'Farmácia')
  must(await g.cards.pay({ cardId: laranja.id, invoiceId: velha.invoiceId, accountId: reserva, amountCents: 10000, date: on(1, 4) }), 'pagamento parcial de novembro')
  await buy(laranja.id, on(1, 9), 21900, 'Combustível', 'Posto')
  await buy(laranja.id, on(1, 22), 6450, 'Transporte', 'Uber')
  // Azul (o exemplo do revisor): na aberta, 300,00 de compras, 100,00 delas com data depois de hoje; um
  // pagamento adiantado de 250,00 nela; na seguinte, 200,00 (a 2ª parcela). A sobra de 50,00 abate a seguinte.
  const azul = must(await g.cards.create({ name: 'Azul', limitCents: 400000, closingDay: 3, dueDay: 15, payAccountId: nubank, artKey: null }), 'azul')
  const geladeira = await buy(azul.id, on(0, Math.min(5, d.getDate())), 40000, 'Compras', 'Geladeira', 2)
  await buy(azul.id, on(0, d.getDate() + 10), 10000, 'Viagem', 'Passagem')
  must(await g.cards.pay({ cardId: azul.id, invoiceId: geladeira.invoiceId, accountId: nubank, amountCents: 25000, date: today }), 'pagamento adiantado')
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
export function tools(win: BrowserWindow, dir: string) {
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
    // Paga sem tocar na faixa: a tela tem de ficar na fatura paga (não pular para a aberta).
    await clickText('main section button', 'Pagar fatura')
    await shot(`c-11-pagar-${w}`, 900)
    await fill('[role="dialog"] input[inputmode="decimal"]', '500,00')
    await shot(`c-11-pagar-mais-${w}`, 500)
    await fill('[role="dialog"] input[inputmode="decimal"]', '343,40')
    await clickText('[role="dialog"] button[type="submit"]', 'Pagar')
    await wait(1200)
    log('laranjinha paga:', JSON.stringify(await text()))
    await shot(`c-11-pago-${w}`, 700)
    await clickText('button', 'Desfazer')
    await wait(1200)
    log('laranjinha desfeito:', JSON.stringify(await text()))
    await strip('Fatura anterior')
    await wait(800)
    await top()
    log('laranjinha anterior:', JSON.stringify(await text()))
    await shot(`c-11-levada-${w}`, 600)
    await back()

    await wait(6500) // o aviso de "Pagamento desfeito" some antes da captura
    await open('Azul')
    log('azul (abre em):', JSON.stringify(await text()))
    await shot(`c-11-adiantado-${w}`, 800)
    await strip('Próxima fatura')
    await wait(800)
    log('azul seguinte:', JSON.stringify(await text()))
    await shot(`c-11-adiantado-fev-${w}`, 600)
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

/** Lido pela ponte no fim do roteiro da Tarefa 12: onde cada compra caiu, para conferir à mão. */
const LANCAR_READ = `(async () => {
  const g = window.grao
  const cards = await g.cards.list()
  const out = {}
  for (const c of cards) {
    const inv = (await g.cards.invoices(c.id)).value
    const rows = (await g.transactions.list({ cardId: c.id, limit: 500 })).rows
    out[c.name] = inv.map((v) => ({
      fatura: v.closeMonth, vence: v.dueDate, compras: v.purchasesCents, creditos: v.creditsCents, pagos: v.paymentsCents, estado: v.state,
      linhas: rows.filter((r) => r.invoiceId === v.id).map((r) => [r.date, r.description, r.kind, r.amountCents, r.installment && (r.installment.number + '/' + r.installment.count), r.invoiceMoved ? 'movida' : ''])
    }))
  }
  out.recorrencias = (await g.recurrences.list()).map((r) => [r.description, r.accountId, r.cardId, r.auto, r.nextDate, r.currentAmountCents])
  out.ultimaConta = await g.settings.get('ultimaConta')
  return out
})().catch((e) => ({ error: String(e && e.message || e) }))`

/**
 * Lançar no cartão (Tarefa 12), tudo pela interface: compra à vista no Roxinho, compra em 3x, a parcela 2
 * editada em "esta e as próximas", exclusão de parcelas com "Desfazer" e uma despesa com "Repetir todo
 * mês". Grava só na primeira largura; na segunda, abre os mesmos formulários e diálogos só para capturar
 * (`c-12-*.png`). No fim, o log traz onde cada compra caiu (faturas e linhas) para conferir à mão.
 */
async function lancarScreen(win: BrowserWindow, dir: string): Promise<void> {
  const { js, log, clickText, clickLabel, fill, fillLabel, key, shot, sidebar, each } = tools(win, dir)
  const picker = async (index: number, option: string) => {
    await js(`document.querySelectorAll('[role="dialog"] button[aria-haspopup="listbox"]')[${index}]?.click()`)
    await wait(300)
    await clickText('[role="option"]', option)
    await wait(300)
  }
  const amount = (value: string) => fill('[role="dialog"] input[inputmode="decimal"]', value)
  const submit = async () => {
    await clickText('[role="dialog"] button[type="submit"]', '')
    await wait(1200)
  }
  const discard = async () => {
    key('Escape')
    await wait(500)
    await clickText('[role="dialog"] button', 'Descartar')
    await wait(700)
  }
  const newEntry = async () => {
    await clickText('main button', 'Lançar')
    await wait(900)
  }
  const blur = () => js(`document.activeElement?.blur()`)
  /** O corpo da gaveta no topo (escolher nos seletores rola a lista para baixo): a primeira vista de quem abre. */
  const top = () => js(`[...document.querySelectorAll('[data-dialog-body]')].forEach((b) => { b.scrollTop = 0 })`)
  const lancamentos = async (monthsAhead = 0) => {
    await clickLabel('Início')
    await wait(400)
    await clickLabel('Lançamentos')
    await wait(900)
    for (let i = 0; i < monthsAhead; i++) {
      await clickLabel('Próximo mês')
      await wait(700)
    }
  }

  await js(`window.grao.settings.set('reduzirMovimento', 'false')`)
  log('dados:', JSON.stringify(await js(SEED, 20000)))
  await sidebar('open')

  await each(async (w) => {
    const record = w === SIZES[0][0]
    await lancamentos()

    // 1. Compra à vista no cartão: a fatura aparece sob "Onde".
    await newEntry()
    await amount('89,90')
    await fillLabel('Descrição', 'Pizza de sexta')
    await picker(0, 'Roxinho')
    await picker(1, 'Delivery')
    await blur()
    await top()
    await shot(`c-12-form-cartao-${w}`, 900)
    if (record) await submit()
    else await discard()

    // 2. Compra em 3x: a divisão à vista, com os centavos na primeira.
    await newEntry()
    await amount('450,01')
    await fillLabel('Descrição', 'Fone de ouvido')
    await picker(0, 'Roxinho')
    await picker(1, 'Compras')
    await fillLabel('Parcelas', '3')
    await blur()
    await top()
    await shot(`c-12-parcelas-${w}`, 900)
    if (record) await submit()
    else await discard()

    // 3. A parcela 2 (em janeiro), editada em "esta e as próximas".
    await lancamentos(1)
    await clickLabel('Editar Fone de ouvido')
    await wait(900)
    await amount(record ? '160,00' : '170,00')
    if (record) await shot(`c-12-parcela-form-${w}`, 700)
    await submit()
    await shot(`c-12-escopo-${w}`, 800)
    if (record) {
      // "Esta e a próxima" (uma só seguinte) ou "Esta e as próximas".
      await clickText('[role="dialog"] button:not([disabled])', 'Esta e a')
      await wait(1200)
    } else {
      key('Escape')
      await wait(500)
      await discard()
    }

    // 4. Excluir as parcelas de janeiro em diante e desfazer.
    await clickLabel('Excluir Fone de ouvido')
    await shot(`c-12-excluir-${w}`, 900)
    if (record) {
      await clickText('[role="dialog"] button', 'Esta e as próximas')
      await wait(1200)
      log('depois de excluir:', JSON.stringify(await js(LANCAR_READ, 10000)))
      await clickText('button', 'Desfazer')
      await wait(1500)
    } else {
      key('Escape')
      await wait(600)
    }

    // 5. Despesa na conta com "Repetir todo mês".
    await lancamentos()
    await newEntry()
    await amount('99,90')
    await fillLabel('Descrição', 'Internet')
    await picker(0, 'Nubank')
    await picker(1, 'Internet')
    await clickText('[role="dialog"] button[role="switch"]', 'Repetir todo mês')
    await wait(300)
    await blur()
    await js(`[...document.querySelectorAll('[role="dialog"] [role="switch"]')][0]?.scrollIntoView({ block: 'center' })`)
    await shot(`c-12-repetir-${w}`, 900)
    if (record) await submit()
    else await discard()

    // 6. A lista do mês: contas, cartão, parcelas, pagamento; e o filtro "Onde" aberto.
    await lancamentos()
    await shot(`c-12-lista-${w}`, 1200)
    await clickLabel('Filtrar por conta ou cartão')
    await shot(`c-12-filtro-${w}`, 600)
    key('Escape')
    await wait(400)
  })

  log('faturas:', JSON.stringify(await js(LANCAR_READ, 10000), null, 1))
}

export async function runCartoesShots(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  try {
    mkdirSync(dir, { recursive: true })
    if (flow === 'cartoes-inicio' || flow === 'cartoes-inicio-vazio' || flow === 'cartoes-inicio-sem-cartoes') {
      await wait(1500)
      await inicioCartoesScreen(win, dir, flow)
      return
    }
    if (flow === 'cartoes-calendario') {
      await wait(1500)
      await calendarioScreen(win, dir)
      return
    }
    if (flow === 'cartoes-recorrentes') {
      await wait(1500)
      await recorrentesScreen(win, dir)
      return
    }
    if (flow === 'cartoes-lancar') {
      await wait(1500)
      await lancarScreen(win, dir)
      return
    }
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
