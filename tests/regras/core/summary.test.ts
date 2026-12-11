import { describe, expect, test } from 'vitest'
import { agenda, calendarMonthTotals, monthFigures, monthToPay, netWorthSeries, periodSummary, spendingByCategory } from '@core/summary'
import type { AgendaItem, CalendarEntry } from '@shared/api'
import type { CardFlow, InvoiceView } from '@shared/types'
import { invoiceViews, isDue } from '@core/cards'
import { A, B, C, cats, dez, tx, txs, txs2 } from './fixtures'

test('transferência não é receita nem despesa', () => expect(periodSummary(txs, dez)).toEqual({ incomeCents: 620_000, expenseCents: 8_640 }))
test('resumo ignora pendente e conta as bordas do intervalo', () => {
  const lista = [
    tx({ kind: 'receita', date: '2026-12-01', amountCents: 100, accountId: A.id }),
    tx({ kind: 'despesa', date: '2026-12-31', amountCents: 40, accountId: A.id }),
    tx({ kind: 'despesa', date: '2026-11-30', amountCents: 7, accountId: A.id }),
    tx({ kind: 'receita', date: '2027-01-01', amountCents: 9, accountId: A.id }),
    tx({ kind: 'despesa', date: '2026-12-15', amountCents: 500, accountId: A.id, status: 'pendente' })
  ]
  expect(periodSummary(lista, dez)).toEqual({ incomeCents: 100, expenseCents: 40 })
})
test('resumo vazio', () => expect(periodSummary([], dez)).toEqual({ incomeCents: 0, expenseCents: 0 }))

test('subcategoria soma na mãe, ordenado, sem zeros', () =>
  expect(spendingByCategory(txs2, cats, dez).map(x => [x.name, x.cents])).toEqual([['Moradia', 180_000], ['Mercado', 8_640]]))
test('gasto por categoria traz id e artKey da mãe', () => {
  expect(spendingByCategory(txs2, cats, dez)[0]).toEqual({ categoryId: 1, name: 'Moradia', artKey: 'moradia', cents: 180_000 })
})
test('gasto por categoria respeita o intervalo, pendente e receita', () => {
  const lista = [
    tx({ kind: 'despesa', date: '2026-12-01', amountCents: 10, accountId: A.id, categoryId: 3 }),
    tx({ kind: 'despesa', date: '2026-12-31', amountCents: 20, accountId: A.id, categoryId: 3 }),
    tx({ kind: 'despesa', date: '2026-11-30', amountCents: 400, accountId: A.id, categoryId: 3 }),
    tx({ kind: 'despesa', date: '2026-12-10', amountCents: 800, accountId: A.id, categoryId: 3, status: 'pendente' }),
    tx({ kind: 'receita', date: '2026-12-10', amountCents: 900, accountId: A.id, categoryId: 4 })
  ]
  expect(spendingByCategory(lista, cats, dez).map(x => [x.name, x.cents])).toEqual([['Mercado', 30]])
})
test('despesa sem categoria ou com categoria desconhecida vira "Sem categoria"', () => {
  const lista = [
    tx({ kind: 'despesa', date: '2026-12-02', amountCents: 300, accountId: A.id, categoryId: null }),
    tx({ kind: 'despesa', date: '2026-12-03', amountCents: 200, accountId: A.id, categoryId: 999 }),
    tx({ kind: 'despesa', date: '2026-12-04', amountCents: 100, accountId: A.id, categoryId: 3 })
  ]
  expect(spendingByCategory(lista, cats, dez)).toEqual([
    { categoryId: 0, name: 'Sem categoria', artKey: null, cents: 500 },
    { categoryId: 3, name: 'Mercado', artKey: 'mercado', cents: 100 }
  ])
})
test('gasto por categoria vazio', () => expect(spendingByCategory([], cats, dez)).toEqual([]))

// Estorno no cartão (receita no cartão) não é entrada: abate as Saídas e o gasto da categoria, no mês e no dia
// da data dele. Saldo, devido e faturas não mudam (o estorno continua abatendo a fatura).
describe('estorno no cartão abate as saídas, nunca é entrada', () => {
  const compra = (over: object = {}) => tx({ kind: 'despesa', date: '2026-12-04', amountCents: 10_000, accountId: null, cardId: 1, categoryId: 3, ...over })
  const estorno = (over: object = {}) => tx({ kind: 'receita', date: '2026-12-09', amountCents: 10_000, accountId: null, cardId: 1, categoryId: 3, ...over })
  const salario = tx({ kind: 'receita', date: '2026-12-05', amountCents: 500_000, accountId: A.id, categoryId: 4 })
  const mercado = tx({ kind: 'despesa', date: '2026-12-02', amountCents: 2_000, accountId: A.id, categoryId: 3 })

  test('compra de 100 e o estorno de 100 no mesmo mês deixam Entradas, Saídas e a categoria como antes', () => {
    const before = [salario, mercado]
    const after = [...before, compra(), estorno()]
    expect(periodSummary(after, dez)).toEqual(periodSummary(before, dez))
    expect(spendingByCategory(after, cats, dez)).toEqual(spendingByCategory(before, cats, dez))
  })
  test('o estorno conta no mês dele (o da compra fica como estava), e pode deixar as saídas abaixo de zero', () => {
    const lista = [compra({ date: '2026-11-20' }), estorno({ date: '2026-12-09', amountCents: 4_000 })]
    expect(periodSummary(lista, dez)).toEqual({ incomeCents: 0, expenseCents: -4_000 })
    expect(periodSummary(lista, { from: '2026-11-01', to: '2026-11-30' })).toEqual({ incomeCents: 0, expenseCents: 10_000 })
    expect(spendingByCategory(lista, cats, dez)).toEqual([{ categoryId: 3, name: 'Mercado', artKey: 'mercado', cents: -4_000 }])
  })
  test('estorno antigo com categoria de receita (ou desconhecida) abate "Sem categoria"; receita em conta continua entrada', () => {
    const lista = [mercado, salario, estorno({ categoryId: 4, amountCents: 500 }), estorno({ categoryId: 999, amountCents: 300 })]
    expect(periodSummary(lista, dez)).toEqual({ incomeCents: 500_000, expenseCents: 2_000 - 800 })
    expect(spendingByCategory(lista, cats, dez)).toEqual([
      { categoryId: 3, name: 'Mercado', artKey: 'mercado', cents: 2_000 },
      { categoryId: 0, name: 'Sem categoria', artKey: null, cents: -800 }
    ])
  })
  test('Sobrou (Entradas − Saídas) não muda com o estorno virando abatimento', () => {
    const lista = [salario, mercado, compra(), estorno({ amountCents: 3_000 })]
    const { incomeCents, expenseCents } = periodSummary(lista, dez)
    // Antes: entradas 500.000 + 3.000 e saídas 2.000 + 10.000; agora 500.000 e 2.000 + 10.000 − 3.000.
    expect(incomeCents - expenseCents).toBe(503_000 - 12_000)
  })
})

test('patrimônio mês a mês', () => expect(netWorthSeries([A, B], txs, 3, '2026-12-07').map(p => p.month)).toEqual(['2026-10', '2026-11', '2026-12']))
test('patrimônio: cada mês no último dia, o último ponto em asOf', () => {
  // Em 07/12 já entraram o salário (05), o mercado (03); a transferência (06) é neutra no total.
  expect(netWorthSeries([A, B], txs, 3, '2026-12-07').map(p => p.cents)).toEqual([100_000, 100_000, 711_360])
  // Só o mercado (03) entrou até 04/12; o salário (05) fica de fora do último ponto.
  expect(netWorthSeries([A, B], txs, 1, '2026-12-04')).toEqual([{ month: '2026-12', cents: 91_360 }])
})
test('patrimônio atravessa a virada do ano', () => {
  const lista = [
    tx({ kind: 'receita', date: '2026-12-31', amountCents: 1_000, accountId: A.id }),
    tx({ kind: 'despesa', date: '2027-01-10', amountCents: 300, accountId: A.id }),
    tx({ kind: 'despesa', date: '2027-01-20', amountCents: 50, accountId: A.id })
  ]
  expect(netWorthSeries([A], lista, 3, '2027-01-15')).toEqual([
    { month: '2026-11', cents: 100_000 },
    { month: '2026-12', cents: 101_000 },
    { month: '2027-01', cents: 100_700 }
  ])
})
test('patrimônio sem contas ou sem lançamentos', () => {
  expect(netWorthSeries([], [], 2, '2026-12-07')).toEqual([{ month: '2026-11', cents: 0 }, { month: '2026-12', cents: 0 }])
  expect(netWorthSeries([A], [], 1, '2026-12-07')).toEqual([{ month: '2026-12', cents: 100_000 }])
})


// --- cartões ---
import { cardPosition } from '@core/cards'
import { accountBalance, totalBalance } from '@core/balances'
import type { Card, Invoice, Transaction } from '@shared/types'

const cartao: Card = { id: 1, name: 'Cartão', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: 1, artKey: null, archived: false }
const faturas: Invoice[] = [
  { id: 1, cardId: 1, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20' },
  { id: 2, cardId: 1, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20' }
]
const compra: Transaction = tx({ kind: 'despesa', date: '2026-12-01', amountCents: 30_000, accountId: null, cardId: 1, invoiceId: 1 })

test('pagar a fatura não muda o saldo total', () => {
  const owedWith = (cents: number) => cardPosition(cartao, faturas, [{ cardId: 1, closeMonth: '2026-12', upToAsOf: true, cents }], '2026-12-15').owedCents
  const pagamento = tx({ kind: 'transferencia', accountId: A.id, destCardId: cartao.id, invoiceId: 1, amountCents: 30_000, date: '2026-12-15' })
  expect(totalBalance([A], [compra], '2026-12-15') - owedWith(30_000)).toBe(70_000)
  expect(totalBalance([A], [compra, pagamento], '2026-12-15') - owedWith(0)).toBe(70_000)
})
test('compra no cartão não mexe no saldo de nenhuma conta', () => {
  expect(accountBalance(A, [compra], '2026-12-15')).toBe(A.initialBalanceCents)
  expect(totalBalance([A, B], [...txs, compra], '2026-12-31')).toBe(totalBalance([A, B], txs, '2026-12-31'))
})
test('compra de 28/12 na fatura de janeiro conta em dezembro', () =>
  expect(periodSummary([{ ...compra, date: '2026-12-28', invoiceId: 2 }], { from: '2026-12-01', to: '2026-12-31' }).expenseCents).toBe(30_000))
test('patrimônio desconta o devido de cada mês', () =>
  expect(netWorthSeries([A], [], 2, '2026-12-15', (d) => (d >= '2026-12-01' ? 30_000 : 0)).map(p => p.cents)).toEqual([100_000, 70_000]))
test('sem cartões, patrimônio e saldo total são os de antes', () => {
  const sem = netWorthSeries([A, B, C], txs2, 4, '2026-12-15')
  expect(netWorthSeries([A, B, C], txs2, 4, '2026-12-15', () => 0)).toEqual(sem)
  expect(sem.at(-1)!.cents).toBe(totalBalance([A, B, C], txs2, '2026-12-15'))
  expect(sem.map(p => p.cents)).toEqual([100_000, 100_000, 100_000, 100_000 + 620_000 - 8_640 - 150_000 - 30_000])
})

// Agenda e "a pagar": a fatura que passou o resto adiante nunca conta; pendentes de conta arquivada também não.
const fatura = (over: Partial<InvoiceView>): InvoiceView & { cardName: string } => ({
  id: 1, cardId: 1, cardName: 'Nubank', closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-11-20',
  purchasesCents: 20_000, creditsCents: 0, paymentsCents: 0, previousCents: 0, totalCents: 20_000, remainingCents: 20_000,
  ownRemainingCents: 20_000, dueCents: 20_000, rolledOver: false, rolledToMonth: null, state: 'vencida',
  countedPurchasesCents: 20_000, laterPurchasesCents: 0, allocations: [], settledOn: null, unallocatedCents: 0, laterCreditsCents: 0, ...over
})
test('agenda e "a pagar" ignoram a fatura passada adiante e contam só a mais recente', () => {
  const invoices = [
    fatura({ rolledOver: true, rolledToMonth: '2026-12', state: 'fechada', dueCents: 0 }),
    fatura({ id: 2, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20', previousCents: 20_000, totalCents: 25_000, remainingCents: 25_000, ownRemainingCents: 5_000, dueCents: 25_000, state: 'fechada' })
  ]
  const items = agenda({ txs: [], recurrences: [], invoices, today: '2026-12-15', days: 30, limit: 6 })
  expect(items.map((i) => [i.type, i.date])).toEqual([['fatura', '2026-12-20']])
  expect(monthToPay({ txs: [], recurrences: [], invoices, today: '2026-12-15' })).toBe(25_000)
})
test('"a pagar": pendentes vencidas de antes entram; de conta arquivada e receitas não', () => {
  const lista = [
    tx({ kind: 'despesa', status: 'pendente', date: '2026-10-05', amountCents: 1_000, accountId: A.id }),
    tx({ kind: 'despesa', status: 'pendente', date: '2026-12-30', amountCents: 200, accountId: A.id }),
    tx({ kind: 'despesa', status: 'pendente', date: '2027-01-02', amountCents: 50, accountId: A.id }),
    tx({ kind: 'despesa', status: 'pendente', date: '2026-12-05', amountCents: 7_000, accountId: B.id }),
    tx({ kind: 'receita', status: 'pendente', date: '2026-12-05', amountCents: 9_000, accountId: A.id })
  ]
  const hidden = new Set([B.id])
  expect(monthToPay({ txs: lista, recurrences: [], invoices: [], today: '2026-12-15', hiddenAccounts: hidden })).toBe(1_200)
  expect(agenda({ txs: lista, recurrences: [], invoices: [], today: '2026-12-15', days: 30, limit: 6, hiddenAccounts: hidden })
    .map((i) => i.date)).toEqual(['2026-10-05', '2026-12-05', '2026-12-30', '2027-01-02'])
})

// ---- O que pagar no cartão soma o devido (passeio mês a mês e sequências aleatórias) ----

const CARD: Card = { id: 1, name: 'Nubank', limitCents: 0, closingDay: 10, dueDay: 20, payAccountId: 1, artKey: null, archived: false }
const MONTHS = ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06', '2027-07']
const INVOICES: Invoice[] = MONTHS.map((m, k) => ({ id: k + 1, cardId: 1, closeMonth: m, closingDate: `${m}-10`, dueDate: `${m}-20` }))
type Ev = { kind: 'compra' | 'estorno' | 'pagamento'; date: string; month: string; cents: number }
const ruleMonth = (date: string) => (date.slice(8) < '10' ? date.slice(0, 7) : MONTHS[MONTHS.indexOf(date.slice(0, 7)) + 1])

/** Somas e fluxos como o banco devolveria em `today` (invoiceSums com asOf e cardFlows). */
function card(events: Ev[], today: string) {
  const id = (m: string) => INVOICES.find((i) => i.closeMonth === m)!.id
  const sums = INVOICES.map((inv) => {
    const of = events.filter((e) => id(e.month) === inv.id)
    const total = (k: Ev['kind'], pred: (e: Ev) => boolean = () => true) => of.filter((e) => e.kind === k && pred(e)).reduce((n, e) => n + e.cents, 0)
    return {
      invoiceId: inv.id, purchasesCents: total('compra'), laterPurchasesCents: total('compra', (e) => e.date > today),
      creditsCents: total('estorno', (e) => e.date <= today), paymentsCents: total('pagamento', (e) => e.date <= today)
    }
  })
  const flows: CardFlow[] = events.map((e) => ({ cardId: 1, closeMonth: e.month, upToAsOf: e.date <= today, cents: e.kind === 'compra' ? e.cents : -e.cents }))
  const credits = events.filter((e) => e.kind !== 'compra' && e.date <= today)
    .map((e, n) => ({ invoiceId: id(e.month), kind: e.kind as 'pagamento' | 'estorno', date: e.date, cents: e.cents, id: n + 1 }))
  const views = invoiceViews(INVOICES, sums, today, credits)
  const plainViews = invoiceViews(INVOICES, sums, today)
  const owed = cardPosition(CARD, INVOICES, flows, today).owedCents
  const items = agenda({ txs: [], recurrences: [], invoices: views.map((v) => ({ ...v, cardName: 'Nubank' })), today, days: 30, limit: 99 })
    .filter((i) => i.type === 'fatura') as Extract<AgendaItem, { type: 'fatura' }>[]
  const toPay = monthToPay({ txs: [], recurrences: [], invoices: views, today })
  const closed = views.filter((v) => today >= v.closingDate)
  const latest = closed[closed.length - 1]
  const payDefault = latest && latest.dueCents > 0 ? latest.closeMonth : views.find((v) => today < v.closingDate)!.closeMonth
  // A aberta não entra na agenda (não é conta a vencer); a parte dela completa o devido.
  const openDue = views.filter((v) => v.state === 'aberta' && v.dueCents > 0).reduce((n, v) => n + v.dueCents, 0)
  return { views, plainViews, owed, items, toPay, payDefault, sums, openDue }
}

describe('passeio de um cartão mês a mês', () => {
  const events: Ev[] = [
    { kind: 'compra', date: '2026-11-05', month: '2026-11', cents: 40_000 },
    { kind: 'compra', date: '2026-12-12', month: '2027-01', cents: 6_000 },
    { kind: 'compra', date: '2027-01-15', month: '2027-02', cents: 3_000 },
    { kind: 'pagamento', date: '2027-02-01', month: '2027-01', cents: 20_000 },
    { kind: 'pagamento', date: '2027-03-01', month: '2027-02', cents: 29_000 }
  ]
  // dia, devido, itens [vencimento, valor] (só a fechada a pagar: a aberta não é conta a vencer), a pagar no
  // mês, fatura padrão do pagamento
  const walk: [string, number, [string, number][], number, string][] = [
    ['2026-12-09', 40_000, [['2026-11-20', 40_000]], 40_000, '2026-11'],
    ['2026-12-10', 40_000, [['2026-12-20', 40_000]], 40_000, '2026-12'],
    ['2026-12-21', 46_000, [['2026-12-20', 40_000]], 40_000, '2026-12'],
    ['2027-01-09', 46_000, [['2026-12-20', 40_000]], 46_000, '2026-12'],
    ['2027-01-10', 46_000, [['2027-01-20', 46_000]], 46_000, '2027-01'],
    ['2027-01-21', 49_000, [['2027-01-20', 46_000]], 46_000, '2027-01'],
    ['2027-02-01', 29_000, [['2027-01-20', 26_000]], 29_000, '2027-01'],
    ['2027-02-10', 29_000, [['2027-02-20', 29_000]], 29_000, '2027-02'],
    ['2027-03-15', 0, [], 0, '2027-04']
  ]
  test.each(walk)('%s', (today, owed, items, toPay, payDefault) => {
    const c = card(events, today)
    expect(c.owed).toBe(owed)
    expect(c.items.map((i) => [i.date, i.amountCents])).toEqual(items)
    expect(c.items.reduce((n, i) => n + i.amountCents, 0) + c.openDue).toBe(owed)
    expect(c.items.every((i) => i.state !== 'aberta')).toBe(true)
    expect(c.toPay).toBe(toPay)
    expect(c.payDefault).toBe(payDefault)
    expect(c.views.filter(isDue).length).toBeLessThanOrEqual(1)
  })

  test('pagamento feito na aberta quita antes a fechada: nada vencido, devido zero', () => {
    const c = card([
      { kind: 'compra', date: '2026-11-05', month: '2026-12', cents: 40_000 },
      { kind: 'pagamento', date: '2026-12-22', month: '2027-01', cents: 40_000 }
    ], '2026-12-22')
    expect(c.owed).toBe(0)
    expect(c.items).toEqual([])
    expect(c.views.find((v) => v.closeMonth === '2026-12')).toMatchObject({ state: 'paga', dueCents: 0, remainingCents: 40_000 })
    expect(c.payDefault).toBe('2027-01')
  })

  test('sem a fatura seguinte guardada, a vencida de antes ainda é a pagar', () => {
    const only = [INVOICES[1]]
    const sums = [{ invoiceId: INVOICES[1].id, purchasesCents: 30_000, creditsCents: 0, paymentsCents: 0 }]
    const views = invoiceViews(only, sums, '2026-12-15')
    expect(views[0]).toMatchObject({ rolledOver: false, dueCents: 30_000, state: 'vencida' })
    expect(monthToPay({ txs: [], recurrences: [], invoices: views, today: '2026-12-15' })).toBe(30_000)
  })

  test('estorno e depois uma fatura sem pagar', () => {
    const c = card([
      { kind: 'compra', date: '2026-11-01', month: '2026-11', cents: 20_000 },
      { kind: 'estorno', date: '2026-11-08', month: '2026-11', cents: 5_000 },
      { kind: 'compra', date: '2026-12-05', month: '2026-12', cents: 10_000 }
    ], '2026-12-15')
    expect(c.owed).toBe(25_000)
    expect(c.items.map((i) => [i.date, i.amountCents])).toEqual([['2026-12-20', 25_000]])
  })

  test('estorno com data futura não abate o que pagar hoje', () => {
    const events: Ev[] = [
      { kind: 'compra', date: '2026-11-20', month: '2026-12', cents: 30_000 },
      { kind: 'estorno', date: '2026-12-20', month: '2027-01', cents: 10_000 }
    ]
    const c = card(events, '2026-12-15')
    expect(c.owed).toBe(30_000)
    expect(c.items.map((i) => i.amountCents)).toEqual([30_000])
    expect(card(events, '2026-12-20').owed).toBe(20_000)
    expect(card(events, '2026-12-20').items.map((i) => i.amountCents)).toEqual([20_000])
  })
})

test('sequências aleatórias: o que pagar soma o devido, nada negativo, no máximo uma fatura vencendo', () => {
  let seed = 20261208
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
  const day = (m: string, d: number) => `${m}-${String(d).padStart(2, '0')}`
  for (let run = 0; run < 300; run++) {
    const events: Ev[] = []
    for (let k = 0; k < 12 + Math.floor(rand() * 20); k++) {
      const m = MONTHS[1 + Math.floor(rand() * 7)]
      const date = day(m, 1 + Math.floor(rand() * 28))
      const r = rand()
      const rule = ruleMonth(date)
      const month = rand() < 0.1 && MONTHS.indexOf(rule) < MONTHS.length - 1 ? MONTHS[MONTHS.indexOf(rule) + 1] : rule
      if (r < 0.6) events.push({ kind: 'compra', date, month, cents: 100 + Math.floor(rand() * 50_000) })
      else if (r < 0.75) events.push({ kind: 'estorno', date, month: rule, cents: 100 + Math.floor(rand() * 10_000) })
      else {
        // pagamento na fechada mais recente ou na aberta daquele dia
        const open = ruleMonth(date)
        const target = rand() < 0.5 ? open : MONTHS[Math.max(0, MONTHS.indexOf(open) - 1)]
        events.push({ kind: 'pagamento', date, month: target, cents: 100 + Math.floor(rand() * 60_000) })
      }
    }
    for (const m of MONTHS.slice(1, 9)) {
      for (const d of [1, 9, 10, 15, 20, 21, 28]) {
        const today = day(m, d)
        const c = card(events, today)
        const sum = c.items.reduce((n, i) => n + i.amountCents, 0)
        if (sum + c.openDue !== Math.max(0, c.owed) || c.items.some((i) => i.state === 'aberta') || c.items.some((i) => i.amountCents <= 0) || c.views.filter(isDue).length > 1) {
          throw new Error(`run ${run}, ${today}: soma ${sum}, devido ${c.owed}, itens ${JSON.stringify(c.items.map((i) => [i.date, i.amountCents]))}`)
        }
        // Crédito do cartão e adiantado: juntos são o devido negativo (e zero quando há o que pagar).
        const unalloc = c.views.reduce((n, v) => n + v.unallocatedCents!, 0)
        const openMonth = c.views.find((v) => today < v.closingDate)!.closeMonth
        const advance = c.views.filter((v) => v.closeMonth > openMonth)
          .reduce((n, v) => n + v.allocations!.filter((m) => m.toMonth === v.closeMonth).reduce((k, m) => k + m.cents, 0), 0)
        if (unalloc + advance !== Math.max(0, -c.owed)) throw new Error(`run ${run}, ${today}: crédito ${unalloc} + adiantado ${advance} ≠ −devido ${-c.owed}`)
        // Para onde foi cada abatimento: fecha com as compras, nunca passa do que foi lançado, aparece nas duas pontas.
        const fail = (what: string) => { throw new Error(`run ${run}, ${today}: ${what}`) }
        const key = (m: { kind: string; fromMonth: string; toMonth: string; cents: number }) => JSON.stringify(m)
        c.views.forEach((v, k) => {
          const into = v.allocations!.filter((m) => m.toMonth === v.closeMonth).reduce((n, m) => n + m.cents, 0)
          const out = v.allocations!.filter((m) => m.fromMonth === v.closeMonth).reduce((n, m) => n + m.cents, 0)
          if (v.countedPurchasesCents! - into !== v.ownRemainingCents) fail(`${v.closeMonth}: compras − entradas ≠ o que falta`)
          if (out > c.sums[k].creditsCents + c.sums[k].paymentsCents) fail(`${v.closeMonth}: saiu mais que o lançado`)
          if (v.allocations!.some((m) => m.cents <= 0)) fail(`${v.closeMonth}: movimento sem valor`)
          for (const m of v.allocations!) {
            const where = c.views.filter((w) => w.allocations!.some((x) => key(x) === key(m))).map((w) => w.closeMonth)
            const expected = m.fromMonth === m.toMonth ? [m.fromMonth] : [m.fromMonth, m.toMonth].sort()
            if (JSON.stringify(where.sort()) !== JSON.stringify(expected)) fail(`movimento ${key(m)} em ${where}`)
          }
          if (v.settledOn !== null && (v.ownRemainingCents !== 0 || v.countedPurchasesCents === 0)) fail(`${v.closeMonth}: paga em sem estar paga`)
          const p = c.plainViews[k]
          if (p.remainingCents !== v.remainingCents || p.dueCents !== v.dueCents || p.state !== v.state) fail(`${v.closeMonth}: totais mudaram`)
          // Lançado até hoje = o que saiu dela (inclusive para ela mesma) + o que ficou de crédito.
          if (c.sums[k].creditsCents + c.sums[k].paymentsCents !== out + v.unallocatedCents!) fail(`${v.closeMonth}: crédito não fecha`)
          // Quitada ⇔ "paga em": fechada, com compras contadas e nada faltando.
          const covered = today >= v.closingDate && v.countedPurchasesCents! > 0 && v.ownRemainingCents === 0
          if (covered !== (v.settledOn !== null)) fail(`${v.closeMonth}: quitada ${covered}, paga em ${v.settledOn}`)
          // Limite garantido: "paga em" é a data de um abatimento que entrou nela, nunca depois de hoje.
          if (v.settledOn) {
            const sources = new Set(v.allocations!.filter((m) => m.toMonth === v.closeMonth).map((m) => m.fromMonth))
            if (v.settledOn > today) fail(`${v.closeMonth}: paga em ${v.settledOn} depois de hoje`)
            if (!events.some((e) => e.kind !== 'compra' && e.date === v.settledOn && sources.has(e.month))) fail(`${v.closeMonth}: paga em sem abatimento dessa data`)
          }
        })
        // Um abatimento novo, com data depois de todos os outros, não reescreve as faturas já quitadas antes dele.
        const lastCredit = events.filter((e) => e.kind !== 'compra' && e.date <= today).reduce((d, e) => (e.date > d ? e.date : d), '')
        if (lastCredit && lastCredit < today) {
          const extra: Ev = { kind: rand() < 0.5 ? 'pagamento' : 'estorno', date: today, month: ruleMonth(today), cents: 100 + Math.floor(rand() * 30_000) }
          const more = card([...events, extra], today)
          c.views.forEach((v, k) => {
            if (!v.settledOn || v.settledOn >= extra.date) return
            const w = more.views[k]
            const into = (x: typeof v) => JSON.stringify(x.allocations!.filter((m) => m.toMonth === x.closeMonth))
            if (w.settledOn !== v.settledOn || into(w) !== into(v)) fail(`${v.closeMonth}: um abatimento posterior mudou a história`)
          })
        }
      }
    }
  }
}, 30_000) // sozinho leva ~1,5 s; com a máquina carregada passou dos 5 s padrão

test('mês de hoje: a pagar e a receber com a parte de antes do mês; outro mês somado dos itens do calendário', () => {
  const lista = [
    tx({ kind: 'despesa', status: 'pendente', date: '2026-10-05', amountCents: 1_000, accountId: A.id }),
    tx({ kind: 'despesa', status: 'pendente', date: '2026-12-30', amountCents: 200, accountId: A.id }),
    tx({ kind: 'receita', status: 'pendente', date: '2026-11-05', amountCents: 9_000, accountId: A.id }),
    tx({ kind: 'receita', status: 'pendente', date: '2026-12-20', amountCents: 500, accountId: A.id }),
    tx({ kind: 'transferencia', status: 'pendente', date: '2026-12-20', amountCents: 7_777, accountId: A.id, destAccountId: B.id })
  ]
  const overdueInvoice = fatura({ closeMonth: '2026-11', dueDate: '2026-11-20', dueCents: 3_000, state: 'vencida' })
  expect(monthFigures({ txs: lista, recurrences: [], invoices: [overdueInvoice], today: '2026-12-15' })).toEqual({
    toPayCents: 1_000 + 200 + 3_000, payOverdueBeforeMonthCents: 1_000 + 3_000, toReceiveCents: 9_500, receiveOverdueBeforeMonthCents: 9_000
  })
  const items: CalendarEntry[] = [
    { type: 'lancamento', date: '2027-01-05', tx: tx({ kind: 'despesa', status: 'pendente', date: '2027-01-05', amountCents: 100, accountId: A.id }), amountCents: 100 },
    { type: 'lancamento', date: '2027-01-06', tx: tx({ kind: 'despesa', status: 'pago', date: '2027-01-06', amountCents: 999, accountId: A.id }), amountCents: 999 },
    { type: 'previsto', date: '2027-01-07', recurrenceId: 1, kind: 'despesa', description: 'x', amountCents: 50, accountId: A.id, cardId: null, destAccountId: null, categoryId: null, auto: false },
    { type: 'previsto', date: '2027-01-08', recurrenceId: 2, kind: 'despesa', description: 'x', amountCents: 70, accountId: null, cardId: 1, destAccountId: null, categoryId: null, auto: true },
    { type: 'previsto', date: '2027-01-09', recurrenceId: 3, kind: 'receita', description: 'x', amountCents: 400, accountId: A.id, cardId: null, destAccountId: null, categoryId: null, auto: true },
    { type: 'fatura', date: '2027-01-20', cardId: 1, cardName: 'N', invoiceId: 1, amountCents: 3_000, state: 'aberta' },
    { type: 'fatura', date: '2027-01-21', cardId: 1, cardName: 'N', invoiceId: 2, amountCents: 0, state: 'paga' },
    { type: 'dia', date: '2027-01-06', spentCents: 999, receivedCents: 0, count: 1, amountCents: 999 },
    { type: 'lancamento', date: '2027-02-01', tx: tx({ kind: 'despesa', status: 'pendente', date: '2027-02-01', amountCents: 8, accountId: A.id }), amountCents: 8 }
  ]
  expect(calendarMonthTotals(items, '2027-01')).toEqual({ toPayCents: 100 + 50 + 3_000, toReceiveCents: 400 })
})

test('mês de hoje: pago em conta com data de amanhã ao fim do mês entra no a pagar e no a receber (o saldo de hoje ainda não o tem)', () => {
  const lista = [
    tx({ kind: 'despesa', status: 'pago', date: '2026-12-20', amountCents: 80_000, accountId: A.id }),
    tx({ kind: 'receita', status: 'pago', date: '2026-12-28', amountCents: 5_000, accountId: A.id }),
    tx({ kind: 'despesa', status: 'pago', date: '2026-12-15', amountCents: 1, accountId: A.id }), // hoje: já no saldo
    tx({ kind: 'despesa', status: 'pago', date: '2027-01-02', amountCents: 7_000, accountId: A.id }), // depois do mês
    tx({ kind: 'despesa', status: 'pago', date: '2026-12-20', amountCents: 300, accountId: null, cardId: 1 }) // cartão: pela fatura
  ]
  expect(monthFigures({ txs: lista, recurrences: [], invoices: [], today: '2026-12-15' })).toEqual({
    toPayCents: 80_000, payOverdueBeforeMonthCents: 0, toReceiveCents: 5_000, receiveOverdueBeforeMonthCents: 0
  })
})
