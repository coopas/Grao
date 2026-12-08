import { buy, type Scenario } from '../scenario'

export default function run(s: Scenario): void {
  s.at('2026-10-20')
  const conta = s.ok('accounts.create', { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000_000 })
  const reserva = s.ok('accounts.create', { name: 'Reserva', type: 'poupanca', initialBalanceCents: 50_000 })
  const mercado = s.cat('Mercado')
  const reembolso = s.cat('Reembolso', 'receita')
  const card = s.ok('cards.create', { name: 'Nubank', limitCents: 200_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
  const other = s.ok('cards.create', { name: 'Inter', limitCents: 100_000, closingDay: 25, dueDay: 5, payAccountId: null, artKey: null })

  /** Leitura completa do cartão depois de cada passo. */
  const look = () => {
    s.read('cards.list')
    return s.ok('cards.invoices', card.id) as { id: number; closeMonth: string; dueCents: number }[]
  }
  const inv = (month: string) => look().find((v) => v.closeMonth === month)!.id
  /** A prévia logo antes do pagamento, com os mesmos valores. */
  const pay = (month: string, cents: number, date: string, accountId = conta.id) => {
    const invoiceId = inv(month)
    s.ok('cards.previewPayment', card.id, cents, date)
    const t = s.ok('cards.pay', { cardId: card.id, invoiceId, accountId, amountCents: cents, date })
    look()
    return t
  }

  s.ok('transactions.create', buy(card.id, mercado, { date: '2026-10-05', amountCents: 12_000, description: 'Outubro' }))
  s.ok('transactions.create', buy(card.id, mercado, { date: '2026-10-15', amountCents: 3_000, description: 'Novembro 1' }))
  s.ok('transactions.create', buy(card.id, mercado, { date: '2026-10-18', amountCents: 2_000, description: 'Novembro 2' }))
  s.ok('transactions.create', buy(card.id, mercado, { date: '2026-10-19', amountCents: 9_001, installments: 3, description: 'Parcelada' }))
  s.ok('transactions.create', buy(other.id, mercado, { date: '2026-10-19', amountCents: 4_000, description: 'No outro' }))
  look()
  s.ok('cards.previewPayment', card.id, 1, '2026-10-20')
  s.ok('cards.previewPayment', card.id, 100_000, '2026-10-20')
  s.ok('cards.previewPayment', other.id, 4_000, '2026-10-20')

  // Pagamento cheio da fechada (outubro fechou em 10/10).
  s.at('2026-10-25')
  pay('2026-10', 12_000, '2026-10-25')

  // Novembro fecha em 10/11: parcial, depois a mais (vira adiantado nas parcelas e crédito).
  s.at('2026-11-12')
  look()
  pay('2026-11', 2_000, '2026-11-12')
  pay('2026-11', 20_000, '2026-11-12') // mesmo dia: desempate pelo id
  s.read('dashboard.get', 'mes', '2026-11-12')

  // Estorno antes e depois de um pagamento no mesmo dia; estorno maior que as compras.
  s.at('2026-11-20')
  s.ok('transactions.create', buy(card.id, mercado, { date: '2026-11-15', amountCents: 6_000, description: 'Dezembro' }))
  s.ok('transactions.create', buy(card.id, mercado, { kind: 'receita', date: '2026-11-20', amountCents: 500, description: 'Estorno antes' }))
  pay('2026-12', 1_000, '2026-11-20')
  s.ok('transactions.create', buy(card.id, mercado, { kind: 'receita', date: '2026-11-20', amountCents: 700, description: 'Estorno depois' }))
  look()
  s.ok('transactions.create', buy(card.id, mercado, { kind: 'receita', date: '2026-11-19', amountCents: 50_000, description: 'Estorno grande' }))
  look()
  s.read('dashboard.get', 'mes', '2026-11-20')
  s.read('calendar.get', '2026-11-01', '2026-12-31', { days: true })

  // Estorno antigo, gravado com categoria de receita (o app de antes deixava): continua valendo.
  const legacy = s.ok('transactions.create', buy(card.id, mercado, { kind: 'receita', date: '2026-11-18', amountCents: 1_100, description: 'Estorno de antes' }))
  s.sql(`UPDATE transactions SET category_id = ${reembolso} WHERE id = ${legacy.id}`)
  look()
  s.read('dashboard.get', 'mes', '2026-11-20')
  s.ok('transactions.update', legacy.id, { ...buy(card.id, reembolso), kind: 'receita', date: '2026-11-18', amountCents: 1_200, description: 'Estorno de antes editado' })
  s.refused(['categoria'], 'transactions.create', buy(card.id, reembolso, { kind: 'receita', date: '2026-11-18' }))

  // Adiantado numa fatura futura com uma compra de data futura na aberta; pagamento com data retroativa.
  s.at('2026-11-25')
  s.ok('transactions.create', buy(card.id, mercado, { date: '2026-12-05', amountCents: 4_500, description: 'Compra com data futura' }))
  look()
  pay('2027-01', 8_000, '2026-11-25')
  pay('2026-12', 300, '2026-11-01') // retroativo: entra na fila pela data
  s.ok('cards.pay', { cardId: card.id, invoiceId: inv('2026-12'), accountId: reserva.id, amountCents: 400, date: '2026-11-25' })
  s.ok('cards.pay', { cardId: card.id, invoiceId: inv('2026-12'), accountId: reserva.id, amountCents: 400, date: '2026-11-25' })
  look()

  // Recusas.
  s.refused(['valor'], 'cards.previewPayment', card.id, 0, '2026-11-25')
  s.refused(['valor', 'data'], 'cards.previewPayment', card.id, 100_000_000_000, '2026-11-26')
  s.refused(['data'], 'cards.previewPayment', card.id, 100, '2026-11-26')
  s.refused(['nao-encontrado'], 'cards.previewPayment', 9_999, 100, '2026-11-25')
  s.refused(['data'], 'cards.pay', { cardId: card.id, invoiceId: inv('2026-12'), accountId: conta.id, amountCents: 100, date: '2026-11-26' })
  s.refused(['valor'], 'cards.pay', { cardId: card.id, invoiceId: inv('2026-12'), accountId: conta.id, amountCents: 0, date: '2026-11-25' })
  s.refused(['cartao', 'fatura'], 'cards.pay', { cardId: 9_999, invoiceId: inv('2026-12'), accountId: conta.id, amountCents: 100, date: '2026-11-25' })
  const otherInv = (s.ok('cards.invoices', other.id) as { id: number }[])[0].id
  s.refused(['fatura'], 'cards.pay', { cardId: card.id, invoiceId: otherInv, accountId: conta.id, amountCents: 100, date: '2026-11-25' })
  s.ok('accounts.update', reserva.id, { archived: true })
  s.refused(['conta'], 'cards.pay', { cardId: card.id, invoiceId: inv('2026-12'), accountId: reserva.id, amountCents: 100, date: '2026-11-25' })
  s.refused(['valor', 'conta', 'fatura'], 'cards.pay', { cardId: card.id, invoiceId: 9_999, accountId: reserva.id, amountCents: 100_000_000_000, date: '2026-11-25' })

  // Desfazer um pagamento (mesmo id) e editar um pagamento (recusado: exclua e pague de novo).
  const p = pay('2026-12', 2_500, '2026-11-25')
  s.refused(['fatura'], 'transactions.update', p.id, { ...buy(card.id, mercado), date: '2026-11-25' })
  s.ok('transactions.remove', p.id)
  look()
  s.ok('transactions.restore', p)
  look()
  s.refused(['fatura'], 'transactions.restore', { ...p, id: 7_000, invoiceId: otherInv })

  // Três fechamentos sem pagar: a que passou adiante, vencida, a pagar.
  for (const day of ['2026-12-10', '2026-12-11', '2026-12-20', '2026-12-21', '2027-01-11', '2027-01-21', '2027-02-11', '2027-02-21', '2027-03-25']) {
    s.at(day)
    look()
    s.read('dashboard.get', 'mes', day)
  }
  s.read('calendar.get', '2027-01-01', '2027-03-03', { days: true })
  pay('2027-03', 1_000, '2027-03-25')
  pay('2027-02', 100_000, '2027-03-25')
  s.ok('transactions.create', buy(card.id, mercado, { date: '2027-03-25', amountCents: 2_000, description: 'Depois de quitar' }))
  look()

  // Cartão arquivado: a conta continua (pagar ainda vale), a posição zera.
  s.ok('cards.update', card.id, { archived: true })
  look()
  s.ok('cards.pay', { cardId: card.id, invoiceId: inv('2027-04'), accountId: conta.id, amountCents: 2_000, date: '2027-03-25' })
  look()
  s.ok('cards.update', card.id, { archived: false })
  look()
  s.read('accounts.list')

  // Estorno e pagamento no MESMO dia e na MESMA fatura, nas duas ordens de lançamento (um cartão para cada
  // ordem), com uma fatura mais antiga ainda devendo: o estorno vem antes do pagamento, depois a posição da
  // fatura e a ordem de chegada. E a prévia de um pagamento no mesmo dia de outro já lançado nela.
  for (const [name, refundFirst] of [['Mesmo dia: estorno primeiro', true], ['Mesmo dia: pagamento primeiro', false]] as const) {
    const c = s.ok('cards.create', { name, limitCents: 100_000, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
    s.ok('transactions.create', buy(c.id, mercado, { date: '2027-03-05', amountCents: 4_000, description: 'Março, ainda devendo' }))
    s.ok('transactions.create', buy(c.id, mercado, { date: '2027-03-12', amountCents: 10_000, description: 'Abril 1' }))
    s.ok('transactions.create', buy(c.id, mercado, { date: '2027-03-13', amountCents: 5_000, description: 'Abril 2' }))
    const views = s.ok('cards.invoices', c.id) as { id: number; closeMonth: string }[]
    const april = views.find((v) => v.closeMonth === '2027-04')!.id
    const refund = () => s.ok('transactions.create', buy(c.id, mercado, { kind: 'receita', date: '2027-03-20', amountCents: 2_000, description: 'Estorno do dia 20' }))
    const payment = (cents: number) => {
      s.ok('cards.previewPayment', c.id, cents, '2027-03-20')
      s.ok('cards.pay', { cardId: c.id, invoiceId: april, accountId: conta.id, amountCents: cents, date: '2027-03-20' })
    }
    if (refundFirst) {
      refund()
      payment(3_000)
    } else {
      payment(3_000)
      refund()
    }
    s.read('cards.list')
    s.ok('cards.invoices', c.id)
    payment(1_000) // a prévia já encontra um pagamento do mesmo dia na mesma fatura
    s.ok('cards.invoices', c.id)
  }
}
