import { describe, expect, test } from 'vitest'
import { cardPosition, cardsOwed, invoiceState, invoiceViews, isDue, previewPayment } from '@core/cards'
import type { Card, CardFlow, Invoice, InvoiceSums } from '@shared/types'

// Cartão: fechamento 10, vencimento 20, limite 500.000; faturas dez/26 a mar/27 (ids 1 a 4)
const C: Card = { id: 1, name: 'Cartão', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: 1, artKey: null, archived: false }
const invs: Invoice[] = [
  { id: 1, cardId: 1, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20' },
  { id: 2, cardId: 1, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20' },
  { id: 3, cardId: 1, closeMonth: '2027-02', closingDate: '2027-02-10', dueDate: '2027-02-20' },
  { id: 4, cardId: 1, closeMonth: '2027-03', closingDate: '2027-03-10', dueDate: '2027-03-20' }
]
const flows: CardFlow[] = [
  { cardId: 1, closeMonth: '2026-12', upToAsOf: true, cents: 30_000 },  // compra 20/11
  { cardId: 1, closeMonth: '2027-01', upToAsOf: true, cents: 15_000 },  // compra 12/12 de 50,00 + parcela 1/3 de 100,00
  { cardId: 1, closeMonth: '2027-02', upToAsOf: false, cents: 10_000 }, // parcela 2/3
  { cardId: 1, closeMonth: '2027-03', upToAsOf: false, cents: 10_000 }] // parcela 3/3
const sum = (invoiceId: number, purchasesCents: number, creditsCents = 0, paymentsCents = 0): InvoiceSums =>
  ({ invoiceId, purchasesCents, creditsCents, paymentsCents })
const view = (sums: InvoiceSums[], today: string) =>
  invoiceViews(invs.slice(0, 2), sums, today).map(v => [v.previousCents, v.totalCents, v.remainingCents, v.state])

test('devido = fechada não paga + aberta; comprometido = parcelas futuras', () =>
  expect(cardPosition(C, invs, flows, '2026-12-15')).toEqual({ owedCents: 45_000, committedCents: 20_000, availableCents: 435_000, openMonth: '2027-01' }))
test('pagamento parcial: o resto vira saldo anterior e a fatura vence', () => {
  const sums = [sum(1, 30_000, 0, 10_000), sum(2, 15_000)]
  expect(view(sums, '2026-12-15')).toEqual([[0, 30_000, 20_000, 'fechada'], [20_000, 35_000, 35_000, 'aberta']])
  expect(invoiceViews(invs.slice(0, 2), sums, '2026-12-21')[0].state).toBe('vencida')
})
test('pagar a mais deixa crédito na seguinte', () => {
  const sums = [sum(1, 30_000, 0, 40_000), sum(2, 15_000)]
  expect(invoiceViews(invs.slice(0, 2), sums, '2026-12-15').map(v => [v.remainingCents, v.state])).toEqual([[-10_000, 'paga'], [5_000, 'aberta']])
})
test('estorno maior que a fatura: paga ao fechar e crédito na seguinte', () => {
  const sums = [sum(1, 5_000, 8_000), sum(2, 0)]
  expect(invoiceViews(invs.slice(0, 2), sums, '2026-12-11').map(v => [v.totalCents, v.state])).toEqual([[-3_000, 'paga'], [-3_000, 'aberta']])
})
test('fatura aberta já coberta continua aberta até fechar', () => expect(invoiceState(invs[1], 0, '2027-01-09')).toBe('aberta'))
test('cartão arquivado não entra no devido', () =>
  expect(cardsOwed([{ ...C, archived: true }], invs, flows, '2026-12-15')).toEqual({ owedCents: 0, committedCents: 0 }))
test('sem limite informado, disponível é null', () =>
  expect(cardPosition({ ...C, limitCents: 0 }, invs, flows, '2026-12-15').availableCents).toBeNull())

describe('estado da fatura nas bordas', () => {
  test.each([
    ['2026-12-09', 100, 'aberta'], ['2026-12-10', 100, 'fechada'], ['2026-12-20', 100, 'fechada'], ['2026-12-21', 100, 'vencida'],
    ['2026-12-10', 0, 'paga'], ['2026-12-25', 0, 'paga'], ['2026-12-25', -1, 'paga']
  ])('em %s com resto %i é %s', (today, rest, state) => expect(invoiceState(invs[0], rest, today)).toBe(state))
})

describe('faturas', () => {
  test('paga exatamente', () => expect(view([sum(1, 30_000, 0, 30_000), sum(2, 15_000)], '2026-12-15'))
    .toEqual([[0, 30_000, 0, 'paga'], [0, 15_000, 15_000, 'aberta']]))
  test('paga a menos: vence e o resto passa adiante', () => expect(view([sum(1, 30_000, 0, 29_999), sum(2, 0)], '2026-12-25'))
    .toEqual([[0, 30_000, 1, 'vencida'], [1, 1, 1, 'aberta']]))
  test('três pagamentos parciais somam na mesma fatura', () => {
    const sums = [sum(1, 30_000, 0, 10_000 + 5_000 + 15_000), sum(2, 0)]
    expect(view(sums, '2026-12-15')).toEqual([[0, 30_000, 0, 'paga'], [0, 0, 0, 'aberta']])
    expect(view([sum(1, 30_000, 0, 10_000 + 5_000), sum(2, 0)], '2026-12-15')[0]).toEqual([0, 30_000, 15_000, 'fechada'])
  })
  test('crédito acumula por mais de uma fatura e abate compras', () => {
    const v = invoiceViews(invs, [sum(1, 5_000, 8_000), sum(2, 1_000), sum(3, 4_000)], '2027-02-15')
    expect(v.map(x => [x.previousCents, x.totalCents, x.remainingCents, x.state])).toEqual([
      [0, -3_000, -3_000, 'paga'], [-3_000, -2_000, -2_000, 'paga'], [-2_000, 2_000, 2_000, 'fechada'], [2_000, 2_000, 2_000, 'aberta']])
  })
  test('ordena por fechamento e usa zero para fatura sem movimento', () => {
    const v = invoiceViews([invs[1], invs[0]], [], '2026-12-15')
    expect(v.map(x => [x.closeMonth, x.totalCents, x.state])).toEqual([['2026-12', 0, 'paga'], ['2027-01', 0, 'aberta']])
  })
})

describe('devido e comprometido', () => {
  const full: CardFlow[] = [
    { cardId: 1, closeMonth: '2026-11', upToAsOf: true, cents: 12_000 },  // fechada e não paga
    { cardId: 1, closeMonth: '2026-12', upToAsOf: true, cents: 30_000 },  // aberta (asOf 05/12, antes do fechamento)
    { cardId: 1, closeMonth: '2027-01', upToAsOf: false, cents: 7_000 },
    { cardId: 1, closeMonth: '2027-02', upToAsOf: false, cents: 7_000 },
    { cardId: 2, closeMonth: '2026-12', upToAsOf: true, cents: 999_999 }  // outro cartão
  ]
  test('fechada não paga + aberta, e parcelas futuras à parte', () =>
    expect(cardPosition(C, invs, full, '2026-12-05')).toEqual({ owedCents: 42_000, committedCents: 14_000, availableCents: 444_000, openMonth: '2026-12' }))
  test('pagamento da fatura fechada reduz o devido (fluxo negativo)', () =>
    expect(cardPosition(C, invs, [...full, { cardId: 1, closeMonth: '2026-11', upToAsOf: true, cents: -12_000 }], '2026-12-05').owedCents).toBe(30_000))
  test('pagamento antecipado numa fatura futura: o devido cai, o comprometido não muda, o patrimônio fica igual', () => {
    const accountsBefore = 100_000
    const before = cardPosition(C, invs, full, '2026-12-05')
    const pago = [...full, { cardId: 1, closeMonth: '2027-02', upToAsOf: true, cents: -5_000 }]
    const after = cardPosition(C, invs, pago, '2026-12-05')
    expect(after.owedCents).toBe(before.owedCents - 5_000)
    expect(after.committedCents).toBe(before.committedCents)
    expect((accountsBefore - 5_000) - after.owedCents).toBe(accountsBefore - before.owedCents)
    expect(after.availableCents).toBe(before.availableCents! + 5_000)
  })
  test('estorno já feito numa fatura futura também abate o devido; compra movida para a futura segue comprometida', () => {
    const flows: CardFlow[] = [...full,
      { cardId: 1, closeMonth: '2027-01', upToAsOf: true, cents: 4_000 },   // compra de hoje movida para a seguinte
      { cardId: 1, closeMonth: '2027-01', upToAsOf: true, cents: -1_000 }]  // estorno dela
    expect(cardPosition(C, invs, flows, '2026-12-05')).toMatchObject({ owedCents: 41_000, committedCents: 18_000 })
  })
  test('pagamento maior que o devido deixa crédito no devido e nunca torna o comprometido negativo', () => {
    const p = cardPosition(C, invs, [...full, { cardId: 1, closeMonth: '2027-02', upToAsOf: true, cents: -60_000 }], '2026-12-05')
    expect(p).toMatchObject({ owedCents: -18_000, committedCents: 14_000 })
  })
  test('estorno com data futura reduz o comprometido, que pode ficar negativo sem compras futuras', () => {
    const futuro: CardFlow = { cardId: 1, closeMonth: '2027-02', upToAsOf: false, cents: -3_000 }
    expect(cardPosition(C, invs, [futuro], '2026-12-05')).toMatchObject({ owedCents: 0, committedCents: -3_000 })
    expect(cardPosition(C, invs, [...full, futuro], '2026-12-05')).toMatchObject({ owedCents: 42_000, committedCents: 11_000 })
  })
  test('cardsOwed soma só cartões ativos', () => {
    const c2: Card = { ...C, id: 2, archived: false }
    const invs2: Invoice[] = [...invs, { id: 9, cardId: 2, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20' }]
    expect(cardsOwed([C, c2, { ...C, id: 3, archived: true }], invs2, full, '2026-12-05')).toEqual({ owedCents: 42_000 + 999_999, committedCents: 14_000 })
  })
  test('cartão arquivado com devido não entra', () =>
    expect(cardsOwed([{ ...C, archived: true }], invs, full, '2026-12-05')).toEqual({ owedCents: 0, committedCents: 0 }))
  test('sem cartões, nada', () => expect(cardsOwed([], invs, full, '2026-12-05')).toEqual({ owedCents: 0, committedCents: 0 }))
})

describe('fatura que passou o resto para a seguinte (rolledOver)', () => {
  const brief = (sums: InvoiceSums[], today: string, n = 3) =>
    invoiceViews(invs.slice(0, n), sums, today).map(v => [v.closeMonth, v.remainingCents, v.state, v.rolledOver, v.rolledToMonth])

  test('três faturas seguidas sem pagar: só a fechada mais recente vence; as outras passaram o resto adiante', () => {
    const sums = [sum(1, 30_000), sum(2, 10_000), sum(3, 5_000)]
    expect(brief(sums, '2027-02-15')).toEqual([
      ['2026-12', 30_000, 'fechada', true, '2027-01'], ['2027-01', 40_000, 'fechada', true, '2027-02'], ['2027-02', 45_000, 'fechada', false, null]
    ])
    expect(brief(sums, '2027-02-21').map(r => r[2])).toEqual(['fechada', 'fechada', 'vencida'])
    expect(invoiceViews(invs.slice(0, 3), sums, '2027-02-21').filter(isDue).map(v => v.closeMonth)).toEqual(['2027-02'])
  })

  test('crédito no meio: a seguinte fica paga e a de antes continua passada adiante', () => {
    const sums = [sum(1, 30_000, 0, 20_000), sum(2, 0, 15_000), sum(3, 2_000)]
    expect(brief(sums, '2027-02-15')).toEqual([
      ['2026-12', 10_000, 'fechada', true, '2027-01'], ['2027-01', -5_000, 'paga', false, null], ['2027-02', -3_000, 'paga', false, null]
    ])
  })

  test('a marca vira exatamente quando a seguinte fecha', () => {
    const sums = [sum(1, 30_000, 0, 10_000), sum(2, 4_000)]
    expect(brief(sums, '2027-01-09', 2)).toEqual([['2026-12', 20_000, 'vencida', false, null], ['2027-01', 24_000, 'aberta', false, null]])
    expect(brief(sums, '2027-01-10', 2)).toEqual([['2026-12', 20_000, 'fechada', true, '2027-01'], ['2027-01', 24_000, 'fechada', false, null]])
  })

  test('o devido de cardPosition não depende disso', () => {
    const sums = [sum(1, 30_000), sum(2, 15_000)]
    const views = invoiceViews(invs, sums, '2027-01-15')
    expect(cardPosition(C, views, flows, '2027-01-15')).toEqual(cardPosition(C, invs, flows, '2027-01-15'))
  })
})

describe('para onde foi cada abatimento (allocations, settledOn)', () => {
  const M = ['2026-11', '2026-12', '2027-01', '2027-02', '2027-03']
  const I: Invoice[] = M.map((m, k) => ({ id: k + 1, cardId: 1, closeMonth: m, closingDate: `${m}-10`, dueDate: `${m}-20` }))
  const id = (m: string) => M.indexOf(m) + 1
  const s = (m: string, purchasesCents: number, laterPurchasesCents = 0, creditsCents = 0, paymentsCents = 0): InvoiceSums =>
    ({ invoiceId: id(m), purchasesCents, laterPurchasesCents, creditsCents, paymentsCents })
  const c = (m: string, kind: 'pagamento' | 'estorno', date: string, cents: number) => ({ invoiceId: id(m), kind, date, cents })
  const of = (views: ReturnType<typeof invoiceViews>, m: string) => views.find((v) => v.closeMonth === m)!

  test('exemplo da revisão: compra com data futura na aberta não segura o pagamento', () => {
    const v = invoiceViews(I, [s('2027-01', 30_000, 10_000, 0, 25_000), s('2027-02', 20_000)], '2027-01-05',
      [c('2027-01', 'pagamento', '2027-01-05', 25_000)])
    expect(of(v, '2027-01')).toMatchObject({
      countedPurchasesCents: 20_000, laterPurchasesCents: 10_000, ownRemainingCents: 0, settledOn: null, // aberta: sem "paga em"
      allocations: [
        { kind: 'pagamento', fromMonth: '2027-01', toMonth: '2027-01', cents: 20_000 },
        { kind: 'pagamento', fromMonth: '2027-01', toMonth: '2027-02', cents: 5_000 }
      ]
    })
    expect(of(v, '2027-02')).toMatchObject({
      countedPurchasesCents: 20_000, ownRemainingCents: 15_000, settledOn: null,
      allocations: [{ kind: 'pagamento', fromMonth: '2027-01', toMonth: '2027-02', cents: 5_000 }]
    })
  })

  test('pagamento na aberta quita duas fechadas, da mais antiga para a mais nova', () => {
    const v = invoiceViews(I, [s('2026-11', 10_000), s('2026-12', 20_000), s('2027-01', 0, 0, 0, 25_000)], '2026-12-15',
      [c('2027-01', 'pagamento', '2026-12-15', 25_000)])
    expect(of(v, '2026-11')).toMatchObject({ ownRemainingCents: 0, settledOn: '2026-12-15' })
    expect(of(v, '2026-12')).toMatchObject({ ownRemainingCents: 5_000, settledOn: null, dueCents: 5_000 })
    expect(of(v, '2027-01').allocations).toEqual([
      { kind: 'pagamento', fromMonth: '2027-01', toMonth: '2026-11', cents: 10_000 },
      { kind: 'pagamento', fromMonth: '2027-01', toMonth: '2026-12', cents: 15_000 }
    ])
  })

  test('estorno maior que toda a dívida: usa o que dá e o resto fica de crédito', () => {
    const v = invoiceViews(I, [s('2026-11', 10_000), s('2026-12', 5_000, 0, 50_000), s('2027-01', 3_000)], '2026-12-15',
      [c('2026-12', 'estorno', '2026-12-01', 50_000)])
    expect(of(v, '2026-12').allocations).toEqual([
      { kind: 'estorno', fromMonth: '2026-12', toMonth: '2026-11', cents: 10_000 },
      { kind: 'estorno', fromMonth: '2026-12', toMonth: '2026-12', cents: 5_000 },
      { kind: 'estorno', fromMonth: '2026-12', toMonth: '2027-01', cents: 3_000 }
    ])
    expect(v.map((x) => x.ownRemainingCents)).toEqual([0, 0, 0, 0, 0])
  })

  test('em ordem de data: estorno lançado numa fatura futura quita a mais antiga que ainda deve', () => {
    const v = invoiceViews(I, [s('2026-11', 4_000), s('2026-12', 9_000, 0, 3_000, 5_000), s('2027-02', 0, 0, 2_000)], '2026-12-15', [
      c('2026-12', 'estorno', '2026-12-12', 3_000), c('2026-12', 'pagamento', '2026-12-11', 5_000), c('2027-02', 'estorno', '2026-12-14', 2_000)
    ])
    expect(of(v, '2026-11')).toMatchObject({
      settledOn: '2026-12-11', allocations: [{ kind: 'pagamento', fromMonth: '2026-12', toMonth: '2026-11', cents: 4_000 }]
    })
    expect(of(v, '2026-12')).toMatchObject({ ownRemainingCents: 3_000, settledOn: null, allocations: [
      { kind: 'pagamento', fromMonth: '2026-12', toMonth: '2026-11', cents: 4_000 },
      { kind: 'pagamento', fromMonth: '2026-12', toMonth: '2026-12', cents: 1_000 },
      { kind: 'estorno', fromMonth: '2026-12', toMonth: '2026-12', cents: 3_000 },
      { kind: 'estorno', fromMonth: '2027-02', toMonth: '2026-12', cents: 2_000 }
    ] })
    expect(of(v, '2027-02').allocations).toEqual([{ kind: 'estorno', fromMonth: '2027-02', toMonth: '2026-12', cents: 2_000 }])
  })

  test('exemplo da revisão: um estorno de data posterior não reescreve o "paga em" nem o extrato de antes', () => {
    const I2: Invoice[] = ['2026-10', '2026-11', '2026-12', '2027-01'].map((m, k) => ({ id: k + 1, cardId: 1, closeMonth: m, closingDate: `${m}-10`, dueDate: `${m}-20` }))
    const sums = (refund: number) => [
      { invoiceId: 1, purchasesCents: 4_000, creditsCents: 0, paymentsCents: 0 },
      { invoiceId: 2, purchasesCents: 0, creditsCents: refund, paymentsCents: 0 },
      { invoiceId: 3, purchasesCents: 0, creditsCents: 0, paymentsCents: 4_000 }
    ]
    const pay = { invoiceId: 3, kind: 'pagamento' as const, date: '2026-11-05', cents: 4_000, id: 10 }
    const before = invoiceViews(I2, sums(0), '2026-12-11', [pay])
    const after = invoiceViews(I2, sums(3_000), '2026-12-15', [pay, { invoiceId: 2, kind: 'estorno', date: '2026-12-12', cents: 3_000, id: 11 }])
    for (const v of [before, after]) {
      expect(v[0]).toMatchObject({ settledOn: '2026-11-05', allocations: [{ kind: 'pagamento', fromMonth: '2026-12', toMonth: '2026-10', cents: 4_000 }] })
    }
    expect(after[1]).toMatchObject({ unallocatedCents: 3_000, allocations: [] }) // sem outra dívida: fica de crédito
    expect(after.map((x) => [x.ownRemainingCents, x.dueCents, x.remainingCents]))
      .toEqual(invoiceViews(I2, sums(3_000), '2026-12-15').map((x) => [x.ownRemainingCents, x.dueCents, x.remainingCents]))
  })

  test('pagamento extra numa fatura já quitada não muda o "paga em"', () => {
    const base = [c('2026-12', 'pagamento', '2026-12-12', 10_000)]
    const sums = (extra: number) => [s('2026-11', 10_000), s('2026-12', 0, 0, 0, 10_000 + extra)]
    const one = invoiceViews(I, sums(0), '2026-12-15', base)
    const two = invoiceViews(I, sums(5_000), '2026-12-15', [...base, c('2026-12', 'pagamento', '2026-12-14', 5_000)])
    expect(of(one, '2026-11').settledOn).toBe('2026-12-12')
    expect(of(two, '2026-11').settledOn).toBe('2026-12-12')
    expect(of(two, '2026-12')).toMatchObject({ unallocatedCents: 5_000 })
  })

  test('estorno e pagamento no mesmo dia: a ordem em que chegam não muda nada (estorno primeiro)', () => {
    const list = [c('2026-12', 'pagamento', '2026-12-12', 6_000), c('2026-12', 'estorno', '2026-12-12', 3_000)]
    const sums = [s('2026-11', 5_000), s('2026-12', 2_000, 0, 3_000, 6_000)]
    const a = invoiceViews(I, sums, '2026-12-15', list)
    const b = invoiceViews(I, sums, '2026-12-15', [...list].reverse())
    expect(a).toEqual(b)
    expect(of(a, '2026-11').allocations).toEqual([
      { kind: 'estorno', fromMonth: '2026-12', toMonth: '2026-11', cents: 3_000 },
      { kind: 'pagamento', fromMonth: '2026-12', toMonth: '2026-11', cents: 2_000 }
    ])
    expect(of(a, '2026-12')).toMatchObject({ unallocatedCents: 2_000, settledOn: '2026-12-12' })
  })

  test('estorno ou pagamento com data depois de hoje aparece à parte e não abate', () => {
    const v = invoiceViews(I, [{ ...s('2026-12', 5_000), laterCreditsCents: 1_000 }], '2026-12-15', [])
    expect(of(v, '2026-12')).toMatchObject({ laterCreditsCents: 1_000, ownRemainingCents: 5_000, unallocatedCents: 0 })
  })

  test('sem a lista de abatimentos: mesma conta, sem datas; totais iguais com ou sem a lista', () => {
    const sums = [s('2026-11', 10_000), s('2026-12', 20_000), s('2027-01', 0, 0, 0, 25_000)]
    const withList = invoiceViews(I, sums, '2026-12-15', [c('2027-01', 'pagamento', '2026-12-15', 25_000)])
    const without = invoiceViews(I, sums, '2026-12-15')
    expect(without.map((v) => v.allocations)).toEqual(withList.map((v) => v.allocations))
    expect(without.map((v) => v.settledOn)).toEqual([null, null, null, null, null])
    const totals = (vs: typeof without) => vs.map((v) => [v.remainingCents, v.dueCents, v.ownRemainingCents, v.state])
    expect(totals(without)).toEqual(totals(withList))
  })
})

describe('previewPayment: para onde iria um pagamento (a regra das faturas, sem gravar)', () => {
  // Hoje 15/12: dez fechada (30.000), jan aberta (15.000), fev e mar futuras (10.000 cada).
  const sums = [sum(1, 30_000), sum(2, 15_000), sum(3, 10_000), sum(4, 10_000)]
  test('o que vence agora primeiro, depois as parcelas das seguintes, e só o resto é crédito', () => {
    expect(previewPayment(invs, sums, '2026-12-15', [], { invoiceId: 1, date: '2026-12-15', cents: 70_000 })).toEqual({
      movements: [{ toMonth: '2026-12', cents: 30_000 }, { toMonth: '2027-01', cents: 15_000 }, { toMonth: '2027-02', cents: 10_000 }, { toMonth: '2027-03', cents: 10_000 }],
      unallocatedCents: 5_000
    })
  })
  test('pagamentos que já existem vêm antes: o novo começa de onde eles pararam', () => {
    const credits = [{ invoiceId: 1, kind: 'pagamento' as const, date: '2026-12-11', cents: 40_000, id: 7 }]
    const paid = [sum(1, 30_000, 0, 40_000), sum(2, 15_000), sum(3, 10_000), sum(4, 10_000)]
    expect(previewPayment(invs, paid, '2026-12-15', credits, { invoiceId: 2, date: '2026-12-15', cents: 20_000 })).toEqual({
      movements: [{ toMonth: '2027-01', cents: 5_000 }, { toMonth: '2027-02', cents: 10_000 }, { toMonth: '2027-03', cents: 5_000 }],
      unallocatedCents: 0
    })
  })
  test('nada a abater: tudo fica de crédito; as faturas de verdade não mudam', () => {
    const credits = [{ invoiceId: 1, kind: 'pagamento' as const, date: '2026-12-11', cents: 65_000, id: 7 }]
    const paid = [sum(1, 30_000, 0, 65_000), sum(2, 15_000), sum(3, 10_000), sum(4, 10_000)]
    const before = invoiceViews(invs, paid, '2026-12-15', credits)
    expect(previewPayment(invs, paid, '2026-12-15', credits, { invoiceId: 2, date: '2026-12-15', cents: 1_000 })).toEqual({ movements: [], unallocatedCents: 1_000 })
    expect(invoiceViews(invs, paid, '2026-12-15', credits)).toEqual(before)
  })
})
