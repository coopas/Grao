import { bill, tx, type Scenario } from '../scenario'

/**
 * Uma conta com saldo inicial REAL (sem CHECK nessa coluna, posto por um passo `sql`): a geração das cobranças roda
 * mesmo assim. Depois do saldo REAL, só `transactions.list` e escritas: nunca `accounts.list` nem outro canal que
 * leia saldos (o Rust recusa essa lista de propósito).
 */
export default function run(s: Scenario): void {
  s.at('2026-12-14T09:05:00')
  const mercado = s.cat('Mercado')
  const real = s.ok('accounts.create', { name: 'Saldo real', type: 'corrente', initialBalanceCents: 0 })
  s.ok('recurrences.create', bill(real.id, mercado, { description: 'Na conta real', unit: 'dia', startDate: '2026-12-15', amountCents: 150 }))
  s.sql(`UPDATE accounts SET initial_balance_cents = 1000.5 WHERE id = ${real.id}`)
  s.at('2026-12-16T09:00:00')
  s.read('transactions.list', { accountId: real.id })
  s.ok('transactions.create', tx(real.id, mercado, { date: '2026-12-16', amountCents: 99, description: 'Na conta real, à mão' }))
  s.at('2026-12-17T09:00:00')
  s.read('transactions.list', { accountId: real.id })
}
