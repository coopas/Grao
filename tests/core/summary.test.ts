import { expect, test } from 'vitest'
import { agenda, monthToPay, netWorthSeries, periodSummary, spendingByCategory, upcoming } from '@core/summary'
import type { InvoiceView } from '@shared/types'
import { A, B, C, cats, dez, pend, tx, txs, txs2 } from './fixtures'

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

test('próximas: vencidos primeiro', () => expect(upcoming(pend, '2026-12-07', 5).map(t => t.date)).toEqual(['2026-12-01', '2026-12-10', '2026-12-20']))
test('próximas respeita o limite e só traz pendentes', () => {
  expect(upcoming(pend, '2026-12-07', 2).map(t => t.date)).toEqual(['2026-12-01', '2026-12-10'])
  expect(upcoming(pend, '2026-12-07', 0)).toEqual([])
  expect(upcoming(pend, '2026-12-07', 10).every(t => t.status === 'pendente')).toBe(true)
})
test('próximas: pendente com data igual a asOf não é vencido, mas ordena por data', () => {
  const lista = [
    tx({ kind: 'despesa', date: '2026-12-07', amountCents: 1, accountId: A.id, status: 'pendente' }),
    tx({ kind: 'despesa', date: '2026-12-06', amountCents: 1, accountId: A.id, status: 'pendente' })
  ]
  expect(upcoming(lista, '2026-12-07', 5).map(t => t.date)).toEqual(['2026-12-06', '2026-12-07'])
})
test('próximas vazio', () => expect(upcoming([], '2026-12-07', 5)).toEqual([]))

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
  rolledOver: false, rolledToMonth: null, state: 'vencida', ...over
})
test('agenda e "a pagar" ignoram a fatura passada adiante e contam só a mais recente', () => {
  const invoices = [
    fatura({ rolledOver: true, rolledToMonth: '2026-12', state: 'fechada' }),
    fatura({ id: 2, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20', previousCents: 20_000, totalCents: 25_000, remainingCents: 25_000, state: 'fechada' })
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
