import { expect } from 'vitest'
import { bill, buy, tx, type Scenario } from '../scenario'

/**
 * Cada canal com cada argumento na forma errada (tipo errado, número quebrado, data inexistente, id 0, texto além
 * do limite, lista grande demais) e com chaves a mais (aceitas e ignoradas). As guardas não chegam ao banco:
 * nenhum `dump` depois das recusas.
 */
export default function run(s: Scenario): void {
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 100_000 })
  const outra = s.ok('accounts.create', { name: 'Outra', type: 'poupanca', initialBalanceCents: 0 })
  const mercado = s.cat('Mercado')
  const card = s.ok('cards.create', { name: 'Nubank', limitCents: 100_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
  const t = s.ok('transactions.create', tx(conta.id, mercado, { tags: ['casa'] }))
  const compra = s.ok('transactions.create', buy(card.id, mercado, { date: '2026-12-05', amountCents: 9_000, installments: 3 }))
  const r = s.ok('recurrences.create', bill(conta.id, mercado, { startDate: '2026-12-20' }))
  const inv = (s.ok('cards.invoices', card.id) as { id: number }[])[0].id
  const removal = s.ok('recurrences.remove', s.ok('recurrences.create', bill(conta.id, mercado, { description: 'Para excluir' })).id, false)
  const removed = s.ok('transactions.remove', s.ok('transactions.create', tx(conta.id, mercado, { description: 'Para desfazer' })).id)

  const long = (n: number) => 'x'.repeat(n)
  const BAD_IDS: unknown[] = ['1', 0, -1, 1.5, null, {}, [], true, 9_007_199_254_740_992]
  const BAD_DATES: unknown[] = [20261208, '2026-02-30', '2026-13-01', '08/12/2026', '2026-12-8', '', null]
  /** Recusa de canal com envelope: { ok: false } sem códigos (a guarda), ou com `data` (pagamento). */
  const refusedByGuard = (channel: string, ...args: unknown[]) => {
    const res = s.call(channel, ...args)
    if (!res || res.ok !== false) throw new Error(`guardas: ${channel}(${JSON.stringify(args)}) passou: ${JSON.stringify(res)}`)
    return res
  }

  // accounts
  for (const bad of ['x', null, [], 5, { name: 1, type: 'corrente', initialBalanceCents: 0 }, { name: long(201), type: 'corrente', initialBalanceCents: 0 },
    { name: 'a', type: 'cofre', initialBalanceCents: 0 }, { name: 'a', type: 'corrente', initialBalanceCents: '0' }, { name: 'a', type: 'corrente' },
    { type: 'corrente', initialBalanceCents: 0 }]) refusedByGuard('accounts.create', bad)
  s.ok('accounts.create', { name: 'Chaves a mais', type: 'dinheiro', initialBalanceCents: 0, id: 99, archived: true, extra: [1] })
  for (const id of BAD_IDS) refusedByGuard('accounts.update', id, { name: 'x' })
  for (const bad of ['x', null, { archived: 'sim' }, { archived: 1 }, { name: 5 }, { type: 'x' }, { initialBalanceCents: '1' }]) refusedByGuard('accounts.update', conta.id, bad)
  s.ok('accounts.update', conta.id, { hack: 1, id: 2, name: 'Conta' })
  refusedByGuard('accounts.update', conta.id)
  s.read('accounts.list', 'argumento ignorado')

  // categories
  for (const bad of [null, 'x', { name: 'a', kind: 'x', parentId: null }, { name: 'a', kind: 'despesa', parentId: '1' }, { name: 'a', kind: 'despesa', parentId: 0 },
    { name: 'a', kind: 'despesa', artKey: 3 }, { name: 'a', kind: 'despesa', artKey: long(65) }, { name: long(201), kind: 'despesa' }]) refusedByGuard('categories.create', bad)
  s.ok('categories.create', { name: 'Extra', kind: 'despesa', id: 1, archived: true, x: 1 })
  for (const id of BAD_IDS) refusedByGuard('categories.update', id, { name: 'x' })
  for (const bad of [null, { name: 3 }, { parentId: 'x' }, { archived: 'não' }, { artKey: 1 }]) refusedByGuard('categories.update', mercado, bad)
  s.ok('categories.update', mercado, { kind: 'receita', extra: true })
  for (const [id, v] of [[0, true], ['1', true], [mercado, 'sim'], [mercado, 1], [mercado, null]] as const) refusedByGuard('categories.setArchived', id, v)
  refusedByGuard('categories.setArchived', mercado)
  for (const id of BAD_IDS) refusedByGuard('categories.usage', id)
  for (const id of BAD_IDS) refusedByGuard('categories.remove', id)
  for (const to of ['x', 0, null, 1.5]) refusedByGuard('categories.remove', mercado, to)
  s.read('categories.list', 1, 2)

  // transactions
  const okTx = tx(conta.id, mercado)
  for (const bad of ['lixo', null, [], { ...okTx, notes: 5 }, { ...okTx, notes: long(2_001) }, { ...okTx, tags: 'casa' }, { ...okTx, tags: [1] },
    { ...okTx, tags: [''] }, { ...okTx, tags: ['  '] }, { ...okTx, tags: [long(41)] }, { ...okTx, tags: Array.from({ length: 21 }, (_, i) => `t${i}`) },
    { ...okTx, kind: 'outro' }, { ...okTx, status: 'x' }, { ...okTx, date: '2026-02-31' }, { ...okTx, date: 20261201 }, { ...okTx, amountCents: '10' },
    { ...okTx, amountCents: 10.5 }, { ...okTx, accountId: '1' }, { ...okTx, accountId: 0 }, { ...okTx, accountId: 1.5 }, { ...okTx, accountId: -1 },
    { ...okTx, categoryId: 'a' }, { ...okTx, destAccountId: {} }, { ...okTx, cardId: 0 }, { ...okTx, description: 7 }, { ...okTx, description: long(1_001) },
    { ...okTx, invoiceMonth: '2026-13' }, { ...okTx, invoiceMonth: 202612 }, { ...okTx, invoiceMonth: '1899-12' }, { ...okTx, installments: 1.5 },
    { ...okTx, installments: '2' }]) refusedByGuard('transactions.create', bad)
  s.ok('transactions.create', { ...okTx, notes: long(2_000), tags: Array.from({ length: 20 }, (_, i) => 't'.repeat(38) + String(i).padStart(2, '0')),
    description: long(140), id: 1, invoiceId: 3, installment: { group: 1 }, recurrence: 5 })
  for (const id of BAD_IDS) refusedByGuard('transactions.update', id, okTx)
  refusedByGuard('transactions.update', t.id, { ...okTx, kind: 1 })
  refusedByGuard('transactions.update', t.id)
  for (const id of BAD_IDS) refusedByGuard('transactions.remove', id)
  for (const bad of [null, 'x', [], { ...removed, id: 0 }, { ...removed, id: '1' }, { ...removed, amountCents: '10' }, { ...removed, invoiceMoved: 'sim' },
    { ...removed, invoiceId: '1' }, { ...removed, destCardId: 0 }, { ...removed, installment: { group: 1, number: 0, count: 3 } },
    { ...removed, installment: { group: 1, number: 4, count: 3 } }, { ...removed, installment: { group: 1, number: 1, count: 25 } },
    { ...removed, installment: { group: 0, number: 1, count: 3 } }, { ...removed, installment: 'x' }, { ...removed, recurrence: { id: 1, date: '2026-02-30' } },
    { ...removed, recurrence: { id: 0, date: '2026-12-01' } }, { ...removed, recurrence: { id: 1, date: '1899-12-31' } }, { ...removed, tags: [2] }])
    refusedByGuard('transactions.restore', bad)
  s.ok('transactions.restore', { ...removed, extra: 1, createdAt: 'x' })
  for (const id of BAD_IDS) refusedByGuard('transactions.updateGroup', id, buy(card.id, mercado))
  refusedByGuard('transactions.updateGroup', compra.id, 'x')
  for (const id of BAD_IDS) refusedByGuard('transactions.removeGroup', id)
  for (const bad of ['x', [], {}, Array.from({ length: 25 }, () => removed), [removed, 'x'], [{ ...removed, id: -1 }]]) refusedByGuard('transactions.restoreMany', bad)
  for (const id of BAD_IDS) refusedByGuard('transactions.move', id, 1)
  for (const dir of [0, 2, -2, '1', null, 1.5, true]) refusedByGuard('transactions.move', compra.id, dir)
  refusedByGuard('transactions.move', compra.id)
  for (const bad of ['x', 5, { tag: 5 }, { search: 5 }, { search: long(101) }, { tag: long(41) }, { kind: 'x' }, { status: 'x' }, { from: '2026-13-01' },
    { to: 7 }, { accountId: '1' }, { categoryId: 0 }, { cardId: '1' }, { invoiceId: 0 }, { limit: '5' }, { limit: 0 }, { offset: -1 }, { offset: 1.5 },
    { limit: 9_007_199_254_740_992 }]) {
    expect(s.rejects('transactions.list', bad)).toMatch(/^Dados inválidos: /)
  }
  s.read('transactions.list', { search: long(100), tag: long(40), extra: 1, page: 2 })
  for (const [from, to] of [['2026-12-31', '2026-12-01'], ['2026-02-30', '2026-03-01'], [1, 2], ['2026-01-01', '2026-12-31'], ['1899-12-31', '1900-01-01'],
    ['2999-12-31', '3000-01-01'], [null, '2026-12-01']]) s.rejects('transactions.daySums', from, to)
  s.rejects('transactions.daySums', '2026-12-01')
  s.read('transactions.daySums', '2026-12-01', '2027-01-31', 'a mais')

  // tags
  for (const bad of [null, 1, '', '   ', long(41), {}, []]) {
    refusedByGuard('tags.rename', 'casa', bad)
    refusedByGuard('tags.rename', bad, 'novo')
    refusedByGuard('tags.remove', bad)
  }
  refusedByGuard('tags.rename', 'casa', 'novo', 'sim')
  refusedByGuard('tags.rename', 'casa', 'novo', null)
  s.ok('tags.rename', 'casa', ` ${long(39)} `)
  s.read('tags.list', 'x')
  s.read('tags.listWithUsage', {})

  // cards
  const okCard = { name: 'X', limitCents: 1, closingDay: 10, dueDay: 20, payAccountId: null, artKey: null }
  for (const bad of ['x', null, { ...okCard, limitCents: '1' }, { ...okCard, limitCents: 1.5 }, { ...okCard, closingDay: 10.5 }, { ...okCard, dueDay: '20' },
    { ...okCard, payAccountId: 0 }, { ...okCard, artKey: 5 }, { ...okCard, name: long(201) }, { ...okCard, name: null }]) refusedByGuard('cards.create', bad)
  s.ok('cards.create', { ...okCard, name: 'Com extras', archived: true, id: 1 })
  for (const id of BAD_IDS) refusedByGuard('cards.update', id, { name: 'X' })
  for (const bad of [null, { archived: 'sim' }, { archived: 0 }, { closingDay: '1' }, { limitCents: 1.5 }, { payAccountId: '1' }]) refusedByGuard('cards.update', card.id, bad)
  s.ok('cards.update', card.id, { extra: 1 })
  for (const id of BAD_IDS) refusedByGuard('cards.invoices', id)
  for (const id of BAD_IDS) refusedByGuard('cards.choices', id, '2026-12-08')
  for (const d of BAD_DATES) refusedByGuard('cards.choices', card.id, d)
  refusedByGuard('cards.choices', card.id, '3000-01-01')
  for (const args of [['x', 100, '2026-12-08'], [card.id, '100', '2026-12-08'], [card.id, 1.5, '2026-12-08'], [card.id, 100, '2026-02-30'],
    [card.id, 100], [card.id, null, '2026-12-08'], [0, 100, '2026-12-08']]) refusedByGuard('cards.previewPayment', ...args)
  const okPay = { cardId: card.id, invoiceId: inv, accountId: conta.id, amountCents: 100, date: '2026-12-08' }
  for (const bad of ['x', null, { ...okPay, amountCents: '1' }, { ...okPay, cardId: 0 }, { ...okPay, invoiceId: null }, { ...okPay, accountId: 1.5 },
    { ...okPay, date: '2026-02-30' }, { ...okPay, date: '1899-12-31' }]) refusedByGuard('cards.pay', bad)
  expect(refusedByGuard('cards.pay', { ...okPay, date: '2026-12-09' }).codes).toEqual(['data']) // data depois de hoje: código da validação
  s.ok('cards.pay', { ...okPay, extra: 1, destCardId: 99 })
  s.read('cards.list', 'x')

  // recurrences
  const okRec = bill(conta.id, mercado, { startDate: '2026-12-25' })
  for (const bad of ['x', null, { ...okRec, unit: 'mês' }, { ...okRec, every: 1.5 }, { ...okRec, every: '1' }, { ...okRec, auto: 'sim' }, { ...okRec, auto: null },
    { ...okRec, kind: 'x' }, { ...okRec, description: long(201) }, { ...okRec, description: null }, { ...okRec, notes: 1 }, { ...okRec, startDate: '2026-02-30' },
    { ...okRec, startDate: '1899-12-31' }, { ...okRec, endDate: '2026-02-30' }, { ...okRec, amountCents: '1' }, { ...okRec, amountCents: 1.5 },
    { ...okRec, accountId: 0 }, { ...okRec, cardId: '1' }, { ...okRec, destAccountId: -1 }, { ...okRec, categoryId: 1.5 }]) refusedByGuard('recurrences.create', bad)
  s.ok('recurrences.create', { ...okRec, description: 'Com extras', id: 1, paused: true, generatedThrough: '2030-01-01', amounts: [] })
  for (const id of BAD_IDS) refusedByGuard('recurrences.update', id, okRec)
  refusedByGuard('recurrences.update', r.id, { ...okRec, every: 0.5 })
  for (const id of BAD_IDS) refusedByGuard('recurrences.setPaused', id, true)
  for (const v of ['sim', 1, null]) refusedByGuard('recurrences.setPaused', r.id, v)
  refusedByGuard('recurrences.setPaused', r.id)
  for (const id of BAD_IDS) refusedByGuard('recurrences.end', id, null)
  for (const d of [20261231, '2026-02-30', '3000-01-01', '', {}]) refusedByGuard('recurrences.end', r.id, d)
  for (const id of BAD_IDS) refusedByGuard('recurrences.changeAmount', id, '2027-01-01', 100)
  for (const d of BAD_DATES) refusedByGuard('recurrences.changeAmount', r.id, d, 100)
  for (const v of ['1', 1.5, null]) refusedByGuard('recurrences.changeAmount', r.id, '2027-01-01', v)
  const plan = { lastDate: '2026-12-19', input: okRec, steps: [] }
  for (const bad of [null, 'x', { ...plan, lastDate: '2026-02-30' }, { ...plan, input: 'x' }, { ...plan, steps: 'x' },
    { ...plan, steps: [{ fromDate: '2027-03-01', amountCents: '1' }] }, { ...plan, steps: [{ fromDate: '2027-02-30', amountCents: 1 }] }, { ...plan, steps: ['x'] },
    { ...plan, input: { ...okRec, amountCents: 1.5 } }, { lastDate: '2026-12-19', input: okRec }]) refusedByGuard('recurrences.move', r.id, bad)
  for (const id of BAD_IDS) refusedByGuard('recurrences.move', id, plan)
  for (const id of BAD_IDS) refusedByGuard('recurrences.repair', id)
  for (const id of BAD_IDS) refusedByGuard('recurrences.settle', id, '2027-01-20', { date: '2026-12-08', accountId: conta.id })
  for (const d of BAD_DATES) refusedByGuard('recurrences.settle', r.id, d, { date: '2026-12-08', accountId: conta.id })
  for (const bad of [null, 'x', { date: '2026-12-08', accountId: '1' }, { date: '2026-02-30', accountId: conta.id }, { accountId: conta.id }])
    refusedByGuard('recurrences.settle', r.id, '2027-01-20', bad)
  for (const id of BAD_IDS) refusedByGuard('recurrences.fromTransaction', id, true)
  for (const v of ['sim', null, 0]) refusedByGuard('recurrences.fromTransaction', t.id, v)
  for (const id of BAD_IDS) refusedByGuard('recurrences.remove', id, false)
  for (const v of ['sim', null, 1]) refusedByGuard('recurrences.remove', r.id, v)
  refusedByGuard('recurrences.remove', r.id)
  for (const bad of [null, 'x', { recurrence: 'x', removed: [], unlinked: [] }, { ...removal, removed: 'x' }, { ...removal, unlinked: ['1'] },
    { ...removal, unlinked: [0] }, { ...removal, recurrence: { ...removal.recurrence, amounts: [] } }, { ...removal, recurrence: { ...removal.recurrence, paused: 'não' } },
    { ...removal, recurrence: { ...removal.recurrence, generatedThrough: '2026-02-30' } }, { ...removal, recurrence: { ...removal.recurrence, id: 0 } },
    { ...removal, removed: [{ id: 'x' }] }, { recurrence: removal.recurrence }]) refusedByGuard('recurrences.restore', bad)
  const big = refusedByGuard('recurrences.restore', { ...removal, unlinked: Array.from({ length: 5_001 }, (_, i) => i + 1) })
  expect(big).toEqual({
    ok: false, codes: ['desfazer-grande'],
    error: 'Esta exclusão mexeu em mais de 5.000 lançamentos e não dá para desfazer de uma vez. A recorrência pode ser criada de novo; os lançamentos que ficaram continuam na lista.'
  })
  s.ok('recurrences.restore', { ...removal, unlinked: Array.from({ length: 5_000 }, (_, i) => i + 10_000), extra: 1 })
  s.read('recurrences.list', 'x')

  // calendar, dashboard, settings
  for (const [from, to] of [['2026-12-01', '2027-03-01'], ['2026-12-31', '2026-12-01'], ['2026-02-30', '2026-03-01'], [1, 2], ['2026-12-01', null]]) {
    s.rejects('calendar.get', from, to)
  }
  for (const opt of [null, 'x', 1, [], { days: 'sim' }, { days: true, extra: 1 }, { dias: true }]) s.rejects('calendar.get', '2026-12-01', '2026-12-31', opt)
  s.read('calendar.get', '2026-12-01', '2026-12-31', { days: true }, 'quarto argumento ignorado')
  for (const [kind, ref] of [['ano', '2026-12-08'], ['mes', '2026-02-30'], ['mes', 5], [null, '2026-12-08'], ['MES', '2026-12-08'], ['mes', '0000-02-29']]) {
    s.rejects('dashboard.get', kind, ref)
  }
  s.rejects('dashboard.get')
  s.rejects('dashboard.get', 'mes')
  s.read('dashboard.get', 'mes', '0004-02-29') // ano antes de 100: data real pelas contas do JavaScript
  s.read('dashboard.get', 'dia', '2026-12-08', 'a mais')
  for (const key of [5, null, '', 'x'.repeat(65), 'schema_version', 'interno.proximoGrupoParcelas']) s.rejects('settings.get', key)
  for (const [key, value] of [['qualquer', 'x'], ['ultimaConta', 5], ['ultimaConta', null], ['ultimaConta', long(4_001)], ['interno.x', '1']]) {
    s.rejects('settings.set', key, value)
  }
  s.rejects('settings.set', 'ultimaConta')
  s.read('settings.set', 'ultimaConta', String(outra.id), 'a mais')
  s.read('settings.get', 'ultimaConta', 'a mais')
}
