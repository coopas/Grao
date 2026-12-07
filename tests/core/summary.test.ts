import { expect, test } from 'vitest'
import { netWorthSeries, periodSummary, spendingByCategory, upcoming } from '@core/summary'
import { A, B, cats, dez, pend, tx, txs, txs2 } from './fixtures'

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
