import type { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { todayLocal } from '../shared/dates'
import { tools } from './dev-shots-cartoes'

// Início e menu lateral com cartões e contas fixas (Tarefa 15), só em desenvolvimento e numa janela escondida:
// GRAO_SHOTS=<pasta> GRAO_SHOTS_FLOW=cartoes-inicio GRAO_SHOTS_HIDDEN=1 GRAO_USER_DATA=<pasta nova> npm run dev
// Semeia pela ponte cinco contas (uma arquivada), três cartões (Roxinho com a fatura que vence dia 15,
// Laranjinha com a que venceu dia 5, Azul com um pagamento adiantado), três contas fixas (internet que espera
// confirmação, com a de novembro vencida; academia automática; streaming no cartão), pendentes e pagos.
// Captura (`c-15-*.png`): o Início a 1280×820, 1040×680 (menu aberto e fechado) e 1440×1000, a parte de baixo
// dele, o menu sozinho nas três alturas com 2, 5 e 9 contas (e fechado), os cartões com "Adiantado" e com
// "Crédito", o Início depois de pagar pela própria tela a fatura que vence, e as telas para conferir os números
// (Contas, Cartões, Contas fixas, Calendário). Grava as medidas do menu (`c-15-medidas.json`) e o que a api
// leu (`c-15-verificacao.json`).
// `cartoes-inicio-vazio`, numa pasta nova: o Início de um banco vazio (a primeira abertura).
// `cartoes-inicio-sem-cartoes`, numa pasta nova: o Início de quem não tem cartão.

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
  await acc('Carteira', 'dinheiro', 25000)
  await acc('Inter', 'corrente', 120000)
  const antiga = await acc('Conta antiga', 'corrente', 5000)
  must(await g.accounts.update(antiga, { archived: true }), 'arquivar')
  const card = async (name, limit, closingDay, dueDay, pay, art) => must(await g.cards.create({ name, limitCents: limit, closingDay, dueDay, payAccountId: pay, artKey: art }), name).id
  const roxinho = await card('Roxinho', 800000, 3, 15, nubank, 'contas/carteira')
  const laranja = await card('Laranjinha', 300000, 1, 5, reserva, null)
  const azul = await card('Azul', 400000, 3, 15, nubank, 'contas/investimento')
  const tx = async (over) => must(await g.transactions.create({
    kind: 'despesa', status: 'pago', amountCents: 0, accountId: null, cardId: null, destAccountId: null, categoryId: null,
    description: '', notes: '', tags: [], ...over
  }), over.description)
  // Roxinho: a fatura que fechou dia 3 (compras do mês passado) vence dia 15; compras na aberta.
  await tx({ date: on(-1, 12), amountCents: 28790, cardId: roxinho, categoryId: cat('Mercado'), description: 'Mercado do mês' })
  await tx({ date: on(-1, 24), amountCents: 13440, cardId: roxinho, categoryId: cat('Restaurante'), description: 'Jantar' })
  await tx({ date: on(0, 4), amountCents: 8990, cardId: roxinho, categoryId: cat('Delivery'), description: 'Pizza' })
  // Laranjinha: fechou dia 1, venceu dia 5, sem pagamento.
  await tx({ date: on(-1, 9), amountCents: 21900, cardId: laranja, categoryId: cat('Combustível'), description: 'Posto' })
  // Azul: uma compra em 2x na aberta e um pagamento maior que a parte dela: a sobra abate a 2ª parcela (adiantado).
  const geladeira = await tx({ date: on(0, Math.min(4, d.getDate())), amountCents: 40000, cardId: azul, categoryId: cat('Casa'), description: 'Geladeira', installments: 2 })
  must(await g.cards.pay({ cardId: azul, invoiceId: geladeira.invoiceId, accountId: nubank, amountCents: 30000, date: today }), 'pagamento adiantado')
  // Conta: pagos, pendentes (a de hoje em diante e a receita) e a entrada do mês.
  await tx({ kind: 'receita', date: on(0, Math.min(5, d.getDate())), amountCents: 620000, accountId: nubank, categoryId: cat('Salário', 'receita'), description: 'Salário' })
  await tx({ date: on(0, Math.min(2, d.getDate())), amountCents: 35680, accountId: nubank, categoryId: cat('Mercado'), description: 'Feira e mercado' })
  await tx({ date: on(0, 10), status: 'pendente', amountCents: 180000, accountId: nubank, categoryId: cat('Moradia'), description: 'Aluguel' })
  await tx({ date: on(0, 18), status: 'pendente', amountCents: 21350, accountId: nubank, categoryId: cat('Contas de casa'), description: 'Luz' })
  await tx({ kind: 'receita', date: on(0, 22), status: 'pendente', amountCents: 150000, accountId: reserva, categoryId: cat('Outros', 'receita'), description: 'Freela do site' })
  // Três contas fixas: internet que espera confirmação (a de novembro ficou pendente e vencida), academia
  // automática e streaming no cartão.
  const fixed = async (over) => must(await g.recurrences.create({
    kind: 'despesa', accountId: nubank, cardId: null, destAccountId: null, categoryId: null, notes: '', unit: 'mes', every: 1,
    endDate: null, auto: false, ...over
  }), over.description)
  await fixed({ description: 'Internet', amountCents: 9990, categoryId: cat('Internet e telefone'), startDate: on(-1, 20) })
  await fixed({ description: 'Academia', amountCents: 11900, categoryId: cat('Academia'), startDate: on(-1, 5), auto: true })
  await fixed({ description: 'Streaming', amountCents: 5590, accountId: null, cardId: roxinho, categoryId: cat('Assinaturas'), startDate: on(0, 18), auto: true })
  return 'ok'
})().catch((e) => ({ error: String(e && e.message || e) }))`

/** Sem cartão nenhum: duas contas, pendentes (um vencido), uma receita a receber e duas contas fixas. */
const SEED_NO_CARDS = `(async () => {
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
  const tx = async (over) => must(await g.transactions.create({
    kind: 'despesa', status: 'pago', amountCents: 0, accountId: nubank, cardId: null, destAccountId: null, categoryId: null,
    description: '', notes: '', tags: [], ...over
  }), over.description)
  await tx({ kind: 'receita', date: on(0, Math.min(5, d.getDate())), amountCents: 620000, categoryId: cat('Salário', 'receita'), description: 'Salário' })
  await tx({ date: on(0, Math.min(2, d.getDate())), amountCents: 35680, categoryId: cat('Mercado'), description: 'Feira e mercado' })
  await tx({ date: on(-1, 28), status: 'pendente', amountCents: 8900, categoryId: cat('Contas de casa'), description: 'Água' })
  await tx({ date: on(0, 10), status: 'pendente', amountCents: 180000, categoryId: cat('Moradia'), description: 'Aluguel' })
  await tx({ kind: 'receita', date: on(0, 22), status: 'pendente', amountCents: 150000, accountId: reserva, categoryId: cat('Outros', 'receita'), description: 'Freela do site' })
  const fixed = async (over) => must(await g.recurrences.create({
    kind: 'despesa', accountId: nubank, cardId: null, destAccountId: null, categoryId: null, notes: '', unit: 'mes', every: 1,
    endDate: null, auto: false, ...over
  }), over.description)
  await fixed({ description: 'Internet', amountCents: 9990, categoryId: cat('Internet e telefone'), startDate: on(0, 20) })
  await fixed({ description: 'Academia', amountCents: 11900, categoryId: cat('Academia'), startDate: on(-1, 5), auto: true })
  return 'ok'
})().catch((e) => ({ error: String(e && e.message || e) }))`

/** Contas ativas: arquiva ou cria até ficarem `n` (as do começo da lista ficam). */
const ACCOUNTS_TO = (n: number) => `(async () => {
  const g = window.grao
  const must = (r, what) => { if (!r || !r.ok) throw new Error(what + ': ' + JSON.stringify(r)); return r.value }
  const names = ['Nubank', 'Reserva', 'Carteira', 'Inter', 'Caixinha', 'Itaú', 'Poupança da casa', 'Bradesco', 'Investimentos', 'Viagem']
  const all = await g.accounts.list()
  for (let i = 0; i < names.length; i++) {
    const found = all.find((a) => a.name === names[i])
    const want = i < ${n}
    if (found && found.archived === want) must(await g.accounts.update(found.id, { archived: !want }), names[i])
    if (!found && want) must(await g.accounts.create({ name: names[i], type: i % 3 === 0 ? 'corrente' : i % 3 === 1 ? 'poupanca' : 'investimento', initialBalanceCents: 10000 * (i + 3) }), names[i])
  }
  return (await g.accounts.list()).filter((a) => !a.archived).length
})().catch((e) => ({ error: String(e && e.message || e) }))`

/**
 * Medidas do menu: margens internas (da borda do menu até os ícones, rótulos, artes e valores, dos dois
 * lados), se alguma linha passou da área ou ficou pela metade, e se o menu ou a lista rolam.
 */
const MEASURE = `(() => {
  const nav = document.querySelector('nav[aria-label="Menu"]')
  if (!nav) return null
  const box = nav.getBoundingClientRect()
  const left = (el) => el ? Math.round(el.getBoundingClientRect().left - box.left) : null
  const right = (el) => el ? Math.round(box.right - el.getBoundingClientRect().right) : null
  const q = (s) => nav.querySelector(s)
  const block = q('section[aria-label="Suas contas"]')
  const area = block ? block.parentElement.parentElement : null
  const areaBox = area ? area.getBoundingClientRect() : null
  const rows = block ? [...block.querySelectorAll('li')] : []
  const cut = rows.filter((li) => areaBox && li.getBoundingClientRect().bottom > areaBox.bottom + 0.5).map((li) => li.textContent.trim().slice(0, 30))
  const month = q('section[aria-label="Este mês"]')
  const list = block ? block.querySelector('ul') : null
  return {
    width: Math.round(box.width), height: Math.round(box.height),
    navIcon: { left: left(q('nav section button svg')) },
    sectionLabel: { left: left(q('nav section > div span')) },
    count: { right: right(q('button[aria-label="Lançamentos"] span[class*="count"]')) },
    accountsLabel: { left: left(block && block.querySelector('span[class*="headLabel"]')) },
    addButton: { right: right(block && block.querySelector('button[aria-label="Nova conta"]')) },
    accountArt: { left: left(block && block.querySelector('li button > *:first-child')) },
    accountValue: { right: right(block && block.querySelector('li button span[class*="balance"]')) },
    monthCard: { left: left(month), right: right(month), compact: !!(month && month.hasAttribute('data-compact')) },
    rows: rows.map((li) => li.textContent.trim().slice(0, 24)),
    cut,
    menuScrolls: nav.scrollHeight > nav.clientHeight + 1,
    listScrolls: list ? list.scrollHeight > list.clientHeight + 1 : false,
    monthBottom: month && areaBox ? Math.round(areaBox.bottom - month.getBoundingClientRect().bottom) : null
  }
})()`

/** O que conferir à mão: painel, cartões, contas, contas fixas e o calendário do mês. */
const READ = (from: string, to: string) => `(async () => {
  const g = window.grao
  const d = await g.dashboard.get('mes', '${todayLocal()}')
  const cards = await g.cards.list()
  return {
    dashboard: {
      totalCents: d.totalCents, accountsCents: d.accountsCents, cardsOwedCents: d.cardsOwedCents, cardsCommittedCents: d.cardsCommittedCents,
      incomeCents: d.incomeCents, expenseCents: d.expenseCents, monthToPayCents: d.monthToPayCents, overdueBeforeMonthCents: d.overdueBeforeMonthCents,
      monthToReceiveCents: d.monthToReceiveCents, receiveOverdueBeforeMonthCents: d.receiveOverdueBeforeMonthCents, pendingCount: d.pendingCount,
      agenda: d.agenda.map((i) => [i.type, i.date, i.type === 'lancamento' ? i.tx.description : i.type === 'previsto' ? i.description : i.cardName, i.amountCents, i.state || null])
    },
    accounts: (await g.accounts.list()).map((a) => [a.name, a.archived, a.balanceCents]),
    cards: cards.map((c) => ({ name: c.name, archived: c.archived, position: c.position, advanceCents: c.advanceCents, unallocatedCents: c.unallocatedCents,
      due: c.due && [c.due.dueDate, c.due.state, c.due.dueCents, c.due.rolledOver], current: c.current && [c.current.dueDate, c.current.dueCents] })),
    recurrences: (await g.recurrences.list()).map((r) => [r.description, r.kind, r.state, r.monthCents, r.nextDate]),
    calendar: (await g.calendar.get('${from}', '${to}')).map((i) => [i.date, i.type, i.type === 'lancamento' ? i.tx.description + ' (' + i.tx.status + ')' : i.description || i.cardName, i.amountCents])
  }
})().catch((e) => ({ error: String(e && e.message || e) }))`

export async function inicioCartoesScreen(win: BrowserWindow, dir: string, flow: string): Promise<void> {
  const { js, log, clickText, clickLabel, shot, size, sidebar } = tools(win, dir)
  const today = todayLocal()
  const at = (months: number, day: number) => todayLocal(new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + months, day))
  const home = async () => {
    await clickLabel('Lançamentos')
    await wait(400)
    await clickLabel('Início')
    await wait(1400)
  }
  const to = async (label: string) => {
    await clickLabel(label)
    await wait(1400)
  }
  /** Só o menu (com a margem da janela em volta). */
  const shotMenu = async (name: string) => {
    await wait(900)
    const rect = await js<{ x: number; y: number; width: number; height: number }>(
      `(() => { const r = document.querySelector('nav[aria-label="Menu"]').getBoundingClientRect(); return { x: Math.max(0, Math.floor(r.left) - 8), y: Math.max(0, Math.floor(r.top) - 8), width: Math.ceil(r.width) + 16, height: Math.ceil(r.height) + 16 } })()`
    )
    if (!rect) return log(name, 'sem menu')
    win.webContents.invalidate()
    const image = await win.webContents.capturePage(rect)
    writeFileSync(join(dir, `${name}.png`), image.toPNG())
    log(name, 'ok')
  }
  const reduced = () => js(`window.grao.settings.set('reduzirMovimento', 'false')`)

  if (flow === 'cartoes-inicio-sem-cartoes') {
    await reduced()
    log('dados:', JSON.stringify(await js(SEED_NO_CARDS, 30000)))
    await sidebar('open')
    for (const [w, h] of [[1280, 820], [1040, 680]] as const) {
      size(w, h)
      await wait(500)
      await home()
      await shot(`c-15-inicio-sem-cartoes-${w}`, 900)
    }
    return
  }

  if (flow === 'cartoes-inicio-vazio') {
    await reduced()
    await sidebar('open')
    for (const [w, h] of [[1280, 820], [1040, 680]] as const) {
      size(w, h)
      await wait(500)
      await home()
      await shot(`c-15-inicio-vazio-${w}`, 900)
    }
    return
  }

  await reduced()
  log('dados:', JSON.stringify(await js(SEED, 30000)))
  await sidebar('open')

  // O Início nos três tamanhos, com o menu aberto; e fechado nos dois menores.
  const measures: Record<string, unknown> = {}
  for (const [w, h] of [[1280, 820], [1040, 680], [1440, 1000]] as const) {
    size(w, h)
    await wait(500)
    await home()
    await shot(`c-15-inicio-${w}`, 900)
    measures[`inicio-${w}x${h}`] = await js(MEASURE)
  }
  size(1280, 820)
  await wait(400)
  await home()
  await js(`document.querySelector('main > [class*="scroll"]')?.scrollTo(0, 99999)`)
  await shot('c-15-inicio-baixo-1280', 900)

  await sidebar('closed')
  for (const [w, h] of [[1280, 820], [1040, 680]] as const) {
    size(w, h)
    await wait(500)
    await home()
    await shot(`c-15-inicio-fechado-${w}`, 900)
  }
  // Menu fechado nas três alturas (faixa clara estreita).
  for (const [w, h] of [[1040, 680], [1280, 820], [1440, 1000]] as const) {
    size(w, h)
    await wait(500)
    await shotMenu(`c-15-menu-fechado-${h}`)
  }
  await sidebar('open')

  // O menu sozinho: 2, 5 e 9 contas ativas, em cada altura.
  for (const n of [2, 5, 9]) {
    log('contas ativas:', JSON.stringify(await js(ACCOUNTS_TO(n), 15000)))
    await sidebar('open')
    for (const [w, h] of [[1040, 680], [1280, 820], [1440, 1000]] as const) {
      size(w, h)
      await wait(600)
      await home()
      await shotMenu(`c-15-menu-${n}-${h}`)
      measures[`menu-${n}-${w}x${h}`] = await js(MEASURE)
    }
  }
  // De volta às quatro contas ativas do começo.
  log('contas ativas:', JSON.stringify(await js(ACCOUNTS_TO(4), 15000)))
  await sidebar('open')
  writeFileSync(join(dir, 'c-15-medidas.json'), JSON.stringify(measures, null, 2), 'utf8')

  // Telas para conferir os números do Início.
  size(1280, 820)
  await wait(500)
  const read = await js(READ(at(0, 1), at(1, 0)), 20000)
  writeFileSync(join(dir, 'c-15-verificacao.json'), JSON.stringify({ today, read }, null, 2), 'utf8')
  await to('Contas')
  await shot('c-15-contas-1280', 800)
  await clickLabel('Início')
  await wait(400)
  await to('Cartões')
  await js(`document.querySelector('main > [class*="scroll"]')?.scrollTo(0, 400)`)
  await shot('c-15-cartoes-adiantado-1280', 900)
  await to('Contas fixas')
  await shot('c-15-recorrentes-1280', 900)
  await to('Calendário')
  await clickText('main button', 'Hoje')
  await shot('c-15-calendario-1280', 900)

  // Pagar pela própria Início a fatura que vence (Roxinho): o pagamento, o "Desfazer" e o Início relido.
  await home()
  await js(`[...document.querySelectorAll('li[aria-label^="Fatura Roxinho"]')][0]?.querySelector('button')?.click()`)
  await wait(1000)
  await shot('c-15-inicio-pagar-1280', 700)
  await js(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === 'Pagar')?.click()`)
  await wait(1600)
  await shot('c-15-inicio-pago-1280', 400)
  log('depois de pagar:', JSON.stringify(await js(READ(at(0, 1), at(1, 0)), 20000)))

  // Crédito no cartão: um estorno no Azul maior que tudo o que ele ainda tem para abater.
  log('estorno:', JSON.stringify(await js(`(async () => {
    const g = window.grao
    const azul = (await g.cards.list()).find((c) => c.name === 'Azul')
    const cats = await g.categories.list()
    const r = await g.transactions.create({ kind: 'receita', status: 'pago', date: '${today}', amountCents: 35000, accountId: null, cardId: azul.id,
      destAccountId: null, categoryId: (cats.find((c) => c.kind === 'receita') || {}).id ?? null, description: 'Estorno da loja', notes: '', tags: [] })
    const after = (await g.cards.list()).find((c) => c.name === 'Azul')
    return [r.ok, after.position.owedCents, after.advanceCents, after.unallocatedCents]
  })()`, 15000)))
  // Gravado direto pela ponte (sem a releitura do app): recarrega para as telas lerem de novo.
  await sidebar('open')
  await to('Cartões')
  await js(`document.querySelector('main > [class*="scroll"]')?.scrollTo(0, 400)`)
  await shot('c-15-cartoes-credito-1280', 900)
  await home()
  await shot('c-15-inicio-credito-1280', 900)
}
