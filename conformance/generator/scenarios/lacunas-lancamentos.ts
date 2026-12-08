import { bill, buy, tx, type Scenario } from '../scenario'

/**
 * Lacunas achadas nas revisões do Rust (lançamentos e cartão): cada bloco prende um comportamento que nenhum
 * outro roteiro prendia. Resultados gravados como o TypeScript dá (sem conferência aqui: `call` grava qualquer desfecho).
 */
export default function run(s: Scenario): void {
  s.at('2026-12-08T09:00:00')
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000_000 })
  const card = s.ok('cards.create', { name: 'Cartão', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
  const mercado = s.cat('Mercado')
  const lazer = s.cat('Academia')

  // Dois pagamentos na mesma fatura com a ordem dos ids contrária à das datas, e um estorno no meio.
  s.ok('transactions.create', buy(card.id, mercado, { date: '2026-11-20', amountCents: 9_000, description: 'Compra de novembro' }))
  const faturas = s.ok('cards.invoices', card.id)
  const dez = faturas.find((f: { closeMonth: string }) => f.closeMonth === '2026-12')
  s.ok('cards.pay', { cardId: card.id, invoiceId: dez.id, accountId: conta.id, amountCents: 2_000, date: '2026-12-08' })
  s.ok('cards.pay', { cardId: card.id, invoiceId: dez.id, accountId: conta.id, amountCents: 3_000, date: '2026-12-02' })
  s.ok('transactions.create', buy(card.id, mercado, { kind: 'receita', date: '2026-12-05', amountCents: 500, invoiceMonth: '2026-12', description: 'Estorno' }))
  s.ok('cards.invoices', card.id)
  s.call('cards.previewPayment', card.id, 1_000, '2026-12-02')
  s.read('calendar.get', '2026-12-01', '2026-12-31')
  s.read('dashboard.get', 'mes', '2026-12-08')

  // A lista de um cartão traz o pagamento da fatura dele (dest_card_id).
  s.read('transactions.list', { cardId: card.id })
  // Filtro de datas fora do intervalo dos lançamentos (vale isISODate, não o limite de data de lançamento).
  s.read('transactions.list', { from: '1800-01-01', to: '3001-01-01' })

  // Desfazer de uma linha ligada cuja ocorrência foi ocupada por outra linha depois: volta sem recorrência.
  const r = s.ok('recurrences.create', bill(conta.id, lazer, { description: 'Pendente', auto: false, startDate: '2026-12-01', amountCents: 4_000 }))
  const ligada = s.read('transactions.list', { search: 'Pendente' }).rows[0]
  const tirada = s.ok('transactions.remove', ligada.id)
  s.ok('transactions.restore', tirada)
  s.call('transactions.restore', { ...tirada, id: tirada.id + 500, description: 'Outra cópia' })

  // Desfazer com descrição sem aparar (duas vezes: a segunda reconhece a linha que voltou).
  const pao = s.ok('transactions.create', tx(conta.id, mercado, { date: '2026-12-03', amountCents: 700, description: 'Pão' }))
  const paoFora = s.ok('transactions.remove', pao.id)
  s.call('transactions.restore', { ...paoFora, description: 'Pão ' })
  s.call('transactions.restore', { ...paoFora, description: 'Pão ' })
  const doces = s.ok('transactions.create', tx(conta.id, mercado, { date: '2026-12-03', amountCents: 800, description: 'Doces' }))
  const docesFora = s.ok('transactions.remove', doces.id)
  s.call('transactions.restoreMany', [{ ...docesFora, description: ' Doces  ' }])
  s.call('transactions.restoreMany', [{ ...docesFora, description: ' Doces  ' }])

  // Apagar a última compra, lançar uma igual (o SQLite dá o mesmo id) e movê-la de fatura, desfazer duas vezes.
  const ultima = s.ok('transactions.create', buy(card.id, mercado, { date: '2026-12-15', amountCents: 1_234, description: 'Igual' }))
  const ultimaFora = s.ok('transactions.remove', ultima.id)
  const igual = s.ok('transactions.create', buy(card.id, mercado, { date: '2026-12-15', amountCents: 1_234, description: 'Igual' }))
  s.ok('transactions.move', igual.id, 1)
  s.call('transactions.restore', ultimaFora)
  s.call('transactions.restore', ultimaFora)

  // restoreMany com duas linhas pedindo o mesmo id livre: a segunda ganha id novo.
  const dup = s.ok('transactions.create', tx(conta.id, mercado, { date: '2026-12-04', amountCents: 900, description: 'Primeira' }))
  const dupFora = s.ok('transactions.remove', dup.id)
  s.call('transactions.restoreMany', [dupFora, { ...dupFora, description: 'Segunda com o mesmo id', amountCents: 901 }])

  // Calendário com duas linhas na mesma data (ordem por data e id).
  s.ok('transactions.create', tx(conta.id, mercado, { status: 'pendente', date: '2026-12-22', amountCents: 5_000, description: 'Mesmo dia, maior' }))
  s.ok('transactions.create', tx(conta.id, mercado, { status: 'pendente', date: '2026-12-22', amountCents: 100, description: 'Mesmo dia, menor' }))
  s.read('calendar.get', '2026-12-20', '2026-12-24')

  void r
}
