import type { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { todayLocal } from '../shared/dates'
import { tools } from './dev-shots-cartoes'

// Calendário (Tarefa 14), só em desenvolvimento e numa janela escondida:
// GRAO_SHOTS=<pasta> GRAO_SHOTS_FLOW=cartoes-calendario GRAO_SHOTS_HIDDEN=1 GRAO_USER_DATA=<pasta nova> npm run dev
// Semeia pela ponte duas contas, dois cartões (Roxinho com a fatura que fechou dia 3 e vence dia 15 deste mês,
// compras na aberta e uma compra em 6x; Laranjinha com a fatura que venceu dia 5, sem pagamento), contas fixas
// (internet na conta, que espera confirmação; academia automática; streaming no cartão; seguro automático;
// salário), pendentes e pagos. Captura nos dois tamanhos (`c-14-*.png`): o mês com um dia escolhido, um dia
// cheio, um dia que passou (o que aconteceu nele), o pagamento da fatura aberto pelo calendário, o mês seguinte (previstas, 6 semanas), um mês vazio e o
// menu fechado; grava o que a api leu (`c-14-verificacao.json`) para conferir à mão.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const SEED = `(async () => {
  const g = window.grao
  if ((await g.accounts.list()).length > 0) return 'já semeado'
  const must = (r, what) => { if (!r || !r.ok) throw new Error(what + ': ' + JSON.stringify(r)); return r.value }
  const pad = (n) => String(n).padStart(2, '0')
  const d = new Date()
  const on = (months, day) => { const x = new Date(d.getFullYear(), d.getMonth() + months, day); return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()) }
  const cats = await g.categories.list()
  const cat = (name, kind = 'despesa') => (cats.find((c) => c.name === name && c.kind === kind) || cats.find((c) => c.kind === kind)).id
  const nubank = must(await g.accounts.create({ name: 'Nubank', type: 'corrente', initialBalanceCents: 742000 }), 'nubank').id
  const reserva = must(await g.accounts.create({ name: 'Reserva', type: 'poupanca', initialBalanceCents: 1850000 }), 'reserva').id
  const roxinho = must(await g.cards.create({ name: 'Roxinho', limitCents: 800000, closingDay: 3, dueDay: 15, payAccountId: nubank, artKey: 'contas/carteira' }), 'roxinho').id
  const laranja = must(await g.cards.create({ name: 'Laranjinha', limitCents: 300000, closingDay: 1, dueDay: 5, payAccountId: reserva, artKey: null }), 'laranja').id
  const tx = async (over) => must(await g.transactions.create({
    kind: 'despesa', status: 'pago', amountCents: 0, accountId: null, cardId: null, destAccountId: null, categoryId: null,
    description: '', notes: '', tags: [], ...over
  }), over.description)
  // Roxinho: a fatura que fechou dia 3 (compras do mês passado) vence dia 15; compras e uma em 6x na aberta.
  await tx({ date: on(-1, 12), amountCents: 28790, cardId: roxinho, categoryId: cat('Mercado'), description: 'Mercado do mês' })
  await tx({ date: on(-1, 24), amountCents: 13440, cardId: roxinho, categoryId: cat('Restaurante'), description: 'Jantar' })
  await tx({ date: on(0, 4), amountCents: 8990, cardId: roxinho, categoryId: cat('Delivery'), description: 'Pizza' })
  await tx({ date: on(0, 6), amountCents: 120000, cardId: roxinho, categoryId: cat('Roupas'), description: 'Casaco', installments: 6 })
  // Laranjinha: fechou dia 1, venceu dia 5, sem pagamento.
  await tx({ date: on(-1, 9), amountCents: 21900, cardId: laranja, categoryId: cat('Combustível'), description: 'Posto' })
  // Pendentes e pagos na conta.
  await tx({ date: on(0, 2), amountCents: 35680, accountId: nubank, categoryId: cat('Mercado'), description: 'Feira e mercado' })
  await tx({ date: on(0, 10), status: 'pendente', amountCents: 180000, accountId: nubank, categoryId: cat('Moradia'), description: 'Aluguel' })
  await tx({ date: on(0, 18), status: 'pendente', amountCents: 21350, accountId: nubank, categoryId: cat('Contas de casa'), description: 'Luz' })
  await tx({ date: on(0, 20), status: 'pendente', amountCents: 15000, accountId: nubank, categoryId: cat('Presentes'), description: 'Presente da Ana' })
  await tx({ kind: 'receita', date: on(0, 22), status: 'pendente', amountCents: 150000, accountId: nubank, categoryId: cat('Outros', 'receita'), description: 'Freela do site' })
  // Contas fixas.
  const fixed = async (over) => must(await g.recurrences.create({
    kind: 'despesa', accountId: nubank, cardId: null, destAccountId: null, categoryId: null, notes: '', unit: 'mes', every: 1,
    endDate: null, auto: false, ...over
  }), over.description)
  await fixed({ description: 'Internet', amountCents: 9990, categoryId: cat('Internet e telefone'), startDate: on(-1, 6) })
  await fixed({ description: 'Academia', amountCents: 11900, categoryId: cat('Academia'), startDate: on(-1, 5), auto: true })
  await fixed({ description: 'Streaming', amountCents: 5590, accountId: null, cardId: roxinho, categoryId: cat('Assinaturas'), startDate: on(-1, 20), auto: true })
  await fixed({ description: 'Seguro do carro', amountCents: 18740, categoryId: cat('Transporte'), startDate: on(-1, 20), auto: true })
  await fixed({ kind: 'receita', description: 'Salário', amountCents: 620000, categoryId: cat('Salário', 'receita'), startDate: on(-1, 20), auto: true })
  return 'ok'
})().catch((e) => ({ error: String(e && e.message || e) }))`

/** O que conferir à mão: o calendário deste mês e do seguinte, os lançamentos e as faturas. */
const READ = (from: string, to: string, from2: string, to2: string) => `(async () => {
  const g = window.grao
  const cards = await g.cards.list()
  const invoices = {}
  for (const c of cards) { const r = await g.cards.invoices(c.id); invoices[c.name] = r.ok ? r.value.map((v) => [v.id, v.closeMonth, v.closingDate, v.dueDate, v.state, v.dueCents, v.totalCents]) : r }
  const cents = (i) => i.type === 'lancamento' ? i.tx.amountCents : i.type === 'previsto' ? i.amountCents : i.type === 'fatura' ? i.remainingCents : null
  const row = (i) => [i.date, i.type, i.type === 'lancamento' ? i.tx.description + ' (' + i.tx.status + ')' : i.description || i.cardName, cents(i)]
  const dash = await g.dashboard.get('mes', '${todayLocal()}')
  return {
    calendar: (await g.calendar.get('${from}', '${to}')).map(row),
    next: (await g.calendar.get('${from2}', '${to2}')).map(row),
    monthToPayCents: dash.monthToPayCents,
    agenda: dash.agenda.map(row),
    transactions: (await g.transactions.list({ limit: 500 })).rows.map((t) => [t.id, t.date, t.description, t.status, t.amountCents, t.cardId, t.invoiceId, t.recurrence]),
    invoices
  }
})().catch((e) => ({ error: String(e && e.message || e) }))`

export async function calendarioScreen(win: BrowserWindow, dir: string): Promise<void> {
  const { js, log, clickText, clickLabel, key, shot, sidebar, each } = tools(win, dir)
  const today = todayLocal()
  const at = (months: number, day: number) => {
    const d = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + months, day)
    return todayLocal(d)
  }
  const go = async () => {
    await clickLabel('Início')
    await wait(500)
    await clickLabel('Calendário')
    await wait(1200)
  }
  const cell = async (date: string) => {
    await js(`document.querySelector('[role="grid"] [data-date="${date}"]')?.click()`)
    await wait(900)
  }
  const month = async (label: 'Próximo mês' | 'Mês anterior', times = 1) => {
    for (let i = 0; i < times; i++) {
      await clickLabel(label)
      await wait(400)
    }
    await wait(700)
  }
  const closeAll = async () => {
    for (let i = 0; i < 3; i++) {
      key('Escape')
      await wait(450)
    }
  }

  await js(`window.grao.settings.set('reduzirMovimento', 'false')`)
  log('dados:', JSON.stringify(await js(SEED, 30000)))
  await sidebar('open')

  await each(async (w) => {
    await go()
    await clickText('main button', 'Hoje')
    await wait(600)
    await shot(`c-14-calendario-${w}`, 900)
    // Um dia escolhido: o vencimento do Roxinho (dia 15).
    await cell(at(0, 15))
    await shot(`c-14-dia-${w}`, 700)
    // O pagamento aberto pelo calendário.
    await js(`[...document.querySelectorAll('[role="dialog"] li')].find((li) => li.getAttribute('aria-label')?.startsWith('Fatura Roxinho'))?.querySelector('button')?.click()`)
    await wait(900)
    await shot(`c-14-pagar-${w}`, 600)
    await closeAll()
    // Um dia cheio (dia 20) e o dia com a fatura vencida e a pendente.
    await cell(at(0, 20))
    await shot(`c-14-dia-cheio-${w}`, 700)
    await closeAll()
    await cell(at(0, 5))
    await shot(`c-14-dia-vencida-${w}`, 700)
    await closeAll()
    // Um dia que passou: "O que aconteceu neste dia" (a feira paga no dia 2) com o total da API.
    await cell(at(0, 2))
    await shot(`c-14-dia-passado-${w}`, 900)
    await closeAll()
    // O mês seguinte (previstas; janeiro tem 6 semanas) e um mês sem nada.
    await month('Próximo mês')
    await shot(`c-14-proximo-${w}`, 900)
    await cell(at(1, 5))
    await shot(`c-14-proximo-dia-${w}`, 700)
    await closeAll()
    await month('Mês anterior', 4)
    await shot(`c-14-vazio-${w}`, 900)
    await clickText('main button', 'Hoje')
    await wait(600)
  })

  await sidebar('closed')
  await each(async (w) => {
    await go()
    await shot(`c-14-calendario-fechado-${w}`, 1000)
    await cell(at(0, 20))
    await shot(`c-14-dia-cheio-fechado-${w}`, 700)
    await closeAll()
  })
  await sidebar('open')

  const read = await js(READ(at(0, 1), at(1, 0), at(1, 1), at(2, 0)), 20000)
  writeFileSync(join(dir, 'c-14-verificacao.json'), JSON.stringify({ today, read }, null, 2), 'utf8')
  log('verificação gravada')

  // Para conferir à mão: Lançamentos e as faturas dos dois cartões.
  await each(async (w) => {
    await clickLabel('Lançamentos')
    await wait(1400)
    await shot(`c-14-lancamentos-${w}`, 800)
  })
}
