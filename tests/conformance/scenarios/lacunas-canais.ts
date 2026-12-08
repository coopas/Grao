import { bill, buy, tx, type Scenario } from '../scenario'

/**
 * Lacunas dos canais: etiquetas que o JS iguala e o NOCASE do SQLite não; variantes com null; recurrences.move com
 * data final descartada e tipo inválido; settle recusado com dois códigos; mais reparos e "esta e as próximas".
 */
export default function run(s: Scenario): void {
  s.at('2026-12-08T09:00:00')
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000_000 })
  const card = s.ok('cards.create', { name: 'Cartão', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
  const mercado = s.cat('Mercado')
  const lazer = s.cat('Academia')

  // Etiquetas `água` e `Água`: iguais para o toLocaleLowerCase do JS, diferentes para o NOCASE do SQLite.
  s.call('transactions.create', tx(conta.id, mercado, { date: '2026-12-06', description: 'Com água', tags: ['água'] }))
  s.call('transactions.create', tx(conta.id, mercado, { date: '2026-12-06', description: 'Com Água', tags: ['Água'] }))
  s.call('transactions.create', tx(conta.id, mercado, { date: '2026-12-06', description: 'Com ÁGUA', tags: ['ÁGUA'] }))
  // As duas na tabela ao mesmo tempo (o NOCASE do SQLite deixa: só compara letras ASCII sem caixa), como um backup
  // pode trazer: o filtro e o reaproveitamento seguem a comparação do JS.
  s.sql("INSERT INTO tags (name) VALUES ('Água')")
  s.call('transactions.create', tx(conta.id, mercado, { date: '2026-12-06', description: 'Com as duas', tags: ['ÁGUA', 'água'] }))
  s.read('transactions.list', { tag: 'água' })
  s.read('transactions.list', { tag: 'Água' })
  s.read('transactions.list', { tag: 'ÁGUA' })
  s.read('tags.listWithUsage')

  // Variantes com null.
  s.call('transactions.create', { ...tx(conta.id, mercado, { description: 'Etiquetas null' }), tags: null })
  s.call('transactions.create', { ...tx(conta.id, mercado), description: null })
  s.call('transactions.create', { ...tx(conta.id, mercado, { description: 'Observação null' }), notes: null })
  s.call('transactions.create', buy(card.id, mercado, { date: '2026-12-07', description: 'Fatura null', invoiceMonth: null }))
  s.call('transactions.create', buy(card.id, mercado, { date: '2026-12-07', description: 'Parcelas null', installments: null }))
  const solta = s.ok('transactions.create', tx(conta.id, mercado, { date: '2026-12-07', amountCents: 333, description: 'Volta com movida null' }))
  const soltaFora = s.ok('transactions.remove', solta.id)
  s.call('transactions.restore', { ...soltaFora, invoiceMoved: null })

  // recurrences.move: data final da conta nova é descartada; tipo inválido com lastDate fora do tipo.
  const mov = s.ok('recurrences.create', bill(conta.id, mercado, { description: 'Para mudar', startDate: '2026-11-05' }))
  s.call('recurrences.move', mov.id, { lastDate: '2026-12-07', input: { ...bill(conta.id, mercado), description: 'Mudada', startDate: '2026-12-20', endDate: 'lixo' }, steps: [] })
  const mov2 = s.ok('recurrences.create', bill(conta.id, mercado, { description: 'Para mudar 2', startDate: '2026-11-05' }))
  s.call('recurrences.move', mov2.id, { lastDate: 1, input: { ...bill(conta.id, mercado), kind: 'x', description: 'Tipo ruim', startDate: '2026-12-20' }, steps: [] })

  // settle recusado com dois códigos (conta e categoria): a frase não é a explicada.
  const arq = s.ok('categories.create', { name: 'Vai arquivar', kind: 'despesa', parentId: null, artKey: null })
  const paraPagar = s.ok('recurrences.create', bill(conta.id, arq.id, { description: 'Pagar antes', auto: false, startDate: '2026-12-20' }))
  s.ok('categories.setArchived', arq.id, true)
  s.call('recurrences.settle', paraPagar.id, '2026-12-20', { date: '2026-12-08', accountId: 9_999 })
  s.call('recurrences.settle', paraPagar.id, '2026-12-20', { date: '2026-12-08', accountId: conta.id })

  // Mais reparos e "esta e as próximas" que dão certo.
  const rep = s.ok('recurrences.create', bill(conta.id, mercado, { description: 'Reparar', startDate: '2026-11-25' }))
  s.sql(`UPDATE recurrences SET generated_through = '2027-05-01' WHERE id = ${rep.id}`)
  s.ok('recurrences.repair', rep.id)
  s.sql(`UPDATE recurrences SET generated_through = '2026-12-09' WHERE id = ${rep.id}`)
  s.ok('recurrences.repair', rep.id)
  const g = s.ok('transactions.create', buy(card.id, lazer, { date: '2026-12-05', amountCents: 6_000, installments: 4, description: 'Grupo' }))
  s.ok('transactions.updateGroup', g.id, buy(card.id, lazer, { date: '2026-12-05', amountCents: 1_400, description: 'Grupo, todas' }))
  const linhas = s.read('transactions.list', { cardId: card.id, search: 'Grupo' }).rows
    .sort((a: { installment: { number: number } }, b: { installment: { number: number } }) => a.installment.number - b.installment.number)
  s.ok('transactions.updateGroup', linhas[3].id, buy(card.id, mercado, { date: linhas[3].date, amountCents: 1_600, description: 'Grupo, a última', tags: ['fim'] }))
  s.read('transactions.list', { limit: 500 })
}
