import { bill, buy, tx, type Scenario } from '../scenario'

/**
 * Reativar uma conta fixa encerrada hoje depois de apagar a cobrança de hoje (a cobrança apagada não volta);
 * `fromTransaction` recusado com dois códigos (a frase genérica, não a explicada pelo primeiro) e com `destino` numa
 * transferência para conta arquivada; e o calendário no dia do fechamento com a fatura zerada por um estorno.
 */
export default function run(s: Scenario): void {
  s.at('2026-12-11T09:00:00')
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000_000 })
  const poupanca = s.ok('accounts.create', { name: 'Poupança', type: 'poupanca', initialBalanceCents: 0 })
  const mercado = s.cat('Mercado')

  // Mensal desde 11/11, com a cobrança de hoje (11/12) já lançada; encerrada hoje, cobrança de hoje apagada, reativada.
  const r = s.ok('recurrences.create', bill(conta.id, mercado, { description: 'Reativada', startDate: '2026-11-11', amountCents: 1_500 }))
  s.at('2026-12-11T09:01:00')
  s.ok('recurrences.end', r.id, '2026-12-11')
  const hoje = s.read('transactions.list', { search: 'Reativada' }).rows.find((t: { recurrence: { date: string } }) => t.recurrence?.date === '2026-12-11')
  s.at('2026-12-11T09:02:00')
  s.ok('transactions.remove', hoje.id)
  s.at('2026-12-11T09:03:00')
  s.ok('recurrences.end', r.id, null)
  s.at('2026-12-11T09:04:00')
  s.read('recurrences.list')

  // fromTransaction: compra à vista com o cartão e a categoria arquivados → `cartao` e `categoria`, frase genérica.
  const card = s.ok('cards.create', { name: 'Cartão', limitCents: 0, closingDay: 11, dueDay: 20, payAccountId: conta.id, artKey: null })
  const cat = s.ok('categories.create', { name: 'Vai arquivar', kind: 'despesa', parentId: null, artKey: null })
  const compra = s.ok('transactions.create', buy(card.id, cat.id, { date: '2026-12-05', amountCents: 2_000, description: 'À vista' }))
  s.ok('cards.update', card.id, { archived: true })
  s.ok('categories.setArchived', cat.id, true)
  s.call('recurrences.fromTransaction', compra.id, true)
  // Transferência para uma conta arquivada: `destino`, respondido com a frase explicada de `destino`.
  const guardar = s.ok('transactions.create', tx(conta.id, null, { kind: 'transferencia', destAccountId: poupanca.id, date: '2026-12-06', amountCents: 3_000, description: 'Guardar' }))
  s.ok('accounts.update', poupanca.id, { archived: true })
  s.call('recurrences.fromTransaction', guardar.id, false)

  // Calendário no dia do fechamento de um cartão cuja fatura foi zerada por um estorno.
  const zerado = s.ok('cards.create', { name: 'Zerado', limitCents: 0, closingDay: 11, dueDay: 21, payAccountId: conta.id, artKey: null })
  s.ok('transactions.create', buy(zerado.id, mercado, { date: '2026-12-03', amountCents: 4_000, description: 'Compra' }))
  s.ok('transactions.create', buy(zerado.id, mercado, { kind: 'receita', date: '2026-12-04', amountCents: 4_000, description: 'Estorno total', invoiceMonth: '2026-12' }))
  s.read('calendar.get', '2026-12-01', '2026-12-31')
  s.ok('cards.invoices', zerado.id)
}
