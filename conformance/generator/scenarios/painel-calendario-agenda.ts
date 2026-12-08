import { expect } from 'vitest'
import { bill, buy, tx, type Scenario } from '../scenario'

/** Painel (dia, semana, mês), agenda e calendário, com faturas em todos os estados. */
export default function run(s: Scenario): void {
  s.at('2026-10-01')
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 300_000 })
  const reserva = s.ok('accounts.create', { name: 'Reserva', type: 'poupanca', initialBalanceCents: 1_000_000 })
  const velha = s.ok('accounts.create', { name: 'Velha', type: 'dinheiro', initialBalanceCents: 5_000 })
  const card = s.ok('cards.create', { name: 'Nubank', limitCents: 400_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
  const card2 = s.ok('cards.create', { name: 'Inter', limitCents: 100_000, closingDay: 1, dueDay: 5, payAccountId: conta.id, artKey: null })
  const mercado = s.cat('Mercado')
  const moradia = s.cat('Moradia')
  const aluguel = s.cat('Aluguel')
  const lazer = s.cat('Lazer')
  const salario = s.cat('Salário', 'receita')
  const reembolso = s.cat('Reembolso', 'receita')

  // Compras de outubro a dezembro em dois cartões; faturas que vão ficar paga, a que passa adiante, vencida e a pagar.
  s.ok('transactions.create', buy(card.id, mercado, { date: '2026-09-25', amountCents: 10_000, description: 'Fatura de outubro' }))
  s.ok('transactions.create', buy(card.id, lazer, { date: '2026-10-15', amountCents: 20_000, description: 'Fatura de novembro' }))
  s.ok('transactions.create', buy(card.id, mercado, { date: '2026-11-15', amountCents: 5_000, description: 'Fatura de dezembro' }))
  s.ok('transactions.create', buy(card.id, mercado, { date: '2026-11-20', amountCents: 30_000, installments: 3, description: 'Parcelas' }))
  s.ok('transactions.create', buy(card2.id, lazer, { date: '2026-11-20', amountCents: 2_000, description: 'No Inter' }))
  s.ok('transactions.create', buy(card.id, mercado, { kind: 'receita', date: '2026-11-21', amountCents: 1_000, description: 'Estorno' }))
  s.at('2026-10-20')
  s.ok('cards.pay', { cardId: card.id, invoiceId: s.ok('cards.invoices', card.id)[0].id, accountId: conta.id, amountCents: 10_000, date: '2026-10-20' })
  s.at('2026-11-20')
  const nov = (s.ok('cards.invoices', card.id) as { id: number; closeMonth: string }[]).find((v) => v.closeMonth === '2026-11')!
  s.ok('cards.pay', { cardId: card.id, invoiceId: nov.id, accountId: conta.id, amountCents: 8_000, date: '2026-11-20' }) // parte: o resto passa adiante

  // Lançamentos: pagos, pendentes vencidos e futuros, de conta arquivada, transferências e receitas.
  s.ok('transactions.create', tx(conta.id, salario, { kind: 'receita', date: '2026-12-05', amountCents: 600_000, description: 'Salário' }))
  s.ok('transactions.create', tx(conta.id, mercado, { date: '2026-12-02', amountCents: 8_000, description: 'Feira' }))
  s.ok('transactions.create', tx(conta.id, moradia, { date: '2026-12-03', amountCents: 30_000, description: 'Condomínio' }))
  s.ok('transactions.create', tx(conta.id, aluguel, { date: '2026-12-03', amountCents: 30_000, description: 'Aluguel (empate de valor)' }))
  s.ok('transactions.create', tx(conta.id, null, { kind: 'transferencia', destAccountId: reserva.id, date: '2026-12-06', amountCents: 50_000, description: 'Guardar' }))
  s.ok('transactions.create', tx(conta.id, reembolso, { kind: 'receita', date: '2026-12-07', amountCents: 500, description: 'Reembolso em conta' }))
  for (let d = 1; d <= 9; d++) {
    s.ok('transactions.create', tx(conta.id, mercado, { status: 'pendente', date: `2026-12-${String(d * 3).padStart(2, '0')}`, amountCents: 1_000 + d, description: `Pendente ${d}` }))
  }
  s.ok('transactions.create', tx(conta.id, mercado, { status: 'pendente', date: '2026-10-15', amountCents: 700, description: 'Vencida de outubro' }))
  s.ok('transactions.create', tx(conta.id, salario, { kind: 'receita', status: 'pendente', date: '2026-11-25', amountCents: 2_500, description: 'A receber atrasado' }))
  s.ok('transactions.create', tx(conta.id, salario, { kind: 'receita', status: 'pendente', date: '2026-12-28', amountCents: 1_500, description: 'A receber' }))
  s.ok('transactions.create', tx(velha.id, mercado, { status: 'pendente', date: '2026-12-09', amountCents: 999, description: 'Pendente da velha' }))
  s.ok('transactions.create', tx(conta.id, mercado, { status: 'pendente', date: '2027-01-20', amountCents: 400, description: 'Além de 30 dias' }))
  s.ok('transactions.create', tx(conta.id, null, { kind: 'transferencia', status: 'pendente', destAccountId: reserva.id, date: '2026-12-10', amountCents: 9_000, description: 'Transferência pendente' }))

  // Contas fixas: em conta (automática e não), no cartão, receita, e uma paga antes do dia.
  s.ok('recurrences.create', bill(conta.id, aluguel, { description: 'Aluguel fixo', startDate: '2026-12-15', amountCents: 150_000 }))
  const luz = s.ok('recurrences.create', bill(conta.id, moradia, { description: 'Luz', auto: false, startDate: '2026-11-18', amountCents: 18_000 }))
  s.ok('recurrences.create', bill(null, lazer, { cardId: card.id, description: 'Streaming', startDate: '2026-11-22', amountCents: 3_990 }))
  s.ok('recurrences.create', bill(conta.id, salario, { kind: 'receita', description: 'Freela fixo', startDate: '2026-12-22', amountCents: 40_000 }))
  s.ok('recurrences.create', bill(conta.id, mercado, { description: 'Semanal', unit: 'semana', startDate: '2026-12-01', amountCents: 2_000 }))

  s.at('2026-12-08')
  s.ok('recurrences.settle', luz.id, '2026-12-18', { date: '2026-12-08', accountId: conta.id }) // paga antes do dia
  s.ok('accounts.update', velha.id, { archived: true })

  // Painel: dia, semana (virada de mês e de ano) e mês.
  s.read('dashboard.get', 'dia', '2026-12-08')
  s.read('dashboard.get', 'dia', '2026-12-03')
  s.read('dashboard.get', 'semana', '2026-12-08')
  s.read('dashboard.get', 'semana', '2026-12-01') // domingo 29/11 a sábado 05/12
  s.read('dashboard.get', 'semana', '2026-12-31') // domingo 27/12 a sábado 02/01
  s.read('dashboard.get', 'semana', '2027-01-02')
  s.read('dashboard.get', 'mes', '2026-12-08')
  s.read('dashboard.get', 'mes', '2026-11-01')
  s.read('dashboard.get', 'mes', '2027-02-28')
  const dash = s.read('dashboard.get', 'mes', '2026-12-08')
  expect(dash.agenda).toHaveLength(6)

  // Calendário: com e sem os totais do dia; faixa de 62 dias; 63 e opções com chave a mais recusadas.
  s.read('calendar.get', '2026-12-01', '2026-12-31')
  s.read('calendar.get', '2026-12-01', '2026-12-31', { days: true })
  s.read('calendar.get', '2026-12-01', '2026-12-31', { days: false })
  s.read('calendar.get', '2026-12-01', '2026-12-31', {})
  s.read('calendar.get', '2026-11-01', '2026-11-30', { days: true })
  s.read('calendar.get', '2026-11-29', '2027-01-29', { days: true }) // 62 dias, contando as duas pontas
  s.read('calendar.get', '2027-01-01', '2027-01-31', { days: true }) // só futuro: sem totais
  expect(s.rejects('calendar.get', '2026-11-29', '2027-01-30')).toBe('Dados inválidos: período do calendário.')
  s.rejects('calendar.get', '2026-12-01', '2026-12-31', { days: true, extra: 1 })
  s.rejects('calendar.get', '2026-12-01', '2026-12-31', { dias: true })
  s.rejects('calendar.get', '2026-12-01', '2026-12-31', null)
  s.rejects('calendar.get', '2026-12-31', '2026-12-01')
  s.read('transactions.daySums', '2026-11-29', '2027-01-29')

  // Pagar a fatura vencida, passar o tempo: paga, aberta, futura, a pagar e a que passou adiante.
  s.at('2026-12-21')
  s.read('dashboard.get', 'mes', '2026-12-21')
  s.read('calendar.get', '2026-12-01', '2026-12-31', { days: true })
  const dez = (s.ok('cards.invoices', card.id) as { id: number; closeMonth: string }[]).find((v) => v.closeMonth === '2026-12')!
  s.ok('cards.pay', { cardId: card.id, invoiceId: dez.id, accountId: conta.id, amountCents: 30_000, date: '2026-12-21' })
  s.read('dashboard.get', 'mes', '2026-12-21')
  s.read('calendar.get', '2026-11-01', '2026-12-31')
  s.read('calendar.get', '2027-01-01', '2027-02-28')
  s.at('2027-01-15')
  s.read('dashboard.get', 'mes', '2027-01-15')
  s.read('dashboard.get', 'semana', '2027-01-15')
  s.read('calendar.get', '2027-01-01', '2027-01-31', { days: true })
  s.ok('cards.update', card2.id, { archived: true })
  s.read('dashboard.get', 'mes', '2027-01-15')
  s.read('calendar.get', '2027-01-01', '2027-01-31')
  s.read('cards.list')

  // Agenda sem faturas abertas e com o limite contado depois do filtro.
  s.ok('accounts.update', conta.id, { archived: true })
  s.read('dashboard.get', 'mes', '2027-01-15')
  s.ok('accounts.update', conta.id, { archived: false })
  s.read('dashboard.get', 'mes', '2027-01-15')
  s.read('dashboard.get', 'dia', '2027-01-15')
}
