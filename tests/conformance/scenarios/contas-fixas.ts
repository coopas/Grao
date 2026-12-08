import { expect } from 'vitest'
import { bill, buy, tx, type Scenario } from '../scenario'

export default function run(s: Scenario): void {
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000_000 })
  const poupanca = s.ok('accounts.create', { name: 'Poupança', type: 'poupanca', initialBalanceCents: 100_000 })
  const card = s.ok('cards.create', { name: 'Nubank', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
  const aluguel = s.cat('Aluguel')
  const internet = s.cat('Internet e telefone')
  const academia = s.cat('Academia')
  const assinaturas = s.cat('Assinaturas')
  const salario = s.cat('Salário', 'receita')
  const list = () => s.read('recurrences.list')

  // Em conta (automática e não), no cartão, transferência e receita; mensal dia 31, semanal, anual em 29/02, a cada 3 dias.
  const dia31 = s.ok('recurrences.create', bill(conta.id, aluguel, { description: 'Aluguel dia 31', startDate: '2026-10-31', amountCents: 150_000 }))
  const pendente = s.ok('recurrences.create', bill(conta.id, internet, { description: 'Internet', auto: false, startDate: '2026-11-15', amountCents: 9_990, notes: 'fibra' }))
  const semanal = s.ok('recurrences.create', bill(conta.id, academia, { description: 'Personal', unit: 'semana', startDate: '2026-11-24', amountCents: 5_000 }))
  const anual = s.ok('recurrences.create', bill(conta.id, assinaturas, { description: 'Anuidade', unit: 'ano', startDate: '2028-02-29', amountCents: 30_000 }))
  const tresDias = s.ok('recurrences.create', bill(conta.id, academia, { description: 'Diária', unit: 'dia', every: 3, startDate: '2026-12-01', amountCents: 1_000 }))
  const noCartao = s.ok('recurrences.create', bill(null, assinaturas, { cardId: card.id, auto: false, description: 'Streaming', startDate: '2026-11-07', amountCents: 3_990 }))
  expect(noCartao.auto).toBe(true) // no cartão é sempre automática
  const guardar = s.ok('recurrences.create', { ...bill(conta.id, null), kind: 'transferencia', destAccountId: poupanca.id, description: 'Guardar', startDate: '2026-12-05', amountCents: 30_000 })
  s.ok('recurrences.create', { ...bill(conta.id, null), kind: 'transferencia', destAccountId: poupanca.id, auto: false, description: 'Guardar à mão', startDate: '2026-12-06', amountCents: 10_000 })
  const salary = s.ok('recurrences.create', bill(conta.id, salario, { kind: 'receita', description: 'Salário', startDate: '2026-12-05', amountCents: 500_000 }))
  list()
  s.read('transactions.list', { limit: 500 })

  // Recusas de criação.
  s.refused(['nome'], 'recurrences.create', bill(conta.id, aluguel, { description: ' ' }))
  s.refused(['valor'], 'recurrences.create', bill(conta.id, aluguel, { amountCents: 0 }))
  s.refused(['frequencia'], 'recurrences.create', bill(conta.id, aluguel, { every: 100 }))
  s.refused(['frequencia'], 'recurrences.create', bill(conta.id, aluguel, { every: 0 }))
  s.refused(['inicio'], 'recurrences.create', bill(conta.id, aluguel, { startDate: '2025-12-06' }))
  s.ok('recurrences.create', bill(conta.id, aluguel, { description: 'Limite do passado', startDate: '2025-12-07', unit: 'ano' }))
  s.refused(['fim'], 'recurrences.create', bill(conta.id, aluguel, { startDate: '2026-12-10', endDate: '2026-12-09' }))
  s.refused(['conta'], 'recurrences.create', bill(null, aluguel))
  s.refused(['conta'], 'recurrences.create', bill(conta.id, aluguel, { cardId: card.id }))
  s.refused(['cartao'], 'recurrences.create', bill(null, aluguel, { cardId: 9_999 }))
  s.refused(['destino'], 'recurrences.create', bill(conta.id, aluguel, { destAccountId: poupanca.id }))
  s.refused(['categoria'], 'recurrences.create', bill(conta.id, salario))
  s.refused(['destino'], 'recurrences.create', { ...bill(conta.id, null), kind: 'transferencia', destAccountId: conta.id })
  s.refused(['cartao', 'categoria'], 'recurrences.create', { ...bill(conta.id, aluguel), kind: 'transferencia', cardId: card.id, destAccountId: poupanca.id })
  s.refused(['cartao', 'conta', 'categoria'], 'recurrences.create', bill(null, aluguel, { kind: 'receita', cardId: card.id }))
  s.refused(['nome', 'valor', 'frequencia', 'conta', 'destino', 'categoria', 'inicio', 'fim'], 'recurrences.create', {
    ...bill(null, salario), description: '', amountCents: 0, every: 0, destAccountId: conta.id, startDate: '2020-01-01', endDate: '2019-01-01'
  })

  // Valor novo a partir de uma data; `valor-data` (com e sem `valor` junto).
  s.ok('recurrences.changeAmount', dia31.id, '2027-01-01', 160_000)
  s.ok('recurrences.changeAmount', dia31.id, '2027-01-01', 165_000) // a mesma data troca o passo
  const early = s.refused(['valor-data'], 'recurrences.changeAmount', dia31.id, '2026-11-30', 170_000)
  expect(early.error).toBe('O novo valor só vale para cobranças ainda não feitas: ele pode valer a partir de 09/12/2026.')
  s.refused(['valor-data', 'valor'], 'recurrences.changeAmount', dia31.id, '2026-12-01', 0)
  s.refused(['valor'], 'recurrences.changeAmount', dia31.id, '2027-02-01', 100_000_000_000)
  s.refused(['valor-data'], 'recurrences.changeAmount', anual.id, '2028-01-01', 100)
  s.ok('recurrences.changeAmount', anual.id, '2029-02-28', 35_000)
  s.refused(['nao-encontrado'], 'recurrences.changeAmount', 9_999, '2027-01-01', 100)

  // Editar: descrição, início (só sem nada gerado), frequência, data final.
  s.ok('recurrences.update', pendente.id, { ...bill(conta.id, internet), description: 'Internet fibra', auto: false, startDate: '2026-11-15', notes: 'nova' })
  s.refused(['inicio'], 'recurrences.update', pendente.id, { ...bill(conta.id, internet), auto: false, startDate: '2026-11-16' })
  s.ok('recurrences.update', anual.id, { ...bill(conta.id, assinaturas), description: 'Anuidade', unit: 'ano', startDate: '2028-03-01' })
  s.ok('recurrences.update', tresDias.id, { ...bill(conta.id, academia), description: 'Diária', unit: 'dia', every: 2, startDate: '2026-12-01' })
  s.ok('recurrences.update', tresDias.id, { ...bill(conta.id, academia), description: 'Diária', unit: 'dia', every: 2, startDate: '2026-12-01', endDate: '2026-12-20' })
  s.refused(['fim'], 'recurrences.update', tresDias.id, { ...bill(conta.id, academia), description: 'Diária', unit: 'dia', every: 2, startDate: '2026-12-01', endDate: '2026-12-06' })
  s.refused(['nao-encontrado'], 'recurrences.update', 9_999, bill(conta.id, academia))

  // Pagar antes do dia: aceito, `cartao` e `data`; frequência com cobrança paga adiante → `frequencia-paga`.
  const settled = s.ok('recurrences.settle', pendente.id, '2027-01-15', { date: '2026-12-08', accountId: poupanca.id })
  expect(settled.recurrence).toEqual({ id: pendente.id, date: '2027-01-15' })
  const card1 = s.refused(['cartao'], 'recurrences.settle', noCartao.id, '2027-01-07', { date: '2026-12-08', accountId: conta.id })
  expect(card1.error).toBe('Recorrência no cartão entra sozinha na fatura no dia; não há o que pagar antes.')
  s.refused(['data'], 'recurrences.settle', pendente.id, '2027-01-16', { date: '2026-12-08', accountId: conta.id })
  s.refused(['data'], 'recurrences.settle', pendente.id, '2026-11-15', { date: '2026-12-08', accountId: conta.id })
  s.refused(['data'], 'recurrences.settle', pendente.id, '2027-01-15', { date: '2026-12-08', accountId: conta.id })
  s.refused(['data'], 'recurrences.settle', pendente.id, '2027-02-15', { date: '2026-12-09', accountId: conta.id })
  s.refused(['conta'], 'recurrences.settle', pendente.id, '2027-02-15', { date: '2026-12-08', accountId: 9_999 })
  s.refused(['frequencia-paga'], 'recurrences.update', pendente.id, { ...bill(conta.id, internet), description: 'Internet fibra', auto: false, startDate: '2026-11-15', unit: 'semana' })
  list()

  // "Repetir todo mês" a partir de um lançamento.
  const manual = s.ok('transactions.create', tx(conta.id, internet, { date: '2026-12-02', amountCents: 4_990, description: '' }))
  s.ok('recurrences.fromTransaction', manual.id, false)
  const again = s.refused(['frequencia'], 'recurrences.fromTransaction', manual.id, true)
  expect(again.error).toBe('Este lançamento já se repete: ele já faz parte de uma recorrência.')
  const futuro = s.ok('transactions.create', tx(conta.id, null, { kind: 'transferencia', destAccountId: poupanca.id, date: '2027-01-03', amountCents: 2_000, description: '' }))
  s.ok('recurrences.fromTransaction', futuro.id, true)
  const invoices = s.ok('cards.invoices', card.id)
  const payment = s.ok('cards.pay', { cardId: card.id, invoiceId: invoices[0].id, accountId: conta.id, amountCents: 1_000, date: '2026-12-08' })
  s.refused(['destino'], 'recurrences.fromTransaction', payment.id, true)
  const parcel = s.ok('transactions.create', buy(card.id, assinaturas, { amountCents: 6_000, installments: 2 }))
  s.refused(['cartao'], 'recurrences.fromTransaction', parcel.id, true)
  s.ok('recurrences.fromTransaction', s.ok('transactions.create', buy(card.id, assinaturas, { amountCents: 2_990, description: 'App' })).id, false)
  s.refused(['nao-encontrado'], 'recurrences.fromTransaction', 9_999, true)
  list()

  // Mudar o dia ou onde cobra (recurrences.move), cada ramo.
  const dia5 = s.ok('recurrences.create', bill(conta.id, internet, { description: 'Celular', startDate: '2026-11-05', amountCents: 5_990 }))
  const moveTo = (day: string, over: Record<string, unknown> = {}) => ({
    lastDate: '2026-12-07', input: { ...bill(conta.id, internet), description: 'Celular', startDate: day, amountCents: 5_990, endDate: '2030-01-01' }, steps: [], ...over
  })
  s.ok('recurrences.move', dia5.id, moveTo('2026-12-20')) // dia que ainda vem neste mês
  const moved = s.refused(['encerrada'], 'recurrences.move', dia5.id, moveTo('2026-12-20')) // segundo envio
  expect(moved.error).toBe('Esta conta fixa já foi encerrada nessa data, e nada foi mudado agora. Feche e abra de novo para ver como ela está.')
  const dia5b = s.ok('recurrences.create', bill(conta.id, internet, { description: 'Celular 2', startDate: '2026-11-05', amountCents: 5_990 }))
  s.ok('recurrences.move', dia5b.id, moveTo('2027-01-03')) // dia que já passou, sem cobrar o mês
  const dia5c = s.ok('recurrences.create', bill(conta.id, internet, { description: 'Celular 3', startDate: '2026-11-05', amountCents: 5_990 }))
  s.ok('recurrences.move', dia5c.id, moveTo('2026-12-03')) // dia que já passou, cobrando o mês
  const comFim = s.ok('recurrences.create', bill(conta.id, internet, { description: 'Com fim', startDate: '2026-11-05', endDate: '2027-06-30', amountCents: 5_990 }))
  s.ok('recurrences.changeAmount', comFim.id, '2027-03-01', 6_990)
  s.ok('recurrences.move', comFim.id, moveTo('2026-12-20', { steps: [{ fromDate: '2027-03-01', amountCents: 6_990 }, { fromDate: '2027-05-01', amountCents: 7_990 }] }))
  const semanal2 = s.ok('recurrences.create', bill(conta.id, academia, { description: 'Semanal', unit: 'semana', startDate: '2026-11-03', amountCents: 2_000 }))
  s.ok('recurrences.move', semanal2.id, { lastDate: '2026-12-08', input: { ...bill(conta.id, academia), description: 'Agora mensal', startDate: '2026-12-15', amountCents: 8_000 }, steps: [] })
  const contaParaCartao = s.ok('recurrences.create', bill(conta.id, assinaturas, { description: 'Música', startDate: '2026-11-05', amountCents: 2_190 }))
  s.ok('recurrences.move', contaParaCartao.id, { lastDate: '2026-12-07', input: { ...bill(null, assinaturas), cardId: card.id, auto: false, description: 'Música', startDate: '2026-12-15', amountCents: 2_190 }, steps: [] })
  s.ok('recurrences.move', noCartao.id, { lastDate: '2026-12-07', input: { ...bill(conta.id, assinaturas), auto: false, description: 'Streaming em conta', startDate: '2026-12-09', amountCents: 3_990 }, steps: [] })
  const tryMove = s.ok('recurrences.create', bill(conta.id, internet, { description: 'Recusas', startDate: '2026-11-05', amountCents: 5_990 }))
  s.refused(['fim'], 'recurrences.move', tryMove.id, moveTo('2026-12-20', { lastDate: '2026-12-01' }))
  s.refused(['nome'], 'recurrences.move', tryMove.id, moveTo('2026-12-20', { input: { ...bill(conta.id, internet), description: ' ', startDate: '2026-12-20' } }))
  s.refused(['valor-data'], 'recurrences.move', tryMove.id, moveTo('2026-12-20', { steps: [{ fromDate: '2026-12-10', amountCents: 100 }] }))
  s.refused(['conta'], 'recurrences.move', tryMove.id, moveTo('2026-12-20', { input: { ...bill(9_999, internet), startDate: '2026-12-20' } }))
  s.refused(['nao-encontrado'], 'recurrences.move', 9_999, moveTo('2026-12-20'))
  list()
  // Excluir com e sem os pendentes; desfazer duas vezes.
  const removal = s.ok('recurrences.remove', pendente.id, true)
  s.ok('recurrences.restore', removal)
  s.ok('recurrences.restore', removal)
  const kept = s.ok('recurrences.remove', salary.id, false)
  s.ok('recurrences.create', bill(conta.id, internet, { description: 'Depois de excluir', startDate: '2026-12-08' })) // o id excluído nunca volta a outra
  s.ok('recurrences.restore', kept)
  s.ok('recurrences.restore', kept)
  s.refused(['nao-encontrado'], 'recurrences.remove', 9_999, false)
  list()

  // Arquivar a conta e o cartão de uma conta fixa; desarquivar no dia da cobrança.
  const naPoupanca = s.ok('recurrences.create', bill(poupanca.id, academia, { description: 'Na poupança', startDate: '2026-12-10', amountCents: 1_500 }))
  const cartao2 = s.ok('cards.create', { name: 'Inter', limitCents: 100_000, closingDay: 25, dueDay: 5, payAccountId: null, artKey: null })
  const noCartao2 = s.ok('recurrences.create', bill(null, assinaturas, { cardId: cartao2.id, description: 'No Inter', startDate: '2026-12-08', amountCents: 1_990 }))
  s.at('2026-12-09')
  s.ok('accounts.update', poupanca.id, { archived: true })
  s.ok('cards.update', cartao2.id, { archived: true })
  list()
  s.at('2026-12-10')
  list()
  // Pausar no meio do mês e retomar; encerrar com pendente em aberto e reativar.
  s.at('2026-12-15')
  s.ok('recurrences.setPaused', semanal.id, true)
  s.ok('recurrences.setPaused', semanal.id, true)
  s.ok('recurrences.end', pendente.id, '2026-12-20')
  s.refused(['fim'], 'recurrences.end', pendente.id, '2026-12-13')
  s.refused(['fim'], 'recurrences.end', anual.id, '2027-01-01')
  list()
  s.at('2027-01-08')
  s.ok('cards.update', cartao2.id, { archived: false })
  s.at('2027-01-10')
  s.ok('accounts.update', poupanca.id, { archived: false })
  list()
  s.read('transactions.list', { limit: 500 })
  list()
  s.ok('recurrences.setPaused', semanal.id, false)
  s.ok('recurrences.setPaused', semanal.id, false)
  s.at('2027-01-20')
  list()
  s.ok('recurrences.end', pendente.id, null)
  s.ok('recurrences.end', guardar.id, '2027-01-19')
  s.ok('recurrences.end', guardar.id, null)
  s.refused(['nao-encontrado'], 'recurrences.end', 9_999, null)
  s.refused(['nao-encontrado'], 'recurrences.setPaused', 9_999, true)
  list()
  s.read('transactions.list', { limit: 500 })

  // Mês curto: a antiga (dia 31) fica com fevereiro (28/02) e a nova começa em março.
  s.at('2027-02-15')
  s.ok('recurrences.move', dia31.id, { lastDate: '2027-02-28', input: { ...bill(conta.id, aluguel), description: 'Aluguel dia 10', startDate: '2027-03-10', amountCents: 165_000 }, steps: [] })
  list()
  s.at('2027-03-12')
  list()
  s.read('transactions.list', { categoryId: aluguel, limit: 500 })

  expect([naPoupanca.id, noCartao2.id].every(Number.isInteger)).toBe(true)
}
