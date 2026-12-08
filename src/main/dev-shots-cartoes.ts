import { app, type BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Roteiros escondidos desta entrega (cartões, recorrências, calendário), só em desenvolvimento:
// GRAO_SHOTS=<pasta> GRAO_SHOTS_FLOW=cartoes-api GRAO_SHOTS_HIDDEN=1 GRAO_USER_DATA=<pasta nova> npm run dev
// `cartoes-api`: do próprio renderizador, pela ponte `window.grao`, cria uma conta, um cartão, uma compra em
// 3x, paga parte da fatura, cria uma conta fixa no cartão e outra na conta e lê o painel e o calendário. Grava
// tudo em `<pasta>/c-9-api.json` e fecha o app.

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

export async function runCartoesShots(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  try {
    mkdirSync(dir, { recursive: true })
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
