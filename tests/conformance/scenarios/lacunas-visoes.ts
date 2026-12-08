import { bill, buy, tx, type Scenario } from '../scenario'

/**
 * Lacunas das visões (painel, cartões, calendário e contas fixas): fechamento trocado com faturas guardadas, pendente
 * no dia 1, calendário no dia do fechamento e com `days`, valor que muda no meio do mês, prévia sem a fatura aberta
 * guardada, mês só com estorno e linha ligada paga depois da ocorrência.
 */
export default function run(s: Scenario): void {
  s.at('2026-12-08T09:00:00')
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000_000 })
  const mercado = s.cat('Mercado')
  const lazer = s.cat('Academia')
  const card = (name: string, closingDay: number, dueDay: number) =>
    s.ok('cards.create', { name, limitCents: 500_000, closingDay, dueDay, payAccountId: conta.id, artKey: null })

  // Cartão com faturas guardadas, fechamento e vencimento trocados, escolhas de um mês antigo e de um novo.
  const troca = card('Troca', 10, 20)
  s.ok('transactions.create', buy(troca.id, mercado, { date: '2026-11-05', amountCents: 1_000, description: 'Antiga' }))
  s.ok('transactions.create', buy(troca.id, mercado, { date: '2026-12-05', amountCents: 2_000, description: 'Atual' }))
  s.ok('transactions.create', buy(troca.id, mercado, { date: '2027-01-15', amountCents: 3_000, description: 'Futura' }))
  s.ok('cards.update', troca.id, { closingDay: 25, dueDay: 5 })
  for (const date of ['2026-11-05', '2026-12-05', '2026-12-26', '2027-01-15', '2027-02-26']) s.ok('cards.choices', troca.id, date)

  // Pendente no dia 1, lido no painel mais tarde no mês (vencido antes de hoje).
  s.ok('transactions.create', tx(conta.id, mercado, { status: 'pendente', date: '2026-12-01', amountCents: 4_400, description: 'Dia 1' }))
  s.read('dashboard.get', 'mes', '2026-12-08')
  s.ok('transactions.create', tx(conta.id, mercado, { date: '2026-12-08', amountCents: 1_234, description: 'Hoje' }))

  // Calendário lido exatamente no dia do fechamento, com a fatura com compras.
  const fecha = card('Fecha hoje', 8, 18)
  s.ok('transactions.create', buy(fecha.id, mercado, { date: '2026-12-03', amountCents: 5_500, description: 'Antes do fechamento' }))
  s.read('calendar.get', '2026-12-01', '2026-12-31')
  s.read('calendar.get', '2026-12-08', '2026-12-31', { days: true })
  s.read('calendar.get', '2026-12-08', '2026-12-08', { days: true })

  // Valor novo de conta fixa no meio do mês corrente.
  const semanal = s.ok('recurrences.create', bill(conta.id, lazer, { description: 'Semanal', unit: 'semana', startDate: '2026-12-02', amountCents: 1_000 }))
  s.ok('recurrences.changeAmount', semanal.id, '2026-12-16', 1_500)
  s.read('recurrences.list')

  // Prévia com faturas antigas guardadas e a aberta não guardada.
  const velho = card('Só antigas', 10, 20)
  s.ok('transactions.create', buy(velho.id, mercado, { date: '2026-11-20', amountCents: 6_000, description: 'De novembro' }))
  s.at('2026-12-15T09:00:00')
  s.ok('cards.invoices', velho.id)
  for (const cents of [1_000, 6_000, 9_000]) s.ok('cards.previewPayment', velho.id, cents, '2026-12-15')

  // Um mês em que a única coisa no cartão é um estorno.
  const estorno = card('Só estorno', 10, 20)
  s.ok('transactions.create', buy(estorno.id, mercado, { kind: 'receita', date: '2027-02-03', amountCents: 800, description: 'Estorno sozinho' }))
  s.read('calendar.get', '2027-02-01', '2027-02-28')
  s.read('calendar.get', '2027-02-01', '2027-03-31', { days: true })

  // Linha ligada cuja data de pagamento passou para depois da ocorrência; calendário com a ocorrência dentro.
  const pend = s.ok('recurrences.create', bill(conta.id, lazer, { description: 'Paga depois', auto: false, startDate: '2026-12-12', amountCents: 2_200 }))
  const linha = s.read('transactions.list', { search: 'Paga depois' }).rows[0]
  s.ok('transactions.update', linha.id, tx(conta.id, lazer, { status: 'pago', date: '2026-12-15', amountCents: 2_200, description: 'Paga depois' }))
  s.read('calendar.get', '2026-12-10', '2026-12-14')
  s.read('calendar.get', '2026-12-10', '2026-12-20')
  s.read('dashboard.get', 'mes', '2026-12-15')
  void pend
}
