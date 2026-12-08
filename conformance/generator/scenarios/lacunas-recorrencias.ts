import { bill, type Scenario } from '../scenario'

/**
 * Lacunas das contas fixas: cobrança no cartão no dia do fechamento e no seguinte; pausada que volta pausada no
 * desfazer; reativar quando a última cobrança é hoje; geração com falha (gatilho) no cursor e numa linha do meio.
 */
export default function run(s: Scenario): void {
  s.at('2026-12-08T09:00:00')
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000_000 })
  const card = s.ok('cards.create', { name: 'Cartão', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
  const mercado = s.cat('Mercado')

  // No cartão: a cobrança da véspera do fechamento fica na fatura que fecha; a do dia do fechamento e a do seguinte
  // vão para a próxima.
  s.ok('recurrences.create', bill(null, mercado, { cardId: card.id, description: 'Véspera do fechamento', startDate: '2026-12-09', amountCents: 909 }))
  s.ok('recurrences.create', bill(null, mercado, { cardId: card.id, description: 'No fechamento', startDate: '2026-12-10', amountCents: 1_010 }))
  s.ok('recurrences.create', bill(null, mercado, { cardId: card.id, description: 'Depois do fechamento', startDate: '2026-12-11', amountCents: 1_111 }))
  s.at('2026-12-11T09:00:00')
  s.read('transactions.list', { cardId: card.id })
  s.ok('cards.invoices', card.id)

  // Pausada, excluída e desfeita: volta pausada.
  const pausada = s.ok('recurrences.create', bill(conta.id, mercado, { description: 'Pausada', startDate: '2026-12-20' }))
  s.ok('recurrences.setPaused', pausada.id, true)
  const fora = s.ok('recurrences.remove', pausada.id, false)
  s.ok('recurrences.restore', fora)
  s.read('recurrences.list')

  // Encerrada com a última cobrança hoje e reativada no mesmo dia.
  const hoje = s.ok('recurrences.create', bill(conta.id, mercado, { description: 'Termina hoje', startDate: '2026-11-11', amountCents: 300 }))
  s.ok('recurrences.end', hoje.id, '2026-12-11')
  s.ok('recurrences.end', hoje.id, null)
  s.read('recurrences.list')

  // Geração com falha: um gatilho recusa o cursor de uma conta fixa e outro recusa uma linha do meio de outra.
  const cursor = s.ok('recurrences.create', bill(conta.id, mercado, { description: 'Falha no cursor', unit: 'dia', startDate: '2026-12-12', amountCents: 200 }))
  const meio = s.ok('recurrences.create', bill(conta.id, mercado, { description: 'Falha no meio', unit: 'dia', startDate: '2026-12-12', amountCents: 250 }))
  const boa = s.ok('recurrences.create', bill(conta.id, mercado, { description: 'Sem falha', unit: 'dia', startDate: '2026-12-12', amountCents: 275 }))
  s.sql(`CREATE TRIGGER falha_cursor BEFORE UPDATE OF generated_through ON recurrences WHEN NEW.id = ${cursor.id}
    BEGIN SELECT RAISE(ABORT, 'falha no cursor'); END;
    CREATE TRIGGER falha_meio BEFORE INSERT ON transactions WHEN NEW.recurrence_id = ${meio.id} AND NEW.recurrence_date = '2026-12-13'
    BEGIN SELECT RAISE(ABORT, 'falha no meio'); END;`)
  s.at('2026-12-14T09:00:00')
  s.read('recurrences.list')
  s.read('transactions.list', { search: 'Falha', limit: 500 })
  s.sql('DROP TRIGGER falha_cursor; DROP TRIGGER falha_meio;')
  s.at('2026-12-14T09:05:00')
  s.read('transactions.list', { search: 'Falha', limit: 500 })
  void boa
}
