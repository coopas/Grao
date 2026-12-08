import { expect } from 'vitest'
import { bill, type Scenario } from '../scenario'

/** Cobranças das contas fixas ao ler, com o relógio indo e voltando. */
export default function run(s: Scenario): void {
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000_000 })
  const card = s.ok('cards.create', { name: 'Nubank', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
  const aluguel = s.cat('Aluguel')
  const internet = s.cat('Internet e telefone')
  const assinaturas = s.cat('Assinaturas')
  const auto = s.ok('recurrences.create', bill(conta.id, aluguel, { description: 'Aluguel', startDate: '2026-12-05', amountCents: 150_000 }))
  const pend = s.ok('recurrences.create', bill(conta.id, internet, { description: 'Internet', startDate: '2026-12-05', auto: false, amountCents: 9_990 }))
  const noCartao = s.ok('recurrences.create', bill(null, assinaturas, { cardId: card.id, description: 'Streaming', startDate: '2026-12-05', amountCents: 3_990 }))
  const semanal = s.ok('recurrences.create', bill(conta.id, internet, { description: 'Semanal', unit: 'semana', startDate: '2026-12-08', amountCents: 1_000 }))
  const charges = (id: number) =>
    (s.read('transactions.list', { limit: 500 }).rows as { recurrence: { id: number; date: string } | null }[]).filter((t) => t.recurrence?.id === id).length

  // A mesma leitura duas vezes no mesmo dia (e várias vezes ao abrir): a segunda não grava nada.
  s.read('accounts.list')
  s.read('accounts.list')
  s.at('2026-12-08T23:59:59')
  s.read('dashboard.get', 'mes', '2026-12-08')
  s.read('recurrences.list')

  // Virada do dia: a leitura gera o dia novo uma vez.
  s.at('2026-12-15T00:00:00')
  s.read('transactions.list')
  s.at('2026-12-15T08:00:00')
  s.read('transactions.list')
  s.read('calendar.get', '2026-12-01', '2026-12-31')

  // Relógio pulando três meses: exatamente as cobranças de janeiro, fevereiro e março.
  s.at('2027-03-10')
  s.read('recurrences.list')
  expect([charges(auto.id), charges(pend.id), charges(noCartao.id)]).toEqual([4, 4, 4])
  s.read('cards.list')
  s.ok('cards.invoices', card.id)
  s.read('dashboard.get', 'mes', '2027-03-10')
  s.read('accounts.list')

  // Relógio voltando: nada duplica; as recorrências pedem atenção, com o motivo.
  s.at('2027-01-05')
  const back = s.read('recurrences.list') as { id: number; attention: boolean; pausedReason: string | null; state: string }[]
  expect(back.every((r) => r.attention && r.state === 'pausada')).toBe(true)
  expect(back[0].pausedReason).toBe('O relógio do computador voltou no tempo. As cobranças ficam em espera até a data voltar ao normal.')
  s.read('transactions.list', { limit: 500 })
  s.read('dashboard.get', 'mes', '2027-01-05')
  s.read('calendar.get', '2027-01-01', '2027-01-31')
  expect(charges(auto.id)).toBe(4)
  // Pausar, encerrar e mudar o valor continuam funcionando numa que pede atenção.
  s.ok('recurrences.setPaused', semanal.id, true)
  s.ok('recurrences.setPaused', semanal.id, false)
  s.refused(['valor-data'], 'recurrences.changeAmount', auto.id, '2027-02-01', 160_000)
  s.ok('recurrences.changeAmount', auto.id, '2027-04-01', 160_000)

  // Reparo: volta a cobrar de hoje em diante, sem o período desconhecido; sem precisar → `reparo`.
  s.ok('recurrences.repair', auto.id)
  const again = s.refused(['reparo'], 'recurrences.repair', auto.id)
  expect(again.error).toBe('Confira os dados: esta recorrência não precisa de reparo.')
  s.refused(['nao-encontrado'], 'recurrences.repair', 9_999)
  s.read('recurrences.list')

  // O tempo alcança o cursor das outras: o estado some sozinho, sem duplicar.
  s.at('2027-03-11')
  s.read('recurrences.list')
  s.at('2027-04-06')
  s.read('transactions.list', { limit: 500 })
  expect(charges(pend.id)).toBe(5)

  // Cursor estragado por fora (arquivo mexido): fica parado, pede atenção, pausar funciona, o reparo tira.
  s.sql(`PRAGMA ignore_check_constraints = ON; UPDATE recurrences SET generated_through = 'lixo' WHERE id = ${pend.id}; PRAGMA ignore_check_constraints = OFF`)
  s.read('recurrences.list')
  s.read('dashboard.get', 'mes', '2027-04-06')
  s.ok('recurrences.setPaused', pend.id, true)
  s.ok('recurrences.setPaused', pend.id, false)
  s.refused(['valor-data'], 'recurrences.changeAmount', pend.id, '2026-12-01', 100) // cursor inválido: a primeira data aceita é o início
  s.ok('recurrences.changeAmount', pend.id, '2026-12-06', 9_990)
  s.ok('recurrences.end', pend.id, '2027-12-31')
  s.ok('recurrences.repair', pend.id)
  s.sql(`PRAGMA ignore_check_constraints = ON; UPDATE recurrences SET generated_through = '2027-02-30' WHERE id = ${noCartao.id}; PRAGMA ignore_check_constraints = OFF`)
  s.read('recurrences.list')
  s.ok('recurrences.repair', noCartao.id)
  s.sql(`PRAGMA ignore_check_constraints = ON; UPDATE recurrences SET generated_through = 20270101 WHERE id = ${semanal.id}; PRAGMA ignore_check_constraints = OFF`)
  s.read('recurrences.list')
  s.read('transactions.list', { limit: 500 })
  s.ok('recurrences.repair', semanal.id)
  s.read('recurrences.list')

  // Pausada não cobra; retomada cobra a partir do dia da retomada.
  s.ok('recurrences.setPaused', auto.id, true)
  s.at('2027-06-05')
  s.read('accounts.list')
  s.ok('recurrences.setPaused', auto.id, false)
  s.read('recurrences.list')
  s.at('2027-06-06')
  s.read('accounts.list')
  s.read('transactions.list', { limit: 500 })
}
