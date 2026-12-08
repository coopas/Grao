import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { buildBackupHandlers, buildHandlers, type BackupUi } from '../../src/main/ipc'
import type { DataHost } from '../../src/main/data-host'
import { updateAccount } from '../../src/main/repo/accounts'
import { ensureInvoice, listInvoices } from '../../src/main/repo/cards'
import { listCategories } from '../../src/main/repo/categories'
import { allTransactions, createTransaction, payInvoice, paymentInvoiceFor } from '../../src/main/repo/transactions'
import { createRecurrence } from '../../src/main/repo/recurrences'
import { GENERIC_ERROR } from '../../src/shared/limits'
import type { AgendaItem, CalendarItem } from '../../src/shared/api'
import type { RecurrenceInput, Transaction, TransactionInput } from '../../src/shared/types'
import { makeEnv } from './repo/fixtures'
import { calendarMonthTotals } from '../../src/core/summary'

type H = ReturnType<typeof buildHandlers>
let env: ReturnType<typeof makeEnv>
let h: H
let contaId: number
let cardId: number
let conta: RecurrenceInput
let compra: TransactionInput
const call = async (ch: string, ...a: unknown[]): Promise<any> => h[ch](...a)
const ok = async (ch: string, ...a: unknown[]): Promise<any> => {
  const r = await call(ch, ...a)
  if (!r?.ok) throw new Error(`${ch}: ${JSON.stringify(r)}`)
  return r.value
}
const NOW = () => new Date(2026, 11, 15, 12)

beforeEach(() => {
  env = makeEnv()
  h = buildHandlers(() => env.db, NOW)
  contaId = env.conta.id
  cardId = env.cartao.id
  updateAccount(env.db, contaId, { initialBalanceCents: 100_000 })
  compra = env.compra
  const internet = listCategories(env.db).find((c) => c.name === 'Internet e telefone')!
  conta = {
    kind: 'despesa', accountId: contaId, cardId: null, destAccountId: null, categoryId: internet.id, description: 'Internet',
    notes: '', unit: 'mes', every: 1, startDate: '2027-01-05', endDate: null, auto: true, amountCents: 9_990
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  env.db.close()
  vi.restoreAllMocks()
})

const invoiceId = (month: string) => listInvoices(env.db, cardId).find((i) => i.closeMonth === month)!.id

/** Conta com 100.000; 30.000 no cartão em 20/11 (fatura de dezembro, fechada em 15/12) e 10.000 em 3x em 12/12. */
async function seed(): Promise<{ dezId: number; avista: Transaction; parcela1: Transaction }> {
  const avista = await ok('grao:transactions.create', { ...compra, date: '2026-11-20', amountCents: 30_000 })
  const parcela1 = await ok('grao:transactions.create', { ...compra, date: '2026-12-12', amountCents: 10_000, installments: 3 })
  return { dezId: invoiceId('2026-12'), avista, parcela1 }
}

describe('painel com cartões', () => {
  test('painel: saldo total = contas − devido; comprometido à parte', async () => {
    await seed()
    const d = await call('grao:dashboard.get', 'mes', '2026-12-15')
    expect(d).toMatchObject({ accountsCents: 100_000, cardsOwedCents: 33_334, cardsCommittedCents: 6_666, totalCents: 66_666 })
  })

  test('pagar a fatura não muda o saldo total', async () => {
    const { dezId } = await seed()
    const before = (await call('grao:dashboard.get', 'mes', '2026-12-15')).totalCents
    expect(await call('grao:cards.pay', { cardId, invoiceId: dezId, accountId: contaId, amountCents: 30_000, date: '2026-12-15' })).toMatchObject({ ok: true })
    expect((await call('grao:dashboard.get', 'mes', '2026-12-15')).totalCents).toBe(before)
  })

  test('patrimônio: a compra baixa no mês dela; o pagamento não muda nada', async () => {
    const { dezId } = await seed()
    const series = async () => (await call('grao:dashboard.get', 'mes', '2026-12-15')).netWorth
    // jul a out: só a conta; nov: − 30.000 (fatura de dez, já devida em 30/11); dez: − 33.334 (só a 1ª parcela).
    const expected = [
      { month: '2026-07', cents: 100_000 }, { month: '2026-08', cents: 100_000 }, { month: '2026-09', cents: 100_000 },
      { month: '2026-10', cents: 100_000 }, { month: '2026-11', cents: 70_000 }, { month: '2026-12', cents: 66_666 }
    ]
    expect(await series()).toEqual(expected)
    await ok('grao:cards.pay', { cardId, invoiceId: dezId, accountId: contaId, amountCents: 30_000, date: '2026-12-15' })
    expect(await series()).toEqual(expected)
  })

  test('três pagamentos numa fatura: somados no SQL, nunca entrada nem saída', async () => {
    const { dezId } = await seed()
    const before = await call('grao:dashboard.get', 'mes', '2026-12-15')
    for (const date of ['2026-12-11', '2026-12-13', '2026-12-15']) {
      await ok('grao:cards.pay', { cardId, invoiceId: dezId, accountId: contaId, amountCents: 10_000, date })
    }
    const dez = (await ok('grao:cards.invoices', cardId)).find((v: any) => v.id === dezId)
    expect(dez).toMatchObject({ purchasesCents: 30_000, paymentsCents: 30_000, remainingCents: 0, state: 'paga' })
    const after = await call('grao:dashboard.get', 'mes', '2026-12-15')
    expect(after).toMatchObject({
      totalCents: before.totalCents, incomeCents: before.incomeCents, expenseCents: before.expenseCents,
      byCategory: before.byCategory, pendingCount: before.pendingCount, accountsCents: 70_000, cardsOwedCents: 3_334
    })
    expect(after.expenseCents).toBe(3_334) // a compra de 20/11 conta em novembro; em dezembro, só a 1ª parcela
    // Dezembro está pago; sobra só a parte da aberta (a 1ª parcela), que é o devido — mas a aberta não é conta a
    // vencer: a agenda fica sem fatura.
    expect(after.agenda.filter((i: AgendaItem) => i.type === 'fatura')).toEqual([])
    const [card] = await call('grao:cards.list')
    expect(card.position).toMatchObject({ owedCents: 3_334, committedCents: 6_666, availableCents: 500_000 - 10_000 })
  })

  test('agenda: vencido primeiro, previsto da conta fixa e a fatura a vencer (a aberta fica de fora)', async () => {
    await seed()
    await ok('grao:transactions.create', { ...env.despesa, status: 'pendente', date: '2026-12-10', amountCents: 5_000 })
    await ok('grao:recurrences.create', conta)
    const d = await call('grao:dashboard.get', 'mes', '2026-12-15')
    expect(d.agenda.map((i: AgendaItem) => [i.type, i.date])).toEqual([
      ['lancamento', '2026-12-10'], ['fatura', '2026-12-20'], ['previsto', '2027-01-05']
    ])
    expect(d.agenda.some((i: AgendaItem) => i.type === 'fatura' && i.state === 'aberta')).toBe(false)
    expect(d.agenda[1]).toMatchObject({ cardName: 'Nubank', amountCents: 30_000, state: 'fechada' })
    expect(d.agenda[2]).toMatchObject({ recurrenceId: expect.any(Number), amountCents: 9_990, auto: true, accountId: contaId, cardId: null })
    // A pagar no mês: o pendente de 10/12 + a fatura de dezembro (a conta fixa só começa em janeiro).
    expect(d.monthToPayCents).toBe(35_000)
  })

  test('a pagar no mês: previstas em conta até o fim do mês, nunca receitas nem previstas no cartão', async () => {
    await ok('grao:recurrences.create', { ...conta, startDate: '2026-12-20', auto: false, amountCents: 1_000 })
    await ok('grao:recurrences.create', { ...conta, accountId: null, cardId, startDate: '2026-12-21', amountCents: 2_000 })
    await ok('grao:recurrences.create', { ...conta, kind: 'receita', categoryId: env.salarioId, startDate: '2026-12-22', amountCents: 4_000 })
    await ok('grao:transactions.create', { ...env.despesa, status: 'pendente', date: '2026-12-28', amountCents: 300 })
    await ok('grao:transactions.create', { ...env.despesa, status: 'pendente', date: '2027-01-02', amountCents: 700 })
    const d = await call('grao:dashboard.get', 'mes', '2026-12-15')
    expect(d.monthToPayCents).toBe(1_300)
    const cartao = d.agenda.find((i: AgendaItem) => i.type === 'previsto' && i.cardId === cardId)
    expect(cartao).toMatchObject({ auto: true, date: '2026-12-21' })
  })

  test('arquivar o cartão tira o devido do saldo total', async () => {
    await seed()
    await ok('grao:cards.update', cardId, { archived: true })
    expect(await call('grao:dashboard.get', 'mes', '2026-12-15')).toMatchObject({ cardsOwedCents: 0, totalCents: 100_000 })
  })
})

describe('cartões', () => {
  test('criar, listar com posição, faturas e mudar', async () => {
    const card = await ok('grao:cards.create', { name: 'Inter', limitCents: 0, closingDay: 31, dueDay: 7, payAccountId: null, artKey: null })
    expect(card).toMatchObject({ name: 'Inter', closingDay: 31, archived: false })
    await seed()
    const list = await call('grao:cards.list')
    expect(list.map((c: any) => c.name)).toEqual(['Nubank', 'Inter'])
    const nubank = list[0]
    expect(nubank.position).toMatchObject({ owedCents: 33_334, committedCents: 6_666, availableCents: 460_000, openMonth: '2027-01' })
    expect(nubank.current).toMatchObject({ closeMonth: '2027-01', state: 'aberta', previousCents: 30_000, purchasesCents: 3_334 })
    expect(nubank.due).toMatchObject({ closeMonth: '2026-12', state: 'fechada', remainingCents: 30_000, dueDate: '2026-12-20' })
    expect(list[1].position).toMatchObject({ owedCents: 0, availableCents: null })
    expect(await ok('grao:cards.update', card.id, { name: 'Inter Black' })).toMatchObject({ name: 'Inter Black' })
    const invoices = await ok('grao:cards.invoices', cardId)
    expect(invoices.map((v: any) => [v.closeMonth, v.state, v.remainingCents])).toEqual([
      ['2026-12', 'fechada', 30_000], ['2027-01', 'aberta', 33_334], ['2027-02', 'aberta', 36_667], ['2027-03', 'aberta', 40_000]
    ])
  })

  test('escolhas de fatura: anterior, regra e seguinte, com as datas', async () => {
    expect(await call('grao:cards.choices', cardId, '2026-12-15')).toEqual({
      ok: true,
      value: {
        rule: '2027-01',
        options: [
          { closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20' },
          { closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20' },
          { closeMonth: '2027-02', closingDate: '2027-02-10', dueDate: '2027-02-20' }
        ]
      }
    })
    expect(listInvoices(env.db, cardId)).toEqual([]) // só olhar não grava fatura
    await expect(call('grao:cards.choices', cardId, '2026-02-30')).resolves.toMatchObject({ ok: false })
  })

  test('pagamento com data futura ou conta arquivada é recusado com código', async () => {
    const { dezId } = await seed()
    expect(await call('grao:cards.pay', { cardId, invoiceId: dezId, accountId: contaId, amountCents: 100, date: '2026-12-16' }))
      .toMatchObject({ ok: false, codes: ['data'] })
    expect(await call('grao:cards.pay', { cardId, invoiceId: dezId, accountId: env.arquivadaId, amountCents: 100, date: '2026-12-15' }))
      .toMatchObject({ ok: false, codes: ['conta'] })
  })

  test('mover para a fatura seguinte e voltar', async () => {
    const { avista } = await seed()
    const [moved] = await ok('grao:transactions.move', avista.id, 1)
    expect(moved).toMatchObject({ invoiceMoved: true, invoiceId: invoiceId('2027-01') })
    const [back] = await ok('grao:transactions.move', avista.id, -1)
    expect(back).toMatchObject({ invoiceMoved: false, invoiceId: invoiceId('2026-12') })
  })

  test('editar "esta e as próximas" parcelas', async () => {
    const { parcela1 } = await seed()
    const rows = await ok('grao:transactions.updateGroup', parcela1.id + 1, {
      ...compra, date: '2027-01-12', amountCents: 2_000, description: 'Fone novo'
    })
    expect(rows.map((t: Transaction) => [t.installment!.number, t.amountCents, t.description])).toEqual([[2, 2_000, 'Fone novo'], [3, 2_000, 'Fone novo']])
  })

  test('filtro por cartão e por fatura', async () => {
    const { dezId } = await seed()
    expect((await call('grao:transactions.list', { cardId })).total).toBe(4)
    expect((await call('grao:transactions.list', { invoiceId: dezId })).rows.map((t: Transaction) => t.amountCents)).toEqual([30_000])
  })
})

describe('desfazer pelos canais', () => {
  test('compra à vista, com o cartão arquivado no meio', async () => {
    const t = await ok('grao:transactions.create', { ...compra, date: '2026-12-12' })
    expect(await ok('grao:transactions.remove', t.id)).toEqual(t)
    await ok('grao:cards.update', cardId, { archived: true })
    expect(await call('grao:transactions.restore', t)).toEqual({ ok: true, value: t })
  })

  test('grupo de parcelas inteiro e "esta e as próximas"', async () => {
    const { parcela1 } = await seed()
    const all = allTransactions(env.db).filter((t) => t.installment?.group === parcela1.id).sort((a, b) => a.id - b.id)
    const removedAll = await ok('grao:transactions.removeGroup', parcela1.id)
    expect(removedAll).toEqual(all)
    expect(await call('grao:transactions.restoreMany', removedAll)).toEqual({ ok: true, value: all })
    const tail = await ok('grao:transactions.removeGroup', all[1].id)
    expect(tail).toEqual(all.slice(1))
    expect(await call('grao:transactions.restoreMany', tail)).toEqual({ ok: true, value: all.slice(1) })
    expect(allTransactions(env.db).filter((t) => t.installment?.group === parcela1.id)).toHaveLength(3)
  })

  test('pagamento, com a conta arquivada no meio', async () => {
    const { dezId } = await seed()
    const p = await ok('grao:cards.pay', { cardId, invoiceId: dezId, accountId: contaId, amountCents: 5_000, date: '2026-12-14' })
    expect(p).toMatchObject({ destCardId: cardId, invoiceId: dezId, kind: 'transferencia' })
    await ok('grao:transactions.remove', p.id)
    await ok('grao:accounts.update', contaId, { archived: true })
    expect(await call('grao:transactions.restore', p)).toEqual({ ok: true, value: p })
  })

  test('linha gerada por recorrência volta ligada a ela', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, startDate: '2026-12-05' })
    const { rows } = await call('grao:transactions.list', {})
    const gerada = rows.find((t: Transaction) => t.recurrence?.id === r.id)
    expect(gerada).toMatchObject({ date: '2026-12-05', recurrence: { id: r.id, date: '2026-12-05' } })
    await ok('grao:transactions.remove', gerada.id)
    expect(await call('grao:transactions.restore', gerada)).toEqual({ ok: true, value: gerada })
  })

  test('recorrência excluída com os pendentes volta inteira', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, startDate: '2026-11-05', auto: false })
    const removal = await ok('grao:recurrences.remove', r.id, true)
    expect(removal.removed.map((t: Transaction) => t.date)).toEqual(['2026-11-05', '2026-12-05'])
    expect(await ok('grao:recurrences.restore', removal)).toMatchObject({ id: r.id, amounts: r.amounts })
    const back = allTransactions(env.db).filter((t) => t.recurrence?.id === r.id).map((t) => t.id).sort()
    expect(back).toEqual(removal.removed.map((t: Transaction) => t.id).sort())
  })

  test('formas erradas de linha para restaurar', async () => {
    const t = await ok('grao:transactions.create', { ...compra, date: '2026-12-12' })
    await ok('grao:transactions.remove', t.id)
    const run = vi.spyOn(env.db, 'run')
    for (const bad of [
      { ...t, invoiceMoved: 'sim' }, { ...t, invoiceId: '1' }, { ...t, destCardId: 0 },
      { ...t, installment: { group: 1, number: 0, count: 3 } }, { ...t, installment: { group: 1, number: 4, count: 3 } },
      { ...t, installment: { group: 1, number: 1, count: 25 } }, { ...t, installment: 'x' },
      { ...t, recurrence: { id: 1, date: '2026-02-30' } }, { ...t, recurrence: { id: 0, date: '2026-12-01' } }
    ]) {
      expect(await call('grao:transactions.restore', bad)).toMatchObject({ ok: false })
    }
    for (const bad of ['x', [], Array.from({ length: 25 }, () => t), [t, 'x']]) {
      expect(await call('grao:transactions.restoreMany', bad)).toMatchObject({ ok: false })
    }
    expect(run).not.toHaveBeenCalled()
  })
})

describe('recorrências', () => {
  test('lista com estado, próxima, valor e total do mês; pausar, retomar, encerrar e mudar o valor', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, startDate: '2026-12-05' })
    const view = async () => (await call('grao:recurrences.list')).find((v: any) => v.id === r.id)
    expect(await view()).toMatchObject({ state: 'ativa', nextDate: '2027-01-05', currentAmountCents: 9_990, monthCents: 9_990 })
    expect(await ok('grao:recurrences.setPaused', r.id, true)).toMatchObject({ paused: true })
    expect(await view()).toMatchObject({ state: 'pausada', pausedReason: null, monthCents: 9_990 })
    await ok('grao:recurrences.setPaused', r.id, false)
    expect(await ok('grao:recurrences.changeAmount', r.id, '2027-01-01', 12_000)).toMatchObject({
      amounts: [{ fromDate: '2026-12-05', amountCents: 9_990 }, { fromDate: '2027-01-01', amountCents: 12_000 }]
    })
    expect(await ok('grao:recurrences.end', r.id, '2027-02-28')).toMatchObject({ endDate: '2027-02-28' })
    expect(await ok('grao:recurrences.update', r.id, { ...conta, startDate: '2026-12-05', description: 'Fibra', endDate: null }))
      .toMatchObject({ description: 'Fibra', endDate: null })
  })

  test('bloqueada pela conta arquivada mostra o motivo', async () => {
    const r = await ok('grao:recurrences.create', conta)
    await ok('grao:accounts.update', contaId, { archived: true })
    expect((await call('grao:recurrences.list')).find((v: any) => v.id === r.id))
      .toMatchObject({ state: 'pausada', pausedReason: 'A conta Conta está arquivada.' })
  })

  test('total do mês soma o que já foi cobrado e o que ainda cai no mês', async () => {
    const semanal = await ok('grao:recurrences.create', { ...conta, unit: 'semana', startDate: '2026-12-01', amountCents: 1_000 })
    // 01, 08 e 15 já cobrados; 22 e 29 ainda caem em dezembro
    expect((await call('grao:recurrences.list')).find((v: any) => v.id === semanal.id).monthCents).toBe(5_000)
    await ok('grao:recurrences.setPaused', semanal.id, true)
    expect((await call('grao:recurrences.list')).find((v: any) => v.id === semanal.id).monthCents).toBe(3_000)
  })

  test('pagar agora uma ocorrência e repetir um lançamento', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, auto: false })
    const paid = await ok('grao:recurrences.settle', r.id, '2027-01-05', { date: '2026-12-15', accountId: contaId })
    expect(paid).toMatchObject({ status: 'pago', date: '2026-12-15', recurrence: { id: r.id, date: '2027-01-05' } })
    expect(await call('grao:recurrences.settle', r.id, '2027-01-06', { date: '2026-12-15', accountId: contaId }))
      .toMatchObject({ ok: false, codes: ['data'] })
    const t = await ok('grao:transactions.create', { ...env.despesa, date: '2026-12-03' })
    expect(await ok('grao:recurrences.fromTransaction', t.id, true)).toMatchObject({ startDate: '2026-12-03', unit: 'mes', auto: true })
    const again = await call('grao:recurrences.fromTransaction', t.id, true)
    expect(again).toMatchObject({ ok: false, codes: ['frequencia'] })
    expect(again.error).toMatch(/já se repete/)
  })

  test('a leitura gera o que venceu antes (transações, painel, calendário e lista)', async () => {
    createRecurrence(env.db, conta, '2026-12-15')
    const later = buildHandlers(() => env.db, () => new Date(2027, 0, 6, 9))
    const { rows } = (await later['grao:transactions.list']({})) as { rows: Transaction[] }
    expect(rows.map((t) => t.date)).toContain('2027-01-05')
  })
})

describe('calendário', () => {
  test('calendário traz fechamento e vencimento', async () => {
    await seed()
    const items = await call('grao:calendar.get', '2026-12-01', '2026-12-31')
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'fechamento', date: '2026-12-10' }), expect.objectContaining({ type: 'fatura', date: '2026-12-20' })
    ]))
  })

  test('pendentes, cobranças feitas e previstas, sem repetir a já paga (ela fica no dia dela, paga)', async () => {
    await ok('grao:transactions.create', { ...env.despesa, status: 'pendente', date: '2027-01-02', amountCents: 700 })
    await ok('grao:transactions.create', { ...env.despesa, date: '2027-01-03', amountCents: 800 }) // pago à mão: não aparece
    const r = await ok('grao:recurrences.create', { ...conta, unit: 'semana', startDate: '2026-12-29', auto: false, amountCents: 1_000 })
    await ok('grao:recurrences.settle', r.id, '2027-01-12', { date: '2026-12-15', accountId: contaId })
    const items: CalendarItem[] = await call('grao:calendar.get', '2026-12-28', '2027-01-20')
    const brief = items.map((i) => [i.type, i.date])
    // A de 12/01, paga em 15/12 (fora da faixa), aparece no dia dela como lançamento pago ("paga em"), nunca prevista.
    expect(brief).toEqual([
      ['previsto', '2026-12-29'], ['lancamento', '2027-01-02'], ['previsto', '2027-01-05'], ['lancamento', '2027-01-12'], ['previsto', '2027-01-19']
    ])
    const later = buildHandlers(() => env.db, () => new Date(2027, 0, 6, 9))
    const after = ((await later['grao:calendar.get']('2026-12-28', '2027-01-20')) as CalendarItem[]).map((i) => [i.type, i.date])
    expect(after).toEqual([
      ['lancamento', '2026-12-29'], ['lancamento', '2027-01-02'], ['lancamento', '2027-01-05'], ['lancamento', '2027-01-12'], ['previsto', '2027-01-19']
    ])
  })

  test('faixa de até 62 dias, com datas reais e em ordem', async () => {
    await expect(call('grao:calendar.get', '2026-12-01', '2027-01-31')).resolves.toEqual(expect.any(Array))
    for (const [from, to] of [['2026-12-01', '2027-03-01'], ['2026-12-01', '2027-02-01'], ['2026-12-31', '2026-12-01'], ['2026-02-30', '2026-03-01'], [1, 2]]) {
      await expect(call('grao:calendar.get', from, to)).rejects.toThrow(/Dados inválidos/)
    }
  })
})

describe('erros e guardas', () => {
  test('linha que não existe vira "nao-encontrado" em cartão, fatura, recorrência e mover', async () => {
    for (const [ch, ...args] of [
      ['grao:cards.update', 999, { name: 'X' }], ['grao:cards.invoices', 999], ['grao:cards.choices', 999, '2026-12-15'],
      ['grao:recurrences.setPaused', 999, true], ['grao:recurrences.end', 999, null], ['grao:recurrences.changeAmount', 999, '2027-01-01', 100],
      ['grao:recurrences.remove', 999, false], ['grao:recurrences.fromTransaction', 999, true], ['grao:transactions.move', 999, 1],
      ['grao:transactions.removeGroup', 999], ['grao:transactions.updateGroup', 999, compra]
    ] as const) {
      expect(await call(ch, ...args)).toMatchObject({ ok: false, codes: ['nao-encontrado'] })
    }
  })

  test('formas erradas nunca chegam ao banco', async () => {
    const run = vi.spyOn(env.db, 'run')
    expect(await call('grao:cards.create', { name: 'X', limitCents: '1', closingDay: 10, dueDay: 20, payAccountId: null, artKey: null })).toMatchObject({ ok: false })
    expect(await call('grao:cards.create', { name: 'X', limitCents: 1.5, closingDay: 10, dueDay: 20, payAccountId: null, artKey: null })).toMatchObject({ ok: false })
    expect(await call('grao:cards.create', { name: 'X', limitCents: 1, closingDay: 10.5, dueDay: 20, payAccountId: null, artKey: null })).toMatchObject({ ok: false })
    expect(await call('grao:cards.update', cardId, { archived: 'sim' })).toMatchObject({ ok: false })
    expect(await call('grao:transactions.move', 1, 2)).toMatchObject({ ok: false })
    expect(await call('grao:transactions.create', { ...compra, installments: 1.5 })).toMatchObject({ ok: false })
    expect(await call('grao:transactions.create', { ...compra, invoiceMonth: '2027-13' })).toMatchObject({ ok: false })
    expect(await call('grao:transactions.create', { ...compra, amountCents: 10.5 })).toMatchObject({ ok: false })
    expect(await call('grao:cards.pay', { cardId, invoiceId: 1, accountId: contaId, amountCents: '1', date: '2026-12-15' })).toMatchObject({ ok: false })
    expect(await call('grao:cards.pay', 'x')).toMatchObject({ ok: false })
    expect(await call('grao:recurrences.create', { ...conta, unit: 'mês' })).toMatchObject({ ok: false })
    expect(await call('grao:recurrences.create', { ...conta, every: 1.5 })).toMatchObject({ ok: false })
    expect(await call('grao:recurrences.create', { ...conta, auto: 'sim' })).toMatchObject({ ok: false })
    expect(await call('grao:recurrences.setPaused', 1, 'sim')).toMatchObject({ ok: false })
    expect(await call('grao:recurrences.remove', 1, undefined)).toMatchObject({ ok: false })
    expect(await call('grao:recurrences.settle', 1, '2027-01-05', { date: '2026-12-15', accountId: '1' })).toMatchObject({ ok: false })
    expect(await call('grao:recurrences.restore', { recurrence: 'x', removed: [], unlinked: [] })).toMatchObject({ ok: false })
    expect(await call('grao:recurrences.fromTransaction', 1, 'sim')).toMatchObject({ ok: false })
    await expect(call('grao:transactions.list', { cardId: '1' })).rejects.toThrow(/Dados inválidos/)
    await expect(call('grao:transactions.list', { invoiceId: 0 })).rejects.toThrow(/Dados inválidos/)
    await expect(call('grao:calendar.get', '2026-12-01', '2027-03-01')).rejects.toThrow()
    expect(run).not.toHaveBeenCalled()
  })

  test('validação devolve os códigos', async () => expect(await call('grao:transactions.create', { ...compra, installments: 25 })).toMatchObject({ ok: false, codes: ['parcelas'] }))

  test('cada código esperado tem mensagem própria em português', async () => {
    const r = await ok('grao:recurrences.create', conta)
    const card = (patch: object) => ['grao:cards.create', { name: 'Inter', limitCents: 0, closingDay: 10, dueDay: 20, payAccountId: null, artKey: null, ...patch }]
    const cases: [string, unknown[]][] = [
      ['valor', ['grao:transactions.create', { ...env.despesa, amountCents: 0 }]],
      ['data', ['grao:recurrences.settle', r.id, '2027-01-05', { date: '2026-12-16', accountId: contaId }]],
      ['conta', ['grao:transactions.create', { ...env.despesa, accountId: 9_999 }]],
      ['destino', ['grao:transactions.create', { ...env.transf, destAccountId: contaId }]],
      ['categoria', ['grao:transactions.create', { ...env.despesa, categoryId: env.salarioId }]],
      ['descricao', ['grao:transactions.create', { ...env.despesa, description: 'x'.repeat(141) }]],
      ['cartao', ['grao:transactions.create', { ...compra, cardId: 9_999 }]],
      ['fatura', ['grao:transactions.create', { ...compra, invoiceMonth: '2027-06' }]],
      ['parcelas', ['grao:transactions.create', { ...compra, amountCents: 2, installments: 3 }]],
      ['nome', card({ name: ' ' })],
      ['limite', card({ limitCents: -1 })],
      ['fechamento', card({ closingDay: 0 })],
      ['vencimento', card({ dueDay: 32 })],
      ['arte', card({ artKey: 'contas/nada' })],
      ['frequencia', ['grao:recurrences.create', { ...conta, every: 0 }]],
      ['inicio', ['grao:recurrences.create', { ...conta, startDate: '2020-01-01' }]],
      ['fim', ['grao:recurrences.create', { ...conta, endDate: '2027-01-01' }]]
    ]
    for (const [code, [ch, ...args]] of cases) {
      const res = await call(ch as string, ...args)
      expect(res, code).toMatchObject({ ok: false, codes: [code] })
      expect(res.error, code).not.toBe(GENERIC_ERROR)
      expect(res.error, code).not.toContain(code === 'descricao' ? 'descricao' : `: ${code}.`)
    }
    expect(console.error).not.toHaveBeenCalled()
  })

  test('parcelas acima do valor (o plano lançaria) nunca viram erro genérico', async () => {
    expect(await call('grao:transactions.create', { ...compra, amountCents: 5, installments: 24 })).toMatchObject({ ok: false, codes: ['parcelas'] })
    expect(console.error).not.toHaveBeenCalled()
  })

  test('o preload expõe exatamente os canais que existem', () => {
    const fakeHost = {} as DataHost
    const fakeUi = {} as BackupUi
    const exposed = [...readFileSync('src/preload/index.ts', 'utf8').matchAll(/call\('([\w.]+)'/g)].map((m) => `grao:${m[1]}`).sort()
    const handled = Object.keys({ ...buildHandlers(() => env.db), ...buildBackupHandlers(fakeHost, fakeUi) }).concat('grao:window.titleBar').sort()
    expect(exposed).toEqual(handled)
  })
})

describe('arquivar e desarquivar com recorrências', () => {
  const at = (d: Date) => buildHandlers(() => env.db, () => d)
  const dates = (id: number) => allTransactions(env.db).filter((t) => t.recurrence?.id === id).map((t) => t.date).sort()

  test('desarquivar a conta no dia seguinte à cobrança bloqueada não cobra aquele dia', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, startDate: '2026-12-16' })
    await ok('grao:accounts.update', contaId, { archived: true })
    const h17 = at(new Date(2026, 11, 17, 9))
    expect(await h17['grao:accounts.update'](contaId, { archived: false })).toMatchObject({ ok: true })
    expect(dates(r.id)).toEqual([])
    await at(new Date(2027, 0, 17, 9))['grao:transactions.list']({})
    expect(dates(r.id)).toEqual(['2027-01-16'])
  })

  test('arquivar no dia da cobrança, antes de a geração rodar, cobra aquele dia uma vez e os seguintes não', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, unit: 'dia', startDate: '2026-12-16' })
    const h16 = at(new Date(2026, 11, 16, 9))
    expect(await h16['grao:accounts.update'](contaId, { archived: true })).toMatchObject({ ok: true })
    expect(dates(r.id)).toEqual(['2026-12-16'])
    await h16['grao:transactions.list']({})
    await at(new Date(2026, 11, 18, 9))['grao:dashboard.get']('mes', '2026-12-18')
    expect(dates(r.id)).toEqual(['2026-12-16'])
  })

  test('desarquivar no dia da cobrança cobra uma vez', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, startDate: '2026-12-16' })
    await ok('grao:accounts.update', contaId, { archived: true })
    const h16 = at(new Date(2026, 11, 16, 9))
    await h16['grao:dashboard.get']('mes', '2026-12-16') // a geração do dia roda com a conta arquivada
    expect(dates(r.id)).toEqual([])
    expect(await h16['grao:accounts.update'](contaId, { archived: false })).toMatchObject({ ok: true })
    await h16['grao:transactions.list']({})
    expect(dates(r.id)).toEqual(['2026-12-16'])
  })

  test('o mesmo vale para cartão e categoria', async () => {
    const noCartao = await ok('grao:recurrences.create', { ...conta, accountId: null, cardId, startDate: '2026-12-16' })
    const mercado = await ok('grao:recurrences.create', { ...conta, categoryId: env.mercado.id, startDate: '2026-12-16' })
    await ok('grao:cards.update', cardId, { archived: true })
    await ok('grao:categories.setArchived', env.mercado.id, true)
    const h17 = at(new Date(2026, 11, 17, 9))
    expect(await h17['grao:cards.update'](cardId, { archived: false })).toMatchObject({ ok: true })
    expect(await h17['grao:categories.update'](env.mercado.id, { archived: false })).toMatchObject({ ok: true })
    expect([...dates(noCartao.id), ...dates(mercado.id)]).toEqual([])
    await at(new Date(2027, 0, 17, 9))['grao:transactions.list']({}) // e a cobrança volta no mês seguinte
    expect([dates(noCartao.id), dates(mercado.id)]).toEqual([['2027-01-16'], ['2027-01-16']])
  })

  test('valor novo antes da última cobrança e frequência com cobrança paga antes têm códigos e frases próprias', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, startDate: '2026-12-05' })
    const early = await call('grao:recurrences.changeAmount', r.id, '2026-12-14', 12_000)
    expect(early).toMatchObject({ ok: false, codes: ['valor-data'] })
    expect(early.error).toMatch(/pode valer a partir de 16\/12\/2026\./)
    const f = await ok('grao:recurrences.create', { ...conta, auto: false })
    await ok('grao:recurrences.settle', f.id, '2027-01-05', { date: '2026-12-15', accountId: contaId })
    const weekly = await call('grao:recurrences.update', f.id, { ...conta, auto: false, unit: 'semana' })
    expect(weekly).toMatchObject({ ok: false, codes: ['frequencia-paga'] })
    expect(weekly.error).not.toContain('frequencia-paga')
  })

  test('recorrência que precisa de atenção aparece na lista e sai com o reparo', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, startDate: '2026-12-05' })
    env.db.run("UPDATE recurrences SET generated_through = '2027-03-01' WHERE id = ?", r.id) // relógio que esteve adiantado
    const view = async () => (await call('grao:recurrences.list')).find((v: any) => v.id === r.id)
    expect(await view()).toMatchObject({ state: 'pausada', attention: true, pausedReason: expect.stringMatching(/relógio do computador voltou no tempo/) })
    expect(await ok('grao:recurrences.repair', r.id)).toMatchObject({ generatedThrough: '2026-12-15' })
    expect(await view()).toMatchObject({ state: 'ativa', attention: false, nextDate: '2027-01-05' })
    const again = await call('grao:recurrences.repair', r.id)
    expect(again).toMatchObject({ ok: false, codes: ['reparo'] })
    expect(again.error).toMatch(/não precisa de reparo/)
    expect(await call('grao:recurrences.repair', 999)).toMatchObject({ ok: false, codes: ['nao-encontrado'] })
  })

  test('chaves internas de configuração não passam pela ponte', async () => {
    await expect(call('grao:settings.get', 'interno.proximoGrupoParcelas')).rejects.toThrow(/Dados inválidos/)
    await expect(call('grao:settings.set', 'interno.proximoGrupoParcelas', '1')).rejects.toThrow(/Dados inválidos/)
  })
})

describe('fatura que passou o resto para a seguinte', () => {
  const at = (d: Date) => buildHandlers(() => env.db, () => d)
  const jan20 = new Date(2027, 0, 20, 12) // jan fechada em 10/01, vencendo hoje
  const fev15 = new Date(2027, 1, 15, 12) // depois do vencimento de jan e do fechamento de fev

  /** Dez: 30.000 com 10.000 pagos (sobram 20.000); jan: 5.000 de compras novas. */
  async function twoCycles() {
    await ok('grao:transactions.create', { ...compra, date: '2026-11-20', amountCents: 30_000 })
    await ok('grao:cards.pay', { cardId, invoiceId: invoiceId('2026-12'), accountId: contaId, amountCents: 10_000, date: '2026-12-15' })
    await ok('grao:transactions.create', { ...compra, date: '2026-12-20', amountCents: 5_000 })
  }

  test('dez pago em parte e jan pago inteiro: nada a pagar, nenhuma vencida', async () => {
    await twoCycles()
    const h20 = at(jan20)
    expect(await h20['grao:cards.pay']({ cardId, invoiceId: invoiceId('2027-01'), accountId: contaId, amountCents: 25_000, date: '2027-01-20' }))
      .toMatchObject({ ok: true })
    const h = at(fev15)
    const d = (await h['grao:dashboard.get']('mes', '2027-02-15')) as any
    expect(d.agenda).toEqual([])
    expect(d.monthToPayCents).toBe(0)
    const [card] = (await h['grao:cards.list']()) as any[]
    expect(card.due).toBeNull()
    const invoices = ((await h['grao:cards.invoices'](cardId)) as any).value
    expect(invoices.map((v: any) => [v.closeMonth, v.state, v.rolledOver])).toEqual([
      ['2026-12', 'fechada', true], ['2027-01', 'paga', false], ['2027-02', 'paga', false], ['2027-03', 'aberta', false] // fev sem nada, gravada para a cadeia não pular
    ])
    expect(invoices.some((v: any) => v.state === 'vencida')).toBe(false)
    expect(((await h['grao:calendar.get']('2027-01-01', '2027-01-31')) as CalendarItem[]).filter((i) => i.type === 'fatura')
      .map((i) => [i.date, i.type === 'fatura' && i.amountCents])).toEqual([['2027-01-20', 0]])
  })

  test('dez pago em parte e jan sem pagar: um item só, o de jan, com o resto de dez', async () => {
    await twoCycles()
    const h = at(jan20)
    const d = (await h['grao:dashboard.get']('mes', '2027-01-20')) as any
    const faturas = d.agenda.filter((i: AgendaItem) => i.type === 'fatura')
    expect(faturas).toEqual([expect.objectContaining({ date: '2027-01-20', amountCents: 25_000, state: 'fechada', invoiceId: invoiceId('2027-01') })])
    expect(d.monthToPayCents).toBe(25_000)
    expect(d.cardsOwedCents).toBe(25_000) // o devido não muda com a marca
    const [card] = (await h['grao:cards.list']()) as any[]
    expect(card.due).toMatchObject({ closeMonth: '2027-01', previousCents: 20_000, remainingCents: 25_000 })
    const dez = ((await h['grao:cards.invoices'](cardId)) as any).value.find((v: any) => v.closeMonth === '2026-12')
    expect(dez).toMatchObject({ rolledOver: true, rolledToMonth: '2027-01', state: 'fechada', remainingCents: 20_000 })
    const cal = ((await h['grao:calendar.get']('2026-12-01', '2027-01-31')) as CalendarItem[]).filter((i) => i.type === 'fatura')
    expect(cal.map((i) => i.date)).toEqual(['2027-01-20'])
  })
})

describe('contas e cartões arquivados', () => {
  test('cartão arquivado: posição zerada, sem fatura aberta nem a pagar', async () => {
    await seed()
    await ok('grao:cards.update', cardId, { archived: true })
    const [card] = await call('grao:cards.list')
    expect(card).toMatchObject({ archived: true, current: null, due: null, position: { owedCents: 0, committedCents: 0, availableCents: 0 } })
  })

  test('pendente de conta arquivada não entra na agenda, no "a pagar" nem no contador', async () => {
    await ok('grao:transactions.create', { ...env.despesa, status: 'pendente', date: '2026-12-10', amountCents: 5_000 })
    const before = await call('grao:dashboard.get', 'mes', '2026-12-15')
    expect(before).toMatchObject({ pendingCount: 1, monthToPayCents: 5_000 })
    await ok('grao:accounts.update', contaId, { archived: true })
    const after = await call('grao:dashboard.get', 'mes', '2026-12-15')
    expect(after).toMatchObject({ pendingCount: 0, monthToPayCents: 0, agenda: [] })
  })

  test('"a pagar" inclui despesas pendentes vencidas de meses anteriores, nunca receitas', async () => {
    await ok('grao:transactions.create', { ...env.despesa, status: 'pendente', date: '2026-10-05', amountCents: 1_200 })
    await ok('grao:transactions.create', { ...env.despesa, status: 'pendente', date: '2026-12-31', amountCents: 300 })
    await ok('grao:transactions.create', {
      ...env.despesa, kind: 'receita', categoryId: env.salarioId, status: 'pendente', date: '2026-11-05', amountCents: 9_000
    })
    expect((await call('grao:dashboard.get', 'mes', '2026-12-15')).monthToPayCents).toBe(1_500)
  })

  test('falha ao gravar a fatura aberta não derruba a leitura', async () => {
    await seed()
    const run = env.db.run.bind(env.db)
    vi.spyOn(env.db, 'run').mockImplementation((sql: string, ...p: unknown[]) => {
      if (sql.includes('INSERT INTO invoices')) throw new Error('disco cheio')
      return run(sql, ...p)
    })
    const later = buildHandlers(() => env.db, () => new Date(2027, 3, 15, 12)) // abril, depois do fechamento: a aberta (maio) ainda não existe
    const d = (await later['grao:dashboard.get']('mes', '2027-04-15')) as any
    expect(d.accountsCents).toBe(100_000)
    expect(((await later['grao:cards.list']()) as any[])[0].current).toBeNull()
    expect(await later['grao:calendar.get']('2027-04-01', '2027-04-30')).toEqual(expect.any(Array))
    expect(console.error).toHaveBeenCalled()
  })
})

describe('mensagens próprias e desfazer de recorrência', () => {
  test('repetir pagamento ou parcela, e pagar antes no cartão', async () => {
    const { dezId, parcela1 } = await seed()
    const p = await ok('grao:cards.pay', { cardId, invoiceId: dezId, accountId: contaId, amountCents: 1_000, date: '2026-12-15' })
    const pay = await call('grao:recurrences.fromTransaction', p.id, true)
    expect(pay).toMatchObject({ ok: false, codes: ['destino'] })
    expect(pay.error).toMatch(/Pagamento de fatura não se repete/)
    const inst = await call('grao:recurrences.fromTransaction', parcela1.id, true)
    expect(inst).toMatchObject({ ok: false, codes: ['cartao'] })
    expect(inst.error).toMatch(/Compra parcelada não se repete/)
    const r = await ok('grao:recurrences.create', { ...conta, accountId: null, cardId })
    const settle = await call('grao:recurrences.settle', r.id, '2027-01-05', { date: '2026-12-15', accountId: contaId })
    expect(settle).toMatchObject({ ok: false, codes: ['cartao'] })
    expect(settle.error).toMatch(/entra sozinha na fatura/)
  })

  test('desfazer grande demais tem frase própria', async () => {
    const r = await ok('grao:recurrences.create', conta)
    const removal = await ok('grao:recurrences.remove', r.id, false)
    const res = await call('grao:recurrences.restore', { ...removal, unlinked: Array.from({ length: 5_001 }, (_, i) => i + 1) })
    expect(res).toMatchObject({ ok: false, codes: ['desfazer-grande'] })
    expect(res.error).toMatch(/não dá para desfazer de uma vez/)
  })

  test('lista "desligadas" forjada não prende linha que nunca foi de recorrência nem a de outra', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, startDate: '2026-11-05' })
    const other = await ok('grao:recurrences.create', { ...conta, description: 'Outra', startDate: '2026-12-01' })
    const removal = await ok('grao:recurrences.remove', r.id, false)
    const own = allTransactions(env.db).filter((t) => removal.unlinked.includes(t.id))
    expect(own.map((t) => t.date).sort()).toEqual(['2026-11-05', '2026-12-05'])
    const plain = await ok('grao:transactions.create', { ...env.despesa, date: '2026-12-08' }) // nunca foi de recorrência
    const otherRow = allTransactions(env.db).find((t) => t.recurrence?.id === other.id)!
    await ok('grao:recurrences.restore', { ...removal, unlinked: [...removal.unlinked, plain.id, otherRow.id] })
    const linked = allTransactions(env.db).filter((t) => t.recurrence?.id === r.id).map((t) => t.id).sort()
    expect(linked).toEqual([...removal.unlinked].sort())
    expect(allTransactions(env.db).find((t) => t.id === otherRow.id)!.recurrence).toEqual({ id: other.id, date: '2026-12-01' })
  })

  test('religa linhas de antes de uma mudança de frequência', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, startDate: '2026-11-05' })
    await ok('grao:recurrences.update', r.id, { ...conta, startDate: '2026-11-05', unit: 'semana' }) // 05/12 não é mais da agenda
    const removal = await ok('grao:recurrences.remove', r.id, false)
    await ok('grao:recurrences.restore', removal)
    expect(allTransactions(env.db).filter((t) => t.recurrence?.id === r.id).map((t) => t.recurrence!.date).sort())
      .toEqual(['2026-11-05', '2026-12-05'])
  })

  test('religa a ocorrência paga antes de um fim marcado depois', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, startDate: '2026-12-05', auto: false })
    const paid = await ok('grao:recurrences.settle', r.id, '2027-01-05', { date: '2026-12-15', accountId: contaId })
    await ok('grao:recurrences.end', r.id, '2026-12-20') // 05/01 fica depois do fim
    const removal = await ok('grao:recurrences.remove', r.id, false)
    expect(removal.unlinked).toContain(paid.id)
    await ok('grao:recurrences.restore', removal)
    expect(allTransactions(env.db).find((t) => t.id === paid.id)!.recurrence).toEqual({ id: r.id, date: '2027-01-05' })
  })
})

describe('o que pagar no cartão soma o devido (pelos canais)', () => {
  const at = (today: string) => {
    const [y, m, d] = today.split('-').map(Number)
    return buildHandlers(() => env.db, () => new Date(y, m - 1, d, 12))
  }
  test('agenda: faturas abertas com data antes das contas nunca tomam um dos 6 lugares', async () => {
    await seed() // dezembro fechada (vence 20/12) e janeiro aberta (vence 20/01)
    // Outro cartão, que fecha dia 1 e vence dia 5: a aberta (com uma compra) vence em 05/01, antes das contas.
    const outro = await ok('grao:cards.create', { name: 'Outro', limitCents: 100_000, closingDay: 1, dueDay: 5, payAccountId: contaId, artKey: null })
    await ok('grao:transactions.create', { ...compra, cardId: outro.id, date: '2026-12-12', amountCents: 2_000 })
    for (let d = 6; d <= 12; d++) {
      await ok('grao:transactions.create', { ...env.despesa, status: 'pendente', date: `2027-01-${String(d).padStart(2, '0')}`, amountCents: 1_000 + d })
    }
    const d = await call('grao:dashboard.get', 'mes', '2026-12-15')
    expect(d.agenda).toHaveLength(6)
    expect(d.agenda.map((i: AgendaItem) => [i.type, i.date])).toEqual([
      ['fatura', '2026-12-20'], ['lancamento', '2027-01-06'], ['lancamento', '2027-01-07'], ['lancamento', '2027-01-08'],
      ['lancamento', '2027-01-09'], ['lancamento', '2027-01-10']
    ])
    // O devido dos dois cartões continua inteiro (as abertas contam no cartão, não na agenda).
    expect(d.cardsOwedCents).toBe(30_000 + 3_334 + 2_000)
  })

  test('agenda: a fechada a pagar fica mesmo vencida há dias, antes de todas', async () => {
    await seed()
    for (let d = 10; d <= 16; d++) {
      await ok('grao:transactions.create', { ...env.despesa, status: 'pendente', date: `2027-01-${d}`, amountCents: 500 })
    }
    const later = buildHandlers(() => env.db, () => new Date(2027, 0, 9, 12))
    const d = (await later['grao:dashboard.get']('mes', '2027-01-09')) as any
    expect(d.agenda[0]).toMatchObject({ type: 'fatura', date: '2026-12-20', state: 'vencida', amountCents: 30_000 })
    expect(d.agenda).toHaveLength(6)
    expect(d.agenda.some((i: AgendaItem) => i.type === 'fatura' && i.state === 'aberta')).toBe(false)
  })

  const facts = async (today: string) => {
    const h = at(today)
    const d = (await h['grao:dashboard.get']('mes', today)) as any
    const [card] = (await h['grao:cards.list']()) as any[]
    const items = d.agenda.filter((i: AgendaItem) => i.type === 'fatura').map((i: any) => [i.date, i.amountCents])
    const pay = paymentInvoiceFor(env.db, cardId, today).closeMonth
    return { owed: d.cardsOwedCents, items, toPay: d.monthToPayCents, due: card.due && [card.due.closeMonth, card.due.dueCents], pay }
  }
  const buy = (date: string, cents: number) => createTransaction(env.db, { ...compra, date, amountCents: cents })
  const payOn = (date: string, month: string, cents: number) =>
    payInvoice(env.db, { cardId, invoiceId: ensureInvoice(env.db, cardId, month).id, accountId: contaId, amountCents: cents, date }, date)

  test('passeio mês a mês: só a fechada a pagar na agenda, a pagar no mês e fatura padrão', async () => {
    const events: [string, () => unknown][] = [
      ['2026-11-05', () => buy('2026-11-05', 40_000)],
      ['2026-12-12', () => buy('2026-12-12', 6_000)],
      ['2027-01-15', () => buy('2027-01-15', 3_000)],
      ['2027-02-01', () => payOn('2027-02-01', '2027-01', 20_000)],
      ['2027-03-01', () => payOn('2027-03-01', '2027-02', 29_000)]
    ]
    const walk: [string, number, [string, number][], number, [string, number] | null, string][] = [
      ['2026-12-09', 40_000, [['2026-11-20', 40_000]], 40_000, ['2026-11', 40_000], '2026-11'],
      ['2026-12-10', 40_000, [['2026-12-20', 40_000]], 40_000, ['2026-12', 40_000], '2026-12'],
      ['2026-12-21', 46_000, [['2026-12-20', 40_000]], 40_000, ['2026-12', 40_000], '2026-12'],
      ['2027-01-09', 46_000, [['2026-12-20', 40_000]], 46_000, ['2026-12', 40_000], '2026-12'],
      ['2027-01-10', 46_000, [['2027-01-20', 46_000]], 46_000, ['2027-01', 46_000], '2027-01'],
      ['2027-01-21', 49_000, [['2027-01-20', 46_000]], 46_000, ['2027-01', 46_000], '2027-01'],
      ['2027-02-01', 29_000, [['2027-01-20', 26_000]], 29_000, ['2027-01', 26_000], '2027-01'],
      ['2027-02-10', 29_000, [['2027-02-20', 29_000]], 29_000, ['2027-02', 29_000], '2027-02'],
      ['2027-03-15', 0, [], 0, null, '2027-04']
    ]
    let next = 0
    for (const [today, owed, items, toPay, due, pay] of walk) {
      while (next < events.length && events[next][0] <= today) events[next++][1]()
      const f = await facts(today)
      expect(f, today).toEqual({ owed, items, toPay, due, pay })
    }
  })

  test('pagamento feito na aberta quita antes a fechada', async () => {
    buy('2026-11-20', 40_000) // fatura de dezembro
    payOn('2026-12-22', '2027-01', 40_000)
    const f = await facts('2026-12-22')
    expect(f).toEqual({ owed: 0, items: [], toPay: 0, due: null, pay: '2027-01' })
  })

  test('fatura seguinte nunca gravada: a de novembro vencida ainda é a pagar em dezembro', async () => {
    buy('2026-11-05', 30_000)
    expect(listInvoices(env.db, cardId).map((i) => i.closeMonth)).toEqual(['2026-11'])
    const f = await facts('2026-12-15')
    expect(f).toMatchObject({ owed: 30_000, items: [['2026-12-20', 30_000]], toPay: 30_000, due: ['2026-12', 30_000] })
    expect(listInvoices(env.db, cardId).map((i) => i.closeMonth)).toEqual(['2026-11', '2026-12', '2027-01'])
  })

  test('estorno com data futura não abate o que pagar hoje', async () => {
    buy('2026-11-20', 30_000)
    await ok('grao:transactions.create', { ...compra, kind: 'receita', date: '2026-12-20', amountCents: 10_000 })
    expect(await facts('2026-12-15')).toMatchObject({ owed: 30_000, items: [['2026-12-20', 30_000]], due: ['2026-12', 30_000] })
    expect(await facts('2026-12-20')).toMatchObject({ owed: 20_000, items: [['2026-12-20', 20_000]], due: ['2026-12', 20_000] })
  })
})

describe('para onde foi cada abatimento (pelos canais)', () => {
  test('pagamento na aberta quita a fechada: movimentos nas duas pontas e "paga em" com a data dele', async () => {
    await seed() // dez 30.000 (fechada); jan 3.334 da 1ª parcela
    const janId = invoiceId('2027-01')
    await ok('grao:cards.pay', { cardId, invoiceId: janId, accountId: contaId, amountCents: 31_000, date: '2026-12-14' })
    const views = await ok('grao:cards.invoices', cardId)
    const dez = views.find((v: any) => v.closeMonth === '2026-12')
    const jan = views.find((v: any) => v.closeMonth === '2027-01')
    const toDez = { kind: 'pagamento', fromMonth: '2027-01', toMonth: '2026-12', cents: 30_000 }
    const toJan = { kind: 'pagamento', fromMonth: '2027-01', toMonth: '2027-01', cents: 1_000 }
    expect(dez).toMatchObject({ state: 'paga', settledOn: '2026-12-14', countedPurchasesCents: 30_000, allocations: [toDez] })
    expect(jan).toMatchObject({ ownRemainingCents: 2_334, settledOn: null, allocations: [toDez, toJan] })
  })

  test('estorno com data futura fica fora até o dia dele; cartão arquivado continua com a conta', async () => {
    await seed()
    await ok('grao:transactions.create', { ...compra, kind: 'receita', date: '2026-12-20', amountCents: 10_000 })
    const jan = (await ok('grao:cards.invoices', cardId)).find((v: any) => v.closeMonth === '2027-01')
    expect(jan.allocations).toEqual([])
    expect(jan).toMatchObject({ countedPurchasesCents: 3_334, laterPurchasesCents: 0 })
    await ok('grao:cards.update', cardId, { archived: true })
    const later = buildHandlers(() => env.db, () => new Date(2026, 11, 20, 12))
    const views = ((await later['grao:cards.invoices'](cardId)) as any).value
    expect(views.find((v: any) => v.closeMonth === '2027-01').allocations)
      .toEqual([{ kind: 'estorno', fromMonth: '2027-01', toMonth: '2026-12', cents: 10_000 }])
    expect(views.find((v: any) => v.closeMonth === '2026-12')).toMatchObject({ ownRemainingCents: 20_000, settledOn: null })
  })
})

describe('a história de uma fatura paga não muda (pelos canais)', () => {
  const at = (y: number, m: number, d: number) => buildHandlers(() => env.db, () => new Date(y, m - 1, d, 12))
  const view = async (h: ReturnType<typeof at>, month: string) =>
    (((await h['grao:cards.invoices'](cardId)) as any).value as any[]).find((v) => v.closeMonth === month)

  test('out pago em 05/11 por um pagamento lançado em dez continua "paga em 05/11" depois de um estorno posterior', async () => {
    createTransaction(env.db, { ...compra, date: '2026-09-20', amountCents: 4_000 }) // fatura de outubro
    const dez = ensureInvoice(env.db, cardId, '2026-12')
    payInvoice(env.db, { cardId, invoiceId: dez.id, accountId: contaId, amountCents: 4_000, date: '2026-11-05' }, '2026-11-05')
    const toOut = { kind: 'pagamento', fromMonth: '2026-12', toMonth: '2026-10', cents: 4_000 }
    expect(await view(at(2026, 12, 11), '2026-10')).toMatchObject({ settledOn: '2026-11-05', allocations: [toOut] })
    const nov = ensureInvoice(env.db, cardId, '2026-11')
    const refund = createTransaction(env.db, { ...compra, kind: 'receita', date: '2026-12-12', amountCents: 3_000 })
    env.db.run('UPDATE transactions SET invoice_id = ?, invoice_moved = 1 WHERE id = ?', nov.id, refund.id) // lançado na fatura de novembro
    const h15 = at(2026, 12, 15)
    expect(await view(h15, '2026-10')).toMatchObject({ settledOn: '2026-11-05', allocations: [toOut] })
    const all = ((await h15['grao:cards.invoices'](cardId)) as any).value as any[]
    expect(all.reduce((n, v) => n + v.unallocatedCents, 0)).toBe(3_000) // sem outra dívida, o estorno fica de crédito
  })

  test('estorno com data depois de hoje aparece à parte em laterCreditsCents', async () => {
    createTransaction(env.db, { ...compra, date: '2026-11-20', amountCents: 30_000 })
    await ok('grao:transactions.create', { ...compra, kind: 'receita', date: '2026-12-20', amountCents: 10_000 })
    const jan = await view(at(2026, 12, 15), '2027-01')
    expect(jan).toMatchObject({ laterCreditsCents: 10_000, unallocatedCents: 0, allocations: [] })
  })
})

describe('calendário: dias passados, fechamento e valores', () => {
  test('com days: um total por dia até hoje, com todas as despesas e receitas pagas (o estorno abate o gasto), sem transferências nem pagamentos de fatura', async () => {
    await ok('grao:transactions.create', { ...env.despesa, date: '2026-12-03', amountCents: 1_000 })
    await ok('grao:transactions.create', { ...env.despesa, date: '2026-12-03', amountCents: 500 })
    await ok('grao:transactions.create', { ...compra, date: '2026-12-03', amountCents: 2_000 }) // compra no cartão
    await ok('grao:transactions.create', { ...compra, kind: 'receita', date: '2026-12-03', amountCents: 300 }) // estorno
    await ok('grao:transactions.create', { ...env.despesa, kind: 'receita', categoryId: env.salarioId, date: '2026-12-05', amountCents: 9_000 })
    await ok('grao:transactions.create', { ...env.transf, date: '2026-12-05' })
    await ok('grao:cards.pay', { cardId, invoiceId: invoiceId('2026-12'), accountId: contaId, amountCents: 100, date: '2026-12-05' })
    await ok('grao:transactions.create', { ...env.despesa, status: 'pendente', date: '2026-12-06', amountCents: 77 })
    await ok('grao:transactions.create', { ...env.despesa, date: '2026-12-20', amountCents: 400 }) // depois de hoje: sem total
    await ok('grao:recurrences.create', { ...conta, startDate: '2026-12-07' }) // cobrança paga de conta fixa (item e total)
    const items = await call('grao:calendar.get', '2026-12-01', '2026-12-31', { days: true })
    const days = items.filter((i: any) => i.type === 'dia')
    expect(days).toEqual([
      // O estorno de 300 abate o gasto do dia dele (1.000 + 500 + 2.000 − 300); não é recebido.
      { type: 'dia', date: '2026-12-03', spentCents: 3_200, receivedCents: 0, count: 4, amountCents: 3_200 },
      { type: 'dia', date: '2026-12-05', spentCents: 0, receivedCents: 9_000, count: 1, amountCents: 0 },
      { type: 'dia', date: '2026-12-07', spentCents: 9_990, receivedCents: 0, count: 1, amountCents: 9_990 }
    ])
    expect(items.some((i: any) => i.type === 'lancamento' && i.date === '2026-12-07')).toBe(true) // a conta fixa continua item
    expect((await call('grao:calendar.get', '2026-12-01', '2026-12-31')).some((i: any) => i.type === 'dia')).toBe(false)
    await expect(call('grao:calendar.get', '2026-12-01', '2026-12-31', 'x')).rejects.toThrow(/Dados inválidos/)
    await expect(call('grao:calendar.get', '2026-12-01', '2026-12-31', { days: 'sim' })).rejects.toThrow(/Dados inválidos/)
  })

  test('fechamento leva quanto a fatura tem até agora; depois de fechar, null; amountCents em todo item', async () => {
    await seed() // dez fechada (30.000); jan aberta (3.334); fev, mar futuras
    const items = await call('grao:calendar.get', '2026-12-01', '2027-01-31')
    const closing = (d: string) => items.find((i: any) => i.type === 'fechamento' && i.date === d)
    const due = (d: string) => items.find((i: any) => i.type === 'fatura' && i.date === d)
    expect(closing('2026-12-10')).toMatchObject({ soFarCents: null, amountCents: 0 })
    expect(closing('2027-01-10')).toMatchObject({ soFarCents: 3_334, amountCents: 3_334 })
    expect(due('2027-01-20')).toMatchObject({ amountCents: 3_334 })
    for (const i of items) {
      expect(typeof i.amountCents, i.type).toBe('number')
      if (i.type === 'lancamento') expect(i.amountCents).toBe(i.tx.amountCents)
      expect(i).not.toHaveProperty('remainingCents')
    }
    const agenda = (await call('grao:dashboard.get', 'mes', '2026-12-15')).agenda
    for (const i of agenda) expect(typeof i.amountCents).toBe('number')
  })

  test('painel: a pagar e a receber com a parte de antes do mês', async () => {
    await seed()
    await ok('grao:transactions.create', { ...env.despesa, status: 'pendente', date: '2026-11-05', amountCents: 1_000 })
    await ok('grao:transactions.create', { ...env.despesa, kind: 'receita', categoryId: env.salarioId, status: 'pendente', date: '2026-10-05', amountCents: 2_000 })
    await ok('grao:transactions.create', { ...env.despesa, kind: 'receita', categoryId: env.salarioId, status: 'pendente', date: '2026-12-28', amountCents: 500 })
    const d = await call('grao:dashboard.get', 'mes', '2026-12-15')
    // a pagar: pendente de nov (1.000) + fatura de dez, que vence em 20/12 (30.000)
    expect(d).toMatchObject({ monthToPayCents: 31_000, overdueBeforeMonthCents: 1_000, monthToReceiveCents: 2_500, receiveOverdueBeforeMonthCents: 2_000 })
  })
})

describe('cartões: crédito e adiantado', () => {
  test('pagar a mais: o que vai para as parcelas futuras é adiantado, o resto é crédito; juntos são −devido', async () => {
    await seed() // devido 33.334 (dez 30.000 + 1ª parcela 3.334); comprometido 6.666
    await ok('grao:cards.pay', { cardId, invoiceId: invoiceId('2026-12'), accountId: contaId, amountCents: 45_000, date: '2026-12-15' })
    const [card] = await call('grao:cards.list')
    expect(card.position.owedCents).toBe(-11_666)
    expect(card).toMatchObject({ advanceCents: 6_666, unallocatedCents: 5_000 })
    expect(card.advanceCents + card.unallocatedCents).toBe(-card.position.owedCents)
  })

  test('sem pagar a mais, os dois são zero; cartão arquivado também', async () => {
    await seed()
    expect((await call('grao:cards.list'))[0]).toMatchObject({ advanceCents: 0, unallocatedCents: 0 })
    await ok('grao:cards.update', cardId, { archived: true })
    expect((await call('grao:cards.list'))[0]).toMatchObject({ advanceCents: 0, unallocatedCents: 0 })
  })
})

describe('calendário e painel com a mesma definição (rodada 6)', () => {
  test('mês de hoje: totais dos itens do calendário = painel menos a parte de antes do mês, com conta e cartão arquivados', async () => {
    const internet = conta.categoryId
    for (let run = 0; run < 12; run++) {
      if (run > 0) {
        env.db.close()
        env = makeEnv(); contaId = env.conta.id; cardId = env.cartao.id; compra = env.compra
        h = buildHandlers(() => env.db, NOW)
        updateAccount(env.db, contaId, { initialBalanceCents: 100_000 })
      }
      let seed = 7919 * (run + 1)
      const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
      const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)]
      const day = () => pick(['2026-10', '2026-11', '2026-12', '2027-01']) + '-' + String(1 + Math.floor(rand() * 28)).padStart(2, '0')
      const velha = (await ok('grao:accounts.create', { name: 'Velha', type: 'corrente', initialBalanceCents: 0 })).id
      const outro = (await ok('grao:cards.create', { name: 'Inter', limitCents: 0, closingDay: 25, dueDay: 5, payAccountId: null, artKey: null })).id
      for (let k = 0; k < 25; k++) {
        const account = pick([contaId, env.destino.id, velha])
        const income = rand() < 0.4
        await ok('grao:transactions.create', {
          ...env.despesa, accountId: account, status: rand() < 0.6 ? 'pendente' : 'pago', date: day(), amountCents: 100 + Math.floor(rand() * 9_000),
          ...(income ? { kind: 'receita', categoryId: env.salarioId } : {})
        })
      }
      for (let k = 0; k < 10; k++) {
        await ok('grao:transactions.create', { ...compra, cardId: pick([cardId, outro]), date: day(), amountCents: 500 + Math.floor(rand() * 20_000) })
      }
      for (let k = 0; k < 3; k++) {
        const income = rand() < 0.4
        await ok('grao:recurrences.create', {
          ...conta, accountId: pick([contaId, velha]), auto: rand() < 0.5, startDate: day() < '2026-12-15' ? '2026-12-' + String(1 + Math.floor(rand() * 28)).padStart(2, '0') : '2027-01-03',
          unit: pick(['semana', 'mes'] as const), amountCents: 300 + Math.floor(rand() * 5_000),
          ...(income ? { kind: 'receita', categoryId: env.salarioId } : { categoryId: internet })
        })
      }
      const nov = listInvoices(env.db, cardId).find((i) => i.closeMonth === '2026-11')
      if (nov && rand() < 0.5) await ok('grao:cards.pay', { cardId, invoiceId: nov.id, accountId: contaId, amountCents: 1_000, date: '2026-12-01' })
      await ok('grao:accounts.update', velha, { archived: true })
      if (rand() < 0.5) await ok('grao:cards.update', outro, { archived: true })

      const d = await call('grao:dashboard.get', 'mes', '2026-12-15')
      const items = await call('grao:calendar.get', '2026-12-01', '2026-12-31')
      expect(calendarMonthTotals(items, '2026-12'), `rodada ${run}`).toEqual({
        toPayCents: d.monthToPayCents - d.overdueBeforeMonthCents,
        toReceiveCents: d.monthToReceiveCents - d.receiveOverdueBeforeMonthCents
      })
      expect(items.some((i: any) => i.type === 'lancamento' && i.tx.status === 'pendente' && i.tx.accountId === velha)).toBe(false)
    }
  })

  test('mês que já passou: a soma dos totais de cada dia é Entradas e Saídas do mês', async () => {
    await seed()
    await ok('grao:transactions.create', { ...env.despesa, date: '2026-11-03', amountCents: 1_000 })
    await ok('grao:transactions.create', { ...env.despesa, kind: 'receita', categoryId: env.salarioId, date: '2026-11-09', amountCents: 9_000 })
    await ok('grao:transactions.create', { ...compra, kind: 'receita', date: '2026-11-21', amountCents: 300 })
    await ok('grao:transactions.create', { ...env.transf, date: '2026-11-10' })
    const days = (await call('grao:calendar.get', '2026-11-01', '2026-11-30', { days: true })).filter((i: any) => i.type === 'dia')
    const nov = await call('grao:dashboard.get', 'mes', '2026-11-15')
    expect(days.reduce((n: number, i: any) => n + i.spentCents, 0)).toBe(nov.expenseCents)
    expect(days.reduce((n: number, i: any) => n + i.receivedCents, 0)).toBe(nov.incomeCents)
    // Compra de 20/11 no cartão + 1.000, menos o estorno de 300 de 21/11 (abate as saídas; as entradas são só os 9.000).
    expect(nov).toMatchObject({ expenseCents: 30_700, incomeCents: 9_000 })
  })

  test('opções do calendário: só { days }; chave desconhecida, nulo ou não objeto são recusados', async () => {
    for (const bad of [null, 'x', 1, [], { days: true, extra: 1 }, { dias: true }]) {
      await expect(call('grao:calendar.get', '2026-12-01', '2026-12-31', bad)).rejects.toThrow(/Dados inválidos/)
    }
    await expect(call('grao:calendar.get', '2026-12-01', '2026-12-31', undefined)).resolves.toEqual(expect.any(Array))
    await expect(call('grao:calendar.get', '2026-12-01', '2026-12-31', {})).resolves.toEqual(expect.any(Array))
  })
})

describe('mudar o dia: um canal só (recurrences.move)', () => {
  // Hoje 15/12. Conta fixa do dia 5 (05/12 cobrada), com valor novo marcado para 01/03 e fim em 30/06.
  async function stored() {
    const r = await ok('grao:recurrences.create', { ...conta, startDate: '2026-11-05', endDate: '2027-06-30' })
    await ok('grao:recurrences.changeAmount', r.id, '2027-03-01', 11_990)
    return r
  }
  const plan = (over: object = {}) => ({
    lastDate: '2026-12-14',
    input: { ...conta, startDate: '2026-12-20', amountCents: 9_990 },
    steps: [{ fromDate: '2027-03-01', amountCents: 11_990 }],
    ...over
  })
  const snapshot = () => ({
    recurrences: env.db.all('SELECT * FROM recurrences ORDER BY id'),
    amounts: env.db.all('SELECT * FROM recurrence_amounts ORDER BY recurrence_id, from_date'),
    rows: env.db.all('SELECT id, date, amount_cents, recurrence_id FROM transactions ORDER BY id')
  })

  test('encerra a antiga, cria a nova com a data final dela e passa as mudanças de valor, numa transação', async () => {
    const r = await stored()
    const created = await ok('grao:recurrences.move', r.id, plan())
    expect(created).toMatchObject({
      startDate: '2026-12-20', endDate: '2027-06-30',
      amounts: [{ fromDate: '2026-12-20', amountCents: 9_990 }, { fromDate: '2027-03-01', amountCents: 11_990 }]
    })
    expect(created.id).not.toBe(r.id)
    const list = await call('grao:recurrences.list')
    expect(list.find((v: any) => v.id === r.id)).toMatchObject({ endDate: '2026-12-14', state: 'encerrada' })
    expect(list.find((v: any) => v.id === created.id)).toMatchObject({ state: 'ativa', nextDate: '2026-12-20' })
  })

  test('cada recusa deixa as duas como estavam (tudo ou nada)', async () => {
    const r = await stored()
    const before = snapshot()
    const cases: [string, object][] = [
      ['fim', { lastDate: '2026-12-01' }],
      ['nome', { input: { ...conta, description: ' ', startDate: '2026-12-20', amountCents: 9_990 } }],
      ['valor-data', { steps: [{ fromDate: '2026-12-10', amountCents: 11_990 }] }],
      ['fim', { input: { ...conta, startDate: '2027-07-05', amountCents: 9_990 }, steps: [] }],
      ['conta', { input: { ...conta, accountId: env.arquivadaId, startDate: '2026-12-20', amountCents: 9_990 } }]
    ]
    for (const [code, over] of cases) {
      const res = await call('grao:recurrences.move', r.id, plan(over))
      expect(res, code).toMatchObject({ ok: false, codes: [code] })
      expect(snapshot(), code).toEqual(before)
    }
    expect(console.error).not.toHaveBeenCalled()
  })

  test('chamar de novo com o mesmo pedido é recusado: nunca cria a nova duas vezes', async () => {
    const r = await stored()
    await ok('grao:recurrences.move', r.id, plan())
    const before = snapshot()
    const again = await call('grao:recurrences.move', r.id, plan())
    expect(again).toMatchObject({ ok: false, codes: ['encerrada'] })
    expect(again.error).toMatch(/já foi encerrada/)
    expect(snapshot()).toEqual(before)
    expect(await call('grao:recurrences.move', 999, plan())).toMatchObject({ ok: false, codes: ['nao-encontrado'] })
  })

  test('formas erradas nunca chegam ao banco', async () => {
    const r = await stored()
    const run = vi.spyOn(env.db, 'run')
    for (const bad of [
      null, 'x', plan({ lastDate: '2026-02-30' }), plan({ input: 'x' }), plan({ steps: 'x' }), plan({ steps: [{ fromDate: '2027-03-01', amountCents: '1' }] }),
      plan({ input: { ...conta, startDate: '2026-12-20', amountCents: 1.5 } })
    ]) {
      expect(await call('grao:recurrences.move', r.id, bad)).toMatchObject({ ok: false })
    }
    expect(await call('grao:recurrences.move', 'x', plan())).toMatchObject({ ok: false })
    expect(run).not.toHaveBeenCalled()
  })
})

describe('estorno no cartão: abate as saídas no mês e no dia dele, nunca é entrada', () => {
  const estorno = (over: object = {}) => ({ ...compra, kind: 'receita', date: '2026-12-09', amountCents: 10_000, ...over })
  const dash = async () => call('grao:dashboard.get', 'mes', '2026-12-15')
  const days = async () => ((await call('grao:calendar.get', '2026-12-01', '2026-12-31', { days: true })) as any[]).filter((i) => i.type === 'dia')

  test('compra de 100 e o estorno dela no mesmo mês: Entradas, Saídas e a categoria ficam como antes; saldo e devido como sempre', async () => {
    await ok('grao:transactions.create', { ...env.despesa, kind: 'receita', categoryId: env.salarioId, date: '2026-12-05', amountCents: 50_000 })
    await ok('grao:transactions.create', { ...env.despesa, date: '2026-12-02', amountCents: 2_000 })
    const before = await dash()
    await ok('grao:transactions.create', { ...compra, date: '2026-12-03', amountCents: 10_000 })
    const withPurchase = await dash()
    await ok('grao:transactions.create', estorno())
    const after = await dash()
    expect(after).toMatchObject({ incomeCents: before.incomeCents, expenseCents: before.expenseCents, byCategory: before.byCategory })
    expect(after.incomeCents - after.expenseCents).toBe(before.incomeCents - before.expenseCents) // "Sobrou"
    // O estorno continua abatendo a fatura: o devido e o saldo total voltam ao de antes da compra.
    expect(after.cardsOwedCents).toBe(withPurchase.cardsOwedCents - 10_000)
    expect(after.totalCents).toBe(withPurchase.totalCents + 10_000)
    expect(after.accountsCents).toBe(withPurchase.accountsCents)
  })

  test('dia do estorno: o gasto do dia fica negativo e nada entra como recebido', async () => {
    await ok('grao:transactions.create', { ...compra, date: '2026-11-20', amountCents: 10_000 })
    await ok('grao:transactions.create', estorno({ amountCents: 4_000 }))
    await ok('grao:transactions.create', { ...compra, date: '2026-12-09', amountCents: 1_000 })
    expect(await days()).toEqual([{ type: 'dia', date: '2026-12-09', spentCents: -3_000, receivedCents: 0, count: 2, amountCents: -3_000 }])
    expect((await dash()).expenseCents).toBe(-3_000)
  })
})

describe('calendário: conta fixa paga antes do dia, vista no mês da ocorrência', () => {
  test('paga em 15/12 a de 05/01: janeiro mostra, no dia 05, o lançamento pago (e não a prevista)', async () => {
    const r = await ok('grao:recurrences.create', { ...conta, auto: false })
    const paid = await ok('grao:recurrences.settle', r.id, '2027-01-05', { date: '2026-12-15', accountId: contaId })
    const jan = (await call('grao:calendar.get', '2027-01-01', '2027-01-31')) as CalendarItem[]
    const onFifth = jan.filter((i) => i.date === '2027-01-05')
    expect(onFifth).toEqual([{ type: 'lancamento', date: '2027-01-05', tx: paid, amountCents: paid.amountCents }])
    expect(jan.every((i) => i.date >= '2027-01-01' && i.date <= '2027-01-31')).toBe(true)
    // Em dezembro, ele está no dia do pagamento (como sempre).
    const dez = (await call('grao:calendar.get', '2026-12-01', '2026-12-31')) as CalendarItem[]
    expect(dez.filter((i) => i.type === 'lancamento').map((i) => i.date)).toEqual(['2026-12-15'])
  })
})

describe('cards.previewPayment: para onde iria o pagamento (só leitura)', () => {
  test('o que vence agora, as parcelas das seguintes e o crédito que sobra; nada é gravado', async () => {
    await seed() // dez fechada 30.000; jan aberta 3.334; fev 3.333; mar 3.333
    const before = { rows: allTransactions(env.db).length, invoices: listInvoices(env.db, cardId).length }
    const r = await call('grao:cards.previewPayment', cardId, 45_000, '2026-12-15')
    expect(r).toEqual({
      ok: true,
      value: {
        movements: [
          { toMonth: '2026-12', cents: 30_000 }, { toMonth: '2027-01', cents: 3_334 }, { toMonth: '2027-02', cents: 3_333 }, { toMonth: '2027-03', cents: 3_333 }
        ],
        unallocatedCents: 5_000
      }
    })
    expect({ rows: allTransactions(env.db).length, invoices: listInvoices(env.db, cardId).length }).toEqual(before)
  })

  test('formas erradas e data depois de hoje são recusadas; cartão que não existe vira "nao-encontrado"', async () => {
    await seed()
    const run = vi.spyOn(env.db, 'run')
    for (const args of [['x', 100, '2026-12-15'], [cardId, '100', '2026-12-15'], [cardId, 1.5, '2026-12-15'], [cardId, 100, '2026-02-30']]) {
      expect(await call('grao:cards.previewPayment', ...args)).toMatchObject({ ok: false })
    }
    expect(await call('grao:cards.previewPayment', cardId, 100, '2026-12-16')).toMatchObject({ ok: false, codes: ['data'] })
    expect(await call('grao:cards.previewPayment', cardId, 0, '2026-12-15')).toMatchObject({ ok: false, codes: ['valor'] })
    expect(await call('grao:cards.previewPayment', 999, 100, '2026-12-15')).toMatchObject({ ok: false, codes: ['nao-encontrado'] })
    expect(run).not.toHaveBeenCalled()
  })
})

describe('transactions.daySums: o total de cada dia da lista, pela API', () => {
  test('soma por dia os pagos (sem transferências; o estorno abate o gasto), também depois de hoje', async () => {
    await ok('grao:transactions.create', { ...env.despesa, date: '2026-12-03', amountCents: 1_000 })
    await ok('grao:transactions.create', { ...compra, kind: 'receita', date: '2026-12-03', amountCents: 300 })
    await ok('grao:transactions.create', { ...env.despesa, status: 'pendente', date: '2026-12-03', amountCents: 77 })
    await ok('grao:transactions.create', { ...env.transf, date: '2026-12-03' })
    await ok('grao:transactions.create', { ...env.despesa, date: '2026-12-20', amountCents: 400 })
    expect(await call('grao:transactions.daySums', '2026-12-01', '2026-12-31')).toEqual([
      { date: '2026-12-03', spentCents: 700, receivedCents: 0, count: 2 },
      { date: '2026-12-20', spentCents: 400, receivedCents: 0, count: 1 }
    ])
    for (const [from, to] of [['2026-12-31', '2026-12-01'], ['2026-02-30', '2026-03-01'], [1, 2], ['2026-01-01', '2026-12-31']]) {
      await expect(call('grao:transactions.daySums', from, to)).rejects.toThrow(/Dados inválidos/)
    }
  })
})

describe('conta fixa de transferência', () => {
  test('cria, gera de uma conta para a outra (paga ou à espera) e não entra em "a pagar" nem nas saídas', async () => {
    const t = { ...conta, kind: 'transferencia', categoryId: null, destAccountId: env.destino.id, description: 'Guardar', startDate: '2026-12-05', amountCents: 30_000 }
    const auto = await ok('grao:recurrences.create', { ...t, auto: true })
    const waits = await ok('grao:recurrences.create', { ...t, auto: false, description: 'Guardar à mão', startDate: '2026-12-10' })
    const rows = allTransactions(env.db).filter((x) => x.recurrence)
    expect(rows.map((x) => [x.recurrence!.id, x.kind, x.status, x.accountId, x.destAccountId])).toEqual(expect.arrayContaining([
      [auto.id, 'transferencia', 'pago', contaId, env.destino.id], [waits.id, 'transferencia', 'pendente', contaId, env.destino.id]
    ]))
    const d = await call('grao:dashboard.get', 'mes', '2026-12-15')
    expect(d).toMatchObject({ expenseCents: 0, incomeCents: 0, monthToPayCents: 0, monthToReceiveCents: 0 })
    expect(await call('grao:recurrences.create', { ...t, destAccountId: contaId })).toMatchObject({ ok: false, codes: ['destino'] })
  })
})
