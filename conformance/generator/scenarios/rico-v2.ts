import { bill, buy, tx, type Scenario } from '../scenario'

/**
 * Tudo junto num banco só: o equivalente, pelos canais, de `seedCardsDb` (tests/main/backup/helpers.ts:66-127).
 * É o banco que o Rust exporta nos testes de backup; termina com o retrato e a planilha rico-v2.csv.
 */
export default function run(s: Scenario): void {
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 250_000 })
  const poupanca = s.ok('accounts.create', { name: 'Poupança', type: 'poupanca', initialBalanceCents: 10_000 })
  const antiga = s.ok('accounts.create', { name: 'Antiga', type: 'dinheiro', initialBalanceCents: 0 })
  const mercado = s.cat('Mercado')
  const salario = s.cat('Salário', 'receita')
  const reembolso = s.cat('Reembolso', 'receita')
  const aluguel = s.cat('Aluguel')
  const nubank = s.ok('cards.create', { name: 'Nubank', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
  const inter = s.ok('cards.create', { name: 'Inter', limitCents: 300_000, closingDay: 28, dueDay: 5, payAccountId: conta.id, artKey: 'contas/corrente' })
  const velho = s.ok('cards.create', { name: 'Velho', limitCents: 100_000, closingDay: 1, dueDay: 10, payAccountId: null, artKey: null })

  const base = tx(conta.id, mercado, { date: '2026-11-03', amountCents: 1_500, description: 'Padaria', tags: ['casa'] })
  s.ok('transactions.create', base)
  s.ok('transactions.create', { ...base, kind: 'receita', date: '2026-11-05', amountCents: 500_000, categoryId: salario, description: 'Salário', tags: [] })
  s.ok('transactions.create', { ...base, kind: 'transferencia', date: '2026-11-06', amountCents: 20_000, categoryId: null, destAccountId: poupanca.id, description: 'Reserva', tags: [] })
  s.ok('transactions.create', { ...base, status: 'pendente', date: '2026-12-20', amountCents: 9_900, description: 'Feira do mês', tags: ['casa', 'mês'] })
  s.ok('transactions.create', { ...base, accountId: antiga.id, date: '2026-10-01', amountCents: 4_200, description: 'Antiga' })
  const card = buy(nubank.id, mercado, { tags: [] })
  s.ok('transactions.create', { ...card, date: '2026-11-05', amountCents: 12_000, description: 'Livros' })
  const moved = s.ok('transactions.create', { ...card, date: '2026-11-08', amountCents: 8_000, description: 'Tênis' })
  s.ok('transactions.move', moved.id, 1)
  // Estorno gravado antes da regra de hoje (estorno leva categoria de despesa): com a categoria de receita, que vale.
  const estorno = s.ok('transactions.create', { ...card, kind: 'receita', date: '2026-11-12', amountCents: 2_000, description: 'Estorno' })
  s.sql(`UPDATE transactions SET category_id = ${reembolso} WHERE id = ${estorno.id}`)
  s.ok('transactions.create', { ...card, date: '2026-11-20', amountCents: 10_000, installments: 3, description: 'Fone', tags: ['eletrônicos'] })
  const g2 = s.ok('transactions.create', { ...card, cardId: inter.id, date: '2026-10-15', amountCents: 40_000, installments: 4, description: 'Cadeira' })
  const g2rows = s.read('transactions.list', { cardId: inter.id }).rows as { id: number; installment: { group: number; number: number } | null }[]
  s.ok('transactions.removeGroup', g2rows.find((t) => t.installment?.group === g2.installment.group && t.installment?.number === 3)!.id) // fica 1/4 e 2/4
  const g3 = s.ok('transactions.create', { ...card, date: '2026-12-01', amountCents: 6_000, installments: 2, description: 'Some' })
  s.ok('transactions.removeGroup', g3.id) // grupo inteiro apagado: o maior número de grupo não está mais em linha nenhuma
  s.ok('transactions.create', { ...card, cardId: velho.id, date: '2026-09-02', amountCents: 3_000, description: 'No velho' })
  const invoices = s.ok('cards.invoices', nubank.id) as { id: number; closeMonth: string }[]
  const nov = invoices.find((i) => i.closeMonth === '2026-11')!
  s.ok('cards.pay', { cardId: nubank.id, invoiceId: nov.id, accountId: conta.id, amountCents: 5_000, date: '2026-11-25' })
  const dez = invoices.find((i) => i.closeMonth === '2026-12')!
  s.ok('cards.pay', { cardId: nubank.id, invoiceId: dez.id, accountId: poupanca.id, amountCents: 1_000, date: '2026-12-02' })
  s.ok('cards.update', velho.id, { archived: true })
  s.ok('accounts.update', antiga.id, { archived: true })

  const fixed = bill(conta.id, aluguel, { description: 'Aluguel', startDate: '2026-09-05', amountCents: 150_000 })
  const rent = s.ok('recurrences.create', fixed)
  s.ok('recurrences.changeAmount', rent.id, '2027-01-05', 160_000)
  s.ok('recurrences.create', { ...fixed, description: 'Luz', auto: false, startDate: '2026-10-15', amountCents: 18_000 })
  s.ok('recurrences.create', { ...fixed, description: 'Streaming', accountId: null, cardId: nubank.id, startDate: '2026-10-07', amountCents: 3_990 })
  const academia = s.ok('recurrences.create', { ...fixed, description: 'Academia', startDate: '2026-09-10', amountCents: 9_900 })
  s.ok('recurrences.setPaused', academia.id, true)
  const curso = s.ok('recurrences.create', { ...fixed, description: 'Curso', startDate: '2026-09-01', amountCents: 20_000 })
  s.ok('recurrences.end', curso.id, '2026-12-07')
  const revista = s.ok('recurrences.create', { ...fixed, description: 'Revista', startDate: '2026-11-01', amountCents: 2_500 })
  s.sql(`UPDATE recurrences SET generated_through = '2027-03-01' WHERE id = ${revista.id}`) // relógio que esteve adiantado
  const some = s.ok('recurrences.create', { ...fixed, description: 'Some', startDate: '2026-12-01', amountCents: 1_000 })
  s.ok('recurrences.remove', some.id, true)

  s.read('accounts.list')
  s.read('cards.list')
  s.read('recurrences.list')
  s.read('dashboard.get', 'mes', '2026-12-08')
  s.read('settings.set', 'ultimaConta', String(conta.id))
  s.csv('rico-v2.csv')
}
