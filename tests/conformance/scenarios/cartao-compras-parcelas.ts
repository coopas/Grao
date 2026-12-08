import { expect } from 'vitest'
import { buy, type Scenario } from '../scenario'

export default function run(s: Scenario): void {
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000_000 })
  const mercado = s.cat('Mercado')
  const roupas = s.cat('Roupas')
  const card = (name: string, closingDay: number, dueDay: number) =>
    s.ok('cards.create', { name, limitCents: 500_000, closingDay, dueDay, payAccountId: conta.id, artKey: 'contas/corrente' })
  // Fechamento 10, 28, 29, 30 e 31; vencimento depois e antes do fechamento.
  const c10 = card('Dez', 10, 20)
  const c28 = card('Vinte e oito', 28, 5)
  const c29 = card('Vinte e nove', 29, 30)
  const c30 = card('Trinta', 30, 10)
  const c31 = card('Trinta e um', 31, 31)
  const c31b = card('Trinta e um, vence 1', 31, 1)
  s.refused(['fechamento', 'vencimento'], 'cards.create', { name: 'Ruim', limitCents: 0, closingDay: 0, dueDay: 32, payAccountId: null, artKey: null })
  s.refused(['nome', 'limite', 'conta', 'arte'], 'cards.create', { name: ' ', limitCents: -1, closingDay: 1, dueDay: 2, payAccountId: 9_999, artKey: 'contas/nada' })
  s.refused(['limite'], 'cards.create', { name: 'Grande', limitCents: 100_000_000_000, closingDay: 1, dueDay: 2, payAccountId: null, artKey: null })
  s.ok('cards.create', { name: 'Sem conta', limitCents: 0, closingDay: 1, dueDay: 1 })

  // Fatura de cada dia: véspera, dia e dia seguinte do fechamento, em meses curtos e na virada do ano.
  for (const c of [c10, c28, c29, c30, c31, c31b]) {
    for (const date of [
      '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01',
      '2027-02-27', '2027-02-28', '2027-03-01', '2028-02-28', '2028-02-29', '2027-04-29', '2027-04-30'
    ]) s.ok('cards.choices', c.id, date)
  }
  s.refused(['nao-encontrado'], 'cards.choices', 9_999, '2026-12-10')

  for (const [c, dates] of [
    [c10, ['2026-12-09', '2026-12-10', '2026-12-11']],
    [c28, ['2026-12-27', '2026-12-28', '2026-12-29', '2027-02-27', '2027-02-28']],
    [c29, ['2027-02-28', '2027-03-01', '2026-12-29']],
    [c30, ['2026-12-29', '2026-12-30', '2027-02-28', '2027-03-01']],
    [c31, ['2026-12-30', '2026-12-31', '2027-01-01', '2027-02-28', '2027-04-30']],
    [c31b, ['2026-12-31', '2027-01-30']]
  ] as const) {
    for (const date of dates) s.ok('transactions.create', buy(c.id, mercado, { date, amountCents: 1_000, description: `Compra ${date}` }))
  }
  s.ok('cards.invoices', c31.id)
  s.ok('cards.invoices', c28.id)

  // Fatura escolhida: anterior, seguinte, fora.
  const prev = s.ok('transactions.create', buy(c10.id, mercado, { date: '2026-12-15', amountCents: 2_000, invoiceMonth: '2026-12', description: 'Na anterior' }))
  const next = s.ok('transactions.create', buy(c10.id, mercado, { date: '2026-12-15', amountCents: 2_000, invoiceMonth: '2027-02', description: 'Na seguinte' }))
  s.ok('transactions.create', buy(c10.id, mercado, { date: '2026-12-15', amountCents: 2_000, invoiceMonth: '2027-01', description: 'Na da regra' }))
  s.ok('transactions.create', buy(c10.id, mercado, { date: '2026-12-15', amountCents: 2_000, invoiceMonth: null, description: 'Regra por null' }))
  s.refused(['fatura'], 'transactions.create', buy(c10.id, mercado, { date: '2026-12-15', invoiceMonth: '2027-03' }))
  s.refused(['fatura'], 'transactions.create', buy(c10.id, mercado, { date: '2026-12-15', invoiceMonth: '2026-11' }))
  expect(prev.invoiceMoved).toBe(true)
  expect(next.invoiceMoved).toBe(true)

  // Parcelas: 2, 3, 7 e 24, com valor que não divide; sobra na primeira; 31/01 em 3.
  const p3 = s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-12', amountCents: 10_000, installments: 3, description: 'Casaco', tags: ['inverno'] }))
  s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-12', amountCents: 3, installments: 2, description: 'Um centavo a mais que 2' }))
  s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-12', amountCents: 8, installments: 7, description: 'Um centavo a mais que 7' }))
  s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-12', amountCents: 7, installments: 7, description: 'Um centavo por parcela' }))
  s.ok('transactions.create', buy(c30.id, roupas, { date: '2027-01-31', amountCents: 10_000, installments: 3, description: 'Comprada em 31/01' }))
  s.ok('transactions.create', buy(c28.id, roupas, { date: '2027-01-31', amountCents: 10_001, installments: 3, invoiceMonth: '2027-03', description: 'Movida na criação' }))
  s.refused(['data'], 'transactions.create', buy(c10.id, roupas, { date: '2999-06-01', amountCents: 10_000, installments: 12 }))
  s.read('transactions.list', { cardId: c10.id, limit: 500 })
  s.ok('cards.invoices', c10.id)
  s.ok('cards.invoices', c31.id)

  // "Esta e as próximas", excluir do meio e desfazer.
  const group = p3.installment.group
  const rows = s.read('transactions.list', { cardId: c10.id, search: 'Casaco' }).rows.sort((a: { installment: { number: number } }, b: { installment: { number: number } }) => a.installment.number - b.installment.number)
  s.ok('transactions.updateGroup', rows[1].id, { ...buy(c10.id, mercado), date: rows[1].date, amountCents: 4_000, description: 'Casaco novo', notes: 'trocado', tags: ['inverno', 'troca'] })
  s.refused(['parcelas'], 'transactions.updateGroup', rows[1].id, { ...buy(c10.id, mercado), date: '2027-03-01', amountCents: 4_000 })
  s.refused(['parcelas'], 'transactions.updateGroup', prev.id, { ...buy(c10.id, mercado), date: prev.date })
  s.refused(['parcelas'], 'transactions.update', rows[0].id, { ...buy(c28.id, mercado), date: rows[0].date })
  s.ok('transactions.update', rows[0].id, { ...buy(c10.id, roupas), date: '2026-12-13', amountCents: 3_500, description: 'Só a primeira' })
  const removed = s.ok('transactions.removeGroup', rows[1].id)
  expect(removed.map((t: { installment: { group: number } }) => t.installment.group)).toEqual([group, group])
  s.ok('transactions.create', buy(c10.id, mercado, { date: '2026-12-14', amountCents: 500, description: 'Ocupa um id' }))
  s.ok('transactions.restoreMany', removed)
  s.ok('transactions.restoreMany', removed) // de novo: as que voltaram com o mesmo id não duplicam
  s.refused(['parcelas'], 'transactions.removeGroup', prev.id)
  s.refused(['parcelas'], 'transactions.restoreMany', [removed[0], { ...removed[1], installment: { ...removed[1].installment, count: 4 } }])
  s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-20', amountCents: 600, installments: 2, description: 'Grupo novo depois de apagar' }))
  s.sql("UPDATE settings SET value = '3' WHERE key = 'interno.proximoGrupoParcelas'") // contador atrás (backup antigo, chave mexida)
  s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-21', amountCents: 600, installments: 2, description: 'Grupo com o contador atrás' }))
  s.sql("DELETE FROM settings WHERE key = 'interno.proximoGrupoParcelas'") // sem a chave: depois de todo grupo e de todo id
  s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-21', amountCents: 600, installments: 2, description: 'Grupo sem a chave' }))

  // Mover compra e grupo: -1 e 1, voltar à regra; fora das vizinhas recusa.
  const avista = s.ok('transactions.create', buy(c10.id, mercado, { date: '2026-12-09', amountCents: 7_000, description: 'Tênis' }))
  s.ok('transactions.move', avista.id, 1) // seguinte: movida
  s.refused(['fatura'], 'transactions.move', avista.id, 1) // duas para a frente: fora das vizinhas da regra
  s.ok('transactions.move', avista.id, -1) // volta à regra: deixa de ser movida
  s.ok('transactions.move', avista.id, -1) // anterior
  s.refused(['fatura'], 'transactions.move', avista.id, -1)
  s.ok('transactions.move', avista.id, 1)
  const grp = s.read('transactions.list', { cardId: c10.id, search: 'Grupo novo depois de apagar' }).rows[0]
  s.ok('transactions.move', grp.id, 1)
  s.ok('transactions.move', grp.id, -1)
  s.ok('transactions.move', grp.id, -1)
  s.refused(['fatura'], 'transactions.move', grp.id, -1)
  const onAccount = s.ok('transactions.create', { ...buy(c10.id, mercado), accountId: conta.id, cardId: null, description: 'Em conta' })
  s.refused(['fatura'], 'transactions.move', onAccount.id, 1)
  s.refused(['nao-encontrado'], 'transactions.move', 9_999, 1)
  // Editar a data de uma compra movida volta à regra; mudar só a descrição mantém a fatura.
  s.ok('transactions.update', next.id, { ...buy(c10.id, mercado), date: '2026-12-15', amountCents: 2_000, description: 'Na seguinte, renomeada' })
  s.ok('transactions.update', next.id, { ...buy(c10.id, mercado), date: '2026-12-16', amountCents: 2_000, description: 'Na seguinte, outra data' })
  s.ok('transactions.update', prev.id, { ...buy(c28.id, mercado), date: '2026-12-15', amountCents: 2_000, description: 'Trocou de cartão' })

  // Trocar o fechamento com a fatura aberta: relógio antes e depois do fechamento novo.
  const cx = card('Troca', 20, 28)
  s.ok('transactions.create', buy(cx.id, mercado, { date: '2026-12-05', amountCents: 1_500, description: 'Antes' }))
  s.ok('transactions.create', buy(cx.id, mercado, { date: '2026-12-12', amountCents: 2_500, description: 'Meio' }))
  s.ok('transactions.create', buy(cx.id, mercado, { date: '2026-12-25', amountCents: 3_500, description: 'Depois' }))
  s.ok('transactions.create', buy(cx.id, mercado, { date: '2027-01-15', amountCents: 4_500, installments: 2, description: 'Parcelada' }))
  s.ok('cards.invoices', cx.id)
  s.ok('cards.update', cx.id, { closingDay: 15 }) // hoje 08/12: o fechamento novo (15/12) ainda vem
  s.ok('cards.invoices', cx.id)
  s.at('2026-12-09')
  s.ok('cards.update', cx.id, { closingDay: 5, dueDay: 20 }) // o novo (05/12) já passou: a aberta guarda o fechamento dela, o vencimento muda
  s.ok('cards.invoices', cx.id)
  s.at('2026-12-15')
  s.ok('cards.update', cx.id, { closingDay: 12, dueDay: 22 }) // dezembro já fechou e não muda
  s.ok('cards.invoices', cx.id)
  s.ok('cards.update', cx.id, { dueDay: 5 })
  s.ok('cards.invoices', cx.id)
  s.ok('cards.update', cx.id, { closingDay: 31, dueDay: 31, name: 'Troca 31', limitCents: 0, payAccountId: null, artKey: 'contas/investimento' })
  s.ok('cards.invoices', cx.id)
  s.read('transactions.list', { cardId: cx.id })
  s.refused(['fechamento'], 'cards.update', cx.id, { closingDay: 32 })
  s.refused(['nao-encontrado'], 'cards.update', 9_999, { name: 'x' })
  s.refused(['nao-encontrado'], 'cards.invoices', 9_999)
  s.read('cards.list')

  // 24 parcelas (no fim: as 24 linhas pesam em todo retrato seguinte); apagar o grupo inteiro e desfazer.
  const p24 = s.ok('transactions.create', buy(c31.id, roupas, { date: '2026-12-31', amountCents: 99_999, installments: 24, description: 'Geladeira' }))
  s.ok('cards.invoices', c31.id)
  const whole = s.ok('transactions.removeGroup', p24.id)
  s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-20', amountCents: 600, installments: 2, description: 'Grupo novo depois de apagar o de 24' }))
  s.ok('transactions.restoreMany', whole)
  s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-20', amountCents: 600, installments: 2, description: 'Grupo novo depois de desfazer' }))

  // Desfazer um grupo depois que o contador de grupos ficou para trás, e depois que a chave sumiu: o contador
  // volta para depois do grupo restaurado (e a compra seguinte nunca reaproveita o número).
  const low = s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-21', amountCents: 900, installments: 3, description: 'Desfeito com o contador atrás' }))
  const lowRows = s.ok('transactions.removeGroup', low.id)
  s.sql("UPDATE settings SET value = '2' WHERE key = 'interno.proximoGrupoParcelas'")
  s.ok('transactions.restoreMany', lowRows)
  s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-21', amountCents: 900, installments: 2, description: 'Depois do contador atrás' }))
  const gone = s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-21', amountCents: 900, installments: 3, description: 'Desfeito sem a chave' }))
  const goneRows = s.ok('transactions.removeGroup', gone.id)
  s.sql("DELETE FROM settings WHERE key = 'interno.proximoGrupoParcelas'")
  s.ok('transactions.restoreMany', goneRows)
  s.ok('transactions.create', buy(c10.id, roupas, { date: '2026-12-21', amountCents: 900, installments: 2, description: 'Depois da chave sumida' }))
}
