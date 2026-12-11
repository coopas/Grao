import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { formatBRL } from '../../../src/shared/money'
import type { CardSummary, GraoApi } from '../../../src/shared/api'
import type { InvoiceView, Transaction } from '../../../src/shared/types'

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn() },
  categories: { list: vi.fn() },
  cards: { list: vi.fn(), invoices: vi.fn(), pay: vi.fn(), previewPayment: vi.fn(), installments: vi.fn(async () => []) },
  transactions: {
    list: vi.fn(), remove: vi.fn(), restore: vi.fn(), removeGroup: vi.fn(), restoreMany: vi.fn(), move: vi.fn()
  },
  // As linhas leem as contas fixas (o "2 de 3" de uma cobrança de conta com fim).
  recurrences: { list: vi.fn(async (): Promise<unknown[]> => []) }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { invoiceTitle } from '../../../src/renderer/features/invoice/invoiceText'
import { invoiceStatement } from '../../../src/renderer/features/invoice/statement'
import { closeCard, openCard } from '../../../src/renderer/nav'
import { queryClient } from '../../../src/renderer/queries'
import { Cartoes } from '../../../src/renderer/screens/Cartoes'
import { ToastProvider } from '../../../src/renderer/ui/Toast'



const grao = (window as unknown as { grao: Partial<GraoApi> }).grao
grao.accounts = api.accounts as unknown as GraoApi['accounts']
grao.categories = api.categories as unknown as GraoApi['categories']
grao.people = { list: vi.fn(async () => []) } as unknown as GraoApi['people']
grao.cards = api.cards as unknown as GraoApi['cards']
grao.transactions = api.transactions as unknown as GraoApi['transactions']
grao.recurrences = api.recurrences as unknown as GraoApi['recurrences']

const nubank = { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 100_000, archived: false, balanceCents: 100_000 }

function invoice(over: Partial<InvoiceView>): InvoiceView {
  return {
    id: 11, cardId: 1, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20',
    purchasesCents: 0, creditsCents: 0, paymentsCents: 0, previousCents: 0, totalCents: 0, remainingCents: 0,
    ownRemainingCents: 0, dueCents: 0, state: 'aberta', rolledOver: false, rolledToMonth: null,
    countedPurchasesCents: over.purchasesCents ?? 0, laterPurchasesCents: 0, allocations: [], settledOn: null,
    unallocatedCents: 0, laterCreditsCents: 0,
    ...over
  }
}

/** Um movimento da regra (dívida mais antiga primeiro), como a API manda. */
const mov = (kind: 'pagamento' | 'estorno', fromMonth: string, toMonth: string, cents: number) => ({ kind, fromMonth, toMonth, cents })

/** Hoje 15/12/2026: dezembro fechou dia 10 (vence 20), janeiro está aberta, fevereiro é prevista. */
const dez = invoice({
  id: 11, purchasesCents: 85_230, paymentsCents: 40_000, totalCents: 85_230, remainingCents: 45_230,
  ownRemainingCents: 45_230, dueCents: 45_230, state: 'fechada', allocations: [mov('pagamento', '2026-12', '2026-12', 40_000)]
})
const jan = invoice({
  id: 12, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20', previousCents: 45_230,
  purchasesCents: 28_990, totalCents: 74_220, remainingCents: 74_220, ownRemainingCents: 28_990, dueCents: 28_990
})
const fev = invoice({
  id: 13, closeMonth: '2027-02', closingDate: '2027-02-10', dueDate: '2027-02-20', previousCents: 74_220,
  purchasesCents: 20_000, totalCents: 94_220, remainingCents: 94_220, ownRemainingCents: 20_000
})
const pagaDez = {
  ...dez, paymentsCents: 85_230, remainingCents: 0, ownRemainingCents: 0, dueCents: 0, state: 'paga' as const,
  allocations: [mov('pagamento', '2026-12', '2026-12', 85_230)], settledOn: '2026-12-11'
}

function tx(over: Partial<Transaction>): Transaction {
  return {
    id: 1, kind: 'despesa', status: 'pago', date: '2026-12-12', amountCents: 8_990, accountId: null, cardId: 1,
    destAccountId: null, destCardId: null, invoiceId: 12, invoiceMoved: false, installment: null, recurrence: null,
    categoryId: null, description: 'Pizza', notes: '', tags: [],
    ...over
  }
}

const pizza = tx({ id: 21 })
const casaco = tx({ id: 22, description: 'Casaco', amountCents: 20_000, installment: { group: 5, number: 2, count: 6 } })
const casaco3 = tx({ id: 24, description: 'Casaco', amountCents: 20_000, invoiceId: 13, date: '2027-01-06', installment: { group: 5, number: 3, count: 6 } })
const estorno = tx({ id: 23, kind: 'receita', description: 'Estorno da loja', amountCents: 3_000 })
const pagamento = tx({
  id: 30, kind: 'transferencia', accountId: 1, cardId: null, destCardId: 1, invoiceId: 11, amountCents: 40_000,
  date: '2026-12-11', description: 'Pagamento da fatura · Roxinho'
})
const paid = (id: number, cents: number) => tx({ id, kind: 'transferencia', destCardId: 1, cardId: null, accountId: 1, amountCents: cents })

function card(over: Partial<CardSummary> = {}): CardSummary {
  return {
    id: 1, name: 'Roxinho', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: 1, artKey: null, archived: false,
    position: { owedCents: 74_220, committedCents: 20_000, availableCents: 405_780, openMonth: '2027-01' },
    current: jan, due: dez, unallocatedCents: 0, advanceCents: 0,
    ...over
  }
}

let invoices: InvoiceView[] = []
let rows: Transaction[] = []

function renderDetail(c: CardSummary = card()) {
  api.cards.list.mockResolvedValue([c])
  openCard(c.id)
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Cartoes />
      </ToastProvider>
    </QueryClientProvider>
  )
}

const panel = (name: string) => screen.findByRole('region', { name })
const strip = () => screen.findByRole('navigation', { name: 'Faturas do cartão' })
const pick = async (name: string) => userEvent.click(within(await strip()).getByRole('button', { name }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 15, 12))
  queryClient.clear()
  closeCard()
  invoices = [dez, jan, fev]
  rows = [pizza, casaco, estorno, pagamento, casaco3]
  api.accounts.list.mockReset().mockResolvedValue([nubank])
  api.categories.list.mockReset().mockResolvedValue([])
  api.cards.invoices.mockReset().mockImplementation(async () => ({ ok: true, value: invoices }))
  api.cards.pay.mockReset()
  api.cards.previewPayment.mockReset().mockImplementation(async () => ({ ok: true, value: { movements: [], unallocatedCents: 0 } }))
  api.transactions.list.mockReset().mockImplementation(async (f: { invoiceId?: number; cardId?: number; kind?: string }) => {
    const found = rows.filter(
      (r) => (f.invoiceId === undefined || r.invoiceId === f.invoiceId) && (f.cardId === undefined || r.cardId === f.cardId) &&
        (f.kind === undefined || r.kind === f.kind)
    )
    return { rows: found, total: found.length }
  })
  for (const fn of Object.values(api.transactions)) if (fn !== api.transactions.list) fn.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

test('nome da fatura pelo mês do vencimento, com o ano só se for outro', () => {
  expect(invoiceTitle({ dueDate: '2027-01-05' }, '2026-12-15')).toBe('Fatura de janeiro de 2027')
  expect(invoiceTitle({ dueDate: '2026-12-20' }, '2026-12-15')).toBe('Fatura de dezembro')
})

// Os cenários das contas (o exemplo do revisor, duas antigas devendo, pagamento a mais com crédito,
// estorno com data futura): cada um é uma lista de faturas como a API manda, coerente consigo mesma.
const out = (id: number, closeMonth: string, dueDate: string, over: Partial<InvoiceView>) =>
  invoice({ id, closeMonth, closingDate: `${closeMonth}-10`, dueDate, state: 'fechada', ...over })
/** O exemplo do revisor: janeiro 300,00 (100,00 com data futura), pagamento de 250,00 nela; fevereiro 200,00. */
const adiantado = [
  invoice({
    id: 12, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20', purchasesCents: 30_000,
    countedPurchasesCents: 20_000, laterPurchasesCents: 10_000, paymentsCents: 25_000,
    allocations: [mov('pagamento', '2027-01', '2027-01', 20_000), mov('pagamento', '2027-01', '2027-02', 5_000)]
  }),
  invoice({
    id: 13, closeMonth: '2027-02', closingDate: '2027-02-10', dueDate: '2027-02-20', purchasesCents: 20_000,
    ownRemainingCents: 15_000, allocations: [mov('pagamento', '2027-01', '2027-02', 5_000)]
  })
]
const duasDevendo = [
  out(9, '2026-10', '2026-10-20', { purchasesCents: 10_000, ownRemainingCents: 10_000, rolledOver: true, rolledToMonth: '2026-11' }),
  out(10, '2026-11', '2026-11-20', { purchasesCents: 30_000, paymentsCents: 10_000, ownRemainingCents: 20_000, rolledOver: true, rolledToMonth: '2026-12', allocations: [mov('pagamento', '2026-11', '2026-11', 10_000)] }),
  { ...dez, dueCents: 75_230 },
  jan
]
const credito = [
  { ...pagaDez },
  invoice({
    id: 12, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20', purchasesCents: 28_990, paymentsCents: 50_000,
    unallocatedCents: 21_010, allocations: [mov('pagamento', '2027-01', '2027-01', 28_990)]
  })
]
const estornoFuturo = [{ ...jan, laterCreditsCents: 3_000 }]

test('as duas contas de cada fatura fecham, e as linhas somam até o resultado', () => {
  for (const [all, openMonth] of [
    [[dez, jan, fev], '2027-01'], [adiantado, '2027-01'], [duasDevendo, '2027-01'], [credito, '2027-01'], [estornoFuturo, '2027-01']
  ] as [InvoiceView[], string][]) {
    for (const inv of all) {
      const into = inv.allocations.filter((m) => m.toMonth === inv.closeMonth).reduce((n, m) => n + m.cents, 0)
      const outOf = inv.allocations.filter((m) => m.fromMonth === inv.closeMonth).reduce((n, m) => n + m.cents, 0)
      expect(inv.countedPurchasesCents - into).toBe(inv.ownRemainingCents)
      expect(inv.creditsCents + inv.paymentsCents).toBe(outOf + inv.unallocatedCents)
      const st = invoiceStatement(inv, all, openMonth, '2026-12-15')
      const sum = st.lines.reduce((n, l) => n + l.cents, 0)
      if (st.result.kind !== 'credito') expect(sum).toBe(st.result.cents)
      if (st.sent) expect(st.sent.lines.reduce((n, l) => n + l.cents, 0)).toBe(st.sent.total)
    }
  }
})

test('o exemplo do revisor: compra com data futura à parte e a sobra do pagamento em fevereiro', async () => {
  invoices = adiantado
  rows = []
  renderDetail(card({ current: adiantado[0], due: null }))
  const j = await panel('Fatura de janeiro de 2027')
  expect(j).toHaveTextContent('Compras desta faturaR$ 200,00')
  expect(j).toHaveTextContent('Pagamentos− R$ 200,00')
  expect(j).toHaveTextContent('Até agoraR$ 0,00')
  expect(j).toHaveTextContent('Compras com data depois de hoje · R$ 100,00 · ainda não contam')
  const sent = j.querySelector('[aria-label="Estornos e pagamentos lançados nesta fatura"]') as HTMLElement
  expect(sent).toHaveTextContent('Estornos e pagamentos lançados nesta fatura− R$ 250,00')
  expect(sent).toHaveTextContent('Usados nesta fatura− R$ 200,00')
  expect(sent).toHaveTextContent('Sobra que já abate a fatura de fevereiro de 2027o pagamento passou das compras que já contam nesta fatura− R$ 50,00')
  expect(j).not.toHaveTextContent('Fica para depois')
  expect(j).not.toHaveTextContent('Crédito')
  await pick('Fatura de fevereiro de 2027, prevista')
  const f = await panel('Fatura de fevereiro de 2027')
  expect(f).toHaveTextContent('Pagamento feito na fatura de janeiro de 2027')
  expect(f).toHaveTextContent('o pagamento passou das compras que já contavam na fatura de janeiro de 2027− R$ 50,00')
  expect(f).toHaveTextContent('Previsto até agoraR$ 150,00')
})

test('duas fechadas antigas devendo: um só "Saldo das faturas anteriores", com os meses', async () => {
  invoices = duasDevendo
  renderDetail(card({ due: duasDevendo[2] }))
  const d = await panel('Fatura de dezembro')
  // Os vencimentos de outubro e novembro já passaram: o saldo está em atraso (o mais antigo é o que se diz).
  expect(d).toHaveTextContent('Saldo em atraso das faturas anterioreso que faltou pagar das faturas de outubro e novembro · venceu em 20 de outubroR$ 300,00')
  expect(d).toHaveTextContent('Falta pagarR$ 752,30')
  await pick('Fatura de novembro, fechada')
  expect(await panel('Fatura de novembro')).toHaveTextContent('Passou para a fatura de dezembro · R$ 200,00')
})

test('pagamento a mais: "Crédito para as próximas compras" com o que não abateu nada', async () => {
  invoices = credito
  renderDetail(card({ current: credito[1], due: null }))
  const j = await panel('Fatura de janeiro de 2027')
  expect(j).toHaveTextContent('Usados nesta fatura− R$ 289,90')
  expect(j).toHaveTextContent('Crédito para as próximas comprasainda não abateu nada− R$ 210,10')
})

test('estorno com data futura: fora da soma, e a linha dele diz "ainda não abate"', async () => {
  invoices = estornoFuturo
  rows = [pizza, { ...estorno, date: '2026-12-20' }]
  renderDetail(card({ current: estornoFuturo[0], due: null }))
  const j = await panel('Fatura de janeiro de 2027')
  expect(j).toHaveTextContent('Estornos e pagamentos com data depois de hoje · − R$ 30,00 · ainda não abatem')
  const compras = await screen.findByRole('region', { name: 'Compras desta fatura' })
  expect(await within(compras).findByText('ainda não abate')).toBeInTheDocument()
})

test('abre na fatura a pagar: compras, pagamentos e falta pagar somam, com quando vence', async () => {
  renderDetail()
  const p = await panel('Fatura de dezembro')
  expect(within(await strip()).getByRole('button', { name: 'Fatura de dezembro, fechada' })).toHaveAttribute('aria-current', 'true')
  expect(p).toHaveTextContent('fechou em 10 de dezembro · vence em 20 de dezembro')
  expect(p).toHaveTextContent('Compras desta faturaR$ 852,30')
  expect(p).toHaveTextContent('Pagamentos− R$ 400,00')
  expect(p).toHaveTextContent('Falta pagarR$ 452,30')
  expect(within(p).getByText('vence em 5 dias')).toBeInTheDocument()
  expect(p).not.toHaveTextContent('Saldo')
})

test('vencida: a frase do vencimento fica na cor negativa', async () => {
  invoices = [{ ...dez, dueDate: '2026-12-12', state: 'vencida' }, jan, fev]
  renderDetail()
  const p = await panel('Fatura de dezembro')
  expect(within(p).getByText('venceu há 3 dias')).toHaveAttribute('data-overdue')
  expect(within(await strip()).getByRole('button', { name: 'Fatura de dezembro, vencida' })).toHaveTextContent('vencida')
})

test('a aberta não repete o saldo da fechada que ainda deve: nota com atalho e "Até agora"', async () => {
  renderDetail()
  await pick('Fatura de janeiro de 2027, aberta')
  const p = await panel('Fatura de janeiro de 2027')
  expect(p).toHaveTextContent('Compras desta faturaR$ 289,90')
  expect(p).not.toHaveTextContent('Saldo')
  expect(p).not.toHaveTextContent('Falta pagar')
  expect(p).not.toHaveTextContent('Pagamentos')
  expect(p).toHaveTextContent('Até agoraR$ 289,90')
  expect(p).toHaveTextContent('fecha em 10 de janeiro · vence em 20 de janeiro')
  expect(p).toHaveTextContent('A fatura de dezembro (R$ 452,30) é paga à parte.')
  await userEvent.click(within(p).getByRole('button', { name: 'Ver a fatura' }))
  expect(await panel('Fatura de dezembro')).toHaveTextContent('Falta pagar')
})

test('estorno lançado na aberta e usado na fechada: "Estorno da fatura de janeiro" lá, "Estorno que abateu" aqui', async () => {
  invoices = [
    { ...dez, ownRemainingCents: 42_230, dueCents: 42_230, allocations: [...dez.allocations, mov('estorno', '2027-01', '2026-12', 3_000)] },
    { ...jan, creditsCents: 3_000, allocations: [mov('estorno', '2027-01', '2026-12', 3_000)] },
    fev
  ]
  renderDetail()
  const d = await panel('Fatura de dezembro')
  expect(d).toHaveTextContent('Estorno da fatura de janeiro de 2027estornos e pagamentos abatem primeiro a fatura mais antiga− R$ 30,00')
  expect(d).toHaveTextContent('Falta pagarR$ 422,30')
  await pick('Fatura de janeiro de 2027, aberta')
  const j = await panel('Fatura de janeiro de 2027')
  expect(j).toHaveTextContent('Compras desta faturaR$ 289,90Até agoraR$ 289,90')
  expect(j).toHaveTextContent('Estornos e pagamentos lançados nesta fatura− R$ 30,00')
  expect(j).toHaveTextContent('Estorno que abateu a fatura de dezembroestornos e pagamentos abatem primeiro a fatura mais antiga− R$ 30,00')
})

test('sem fatura a pagar, abre na aberta', async () => {
  invoices = [pagaDez, { ...jan, previousCents: 0, totalCents: 28_990, remainingCents: 28_990 }, fev]
  renderDetail(card({ due: null }))
  expect(within(await strip()).getByRole('button', { name: 'Fatura de janeiro de 2027, aberta' })).toHaveAttribute('aria-current', 'true')
  expect(await panel('Fatura de janeiro de 2027')).not.toHaveTextContent('paga à parte')
})

test('vencida quitada por um pagamento lançado na aberta: "Paga em" pela data da API, sem zero grande nem botão', async () => {
  const quitada = {
    ...dez, dueDate: '2026-12-12', dueCents: 0, ownRemainingCents: 0, state: 'paga' as const, settledOn: '2026-12-14',
    allocations: [...dez.allocations, mov('pagamento', '2027-01', '2026-12', 45_230)]
  }
  invoices = [quitada, { ...jan, paymentsCents: 45_230, remainingCents: 28_990, allocations: [mov('pagamento', '2027-01', '2026-12', 45_230)] }, fev]
  renderDetail(card({ due: null }))
  await pick('Fatura de dezembro, paga')
  const p = await panel('Fatura de dezembro')
  expect(p).toHaveTextContent('Pagamento feito na fatura de janeiro de 2027')
  expect(p).toHaveTextContent('Paga em 14 de dezembro')
  expect(p.querySelector('.visually-hidden')).toBeNull()
  expect(p).not.toHaveTextContent('Vencida')
  expect(within(p).queryByRole('button', { name: /Pagar/ })).toBeNull()
})

test('antiga com o saldo passado adiante: "Passou para" em texto normal; a seguinte mostra o saldo que veio', async () => {
  const nov = out(10, '2026-11', '2026-11-20', {
    purchasesCents: 30_000, paymentsCents: 10_000, totalCents: 30_000, remainingCents: 20_000, ownRemainingCents: 20_000,
    rolledOver: true, rolledToMonth: '2026-12', allocations: [mov('pagamento', '2026-11', '2026-11', 10_000)]
  })
  const dezSemPagar = { ...dez, paymentsCents: 0, previousCents: 20_000, totalCents: 105_230, remainingCents: 105_230, ownRemainingCents: 85_230, dueCents: 105_230, allocations: [] }
  invoices = [nov, dezSemPagar, jan, fev]
  rows = [pizza]
  renderDetail()
  await pick('Fatura de novembro, fechada')
  const p = await panel('Fatura de novembro')
  expect(p).toHaveTextContent('Passou para a fatura de dezembro · R$ 200,00')
  expect(p.querySelector('.visually-hidden')).toBeNull()
  expect(within(p).queryByRole('button', { name: /Pagar/ })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Próxima fatura' }))
  const d = await panel('Fatura de dezembro')
  // O vencimento de novembro (20/11) já passou: o saldo que ela passou adiante está em atraso.
  expect(d).toHaveTextContent('Saldo em atraso da fatura de novembroo que faltou pagar dela · venceu em 20 de novembroR$ 200,00')
  expect(d).toHaveTextContent('Falta pagarR$ 1.052,30')
})

test('antiga com o saldo passado adiante e depois paga (rolledOver e settledOn): lê "Paga em"', async () => {
  const nov = out(10, '2026-11', '2026-11-20', {
    purchasesCents: 30_000, paymentsCents: 10_000, totalCents: 30_000, remainingCents: 20_000, ownRemainingCents: 0,
    rolledOver: true, rolledToMonth: '2026-12', settledOn: '2026-12-12',
    allocations: [mov('pagamento', '2026-11', '2026-11', 10_000), mov('pagamento', '2026-12', '2026-11', 20_000)]
  })
  const dezPagou = {
    ...dez, previousCents: 20_000, paymentsCents: 60_000,
    allocations: [mov('pagamento', '2026-12', '2026-11', 20_000), mov('pagamento', '2026-12', '2026-12', 40_000)]
  }
  invoices = [nov, dezPagou, jan, fev]
  renderDetail()
  await pick('Fatura de novembro, paga')
  expect(await panel('Fatura de novembro')).toHaveTextContent('Paga em 12 de dezembro')
  await userEvent.click(screen.getByRole('button', { name: 'Próxima fatura' }))
  expect(await panel('Fatura de dezembro')).toHaveTextContent('Pagamento que abateu a fatura de novembro')
})

test('prevista mostra as parcelas e não se paga daqui', async () => {
  renderDetail()
  await pick('Fatura de fevereiro de 2027, prevista')
  const p = await panel('Fatura de fevereiro de 2027')
  expect(p).toHaveTextContent('Previsto até agoraR$ 200,00')
  expect(within(p).queryByRole('button', { name: /Pagar/ })).toBeNull()
  expect(await screen.findByText('3/6')).toBeInTheDocument()
})

test('fatura vazia: aviso calmo dentro da fatura', async () => {
  invoices = [invoice({ id: 12, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20' })]
  rows = []
  renderDetail(card({ current: invoices[0], due: null }))
  expect(await screen.findByText(/Nada nesta fatura por enquanto. Compras até 9 de janeiro entram nela./)).toBeInTheDocument()
})

test('linhas: parcela "2/6", "movida", estorno positivo; compras se editam pelo formulário', async () => {
  rows = [pizza, { ...casaco, invoiceMoved: true }, estorno]
  renderDetail()
  await pick('Fatura de janeiro de 2027, aberta')
  const compras = await screen.findByRole('region', { name: 'Compras desta fatura' })
  expect(await within(compras).findByText('2/6')).toBeInTheDocument()
  expect(within(compras).getByText('movida')).toBeInTheDocument()
  expect(within(compras).getByText('+ R$ 30,00')).toBeInTheDocument()
  // Na fatura, a compra vai sem sinal (o que a fatura soma, como no extrato); o estorno, com "+".
  const pizzaRow = within(compras).getByText('Pizza').closest('li') as HTMLElement
  expect(pizzaRow).toHaveTextContent(formatBRL(pizza.amountCents).replace(/\s/g, ' '))
  expect(pizzaRow).not.toHaveTextContent('−')
  expect(within(compras).getByRole('button', { name: 'Editar Pizza' })).toBeInTheDocument()
  expect(within(compras).getByRole('button', { name: 'Editar Casaco' })).toBeInTheDocument()
  expect(within(compras).getByRole('button', { name: 'Mover Pizza para a fatura anterior' })).toBeInTheDocument()
})

test('todos os pagamentos aparecem, mesmo depois da primeira página das compras', async () => {
  const many = Array.from({ length: 120 }, (_, i) => tx({ id: 100 + i, invoiceId: 11, description: `Compra ${i}` }))
  rows = [...many, pagamento]
  api.transactions.list.mockImplementation(async (f: { invoiceId?: number; kind?: string; limit?: number; offset?: number }) => {
    const found = rows.filter((r) => r.invoiceId === f.invoiceId && (f.kind === undefined || r.kind === f.kind))
    const offset = f.offset ?? 0
    return { rows: found.slice(offset, offset + (f.limit ?? 100)), total: found.length }
  })
  renderDetail()
  const pagamentos = await screen.findByRole('region', { name: 'Pagamentos' })
  expect(within(pagamentos).getByText('11 de dezembro')).toBeInTheDocument()
})

test('pagamentos em três páginas que chegam de uma vez aparecem todos', async () => {
  const pays = Array.from({ length: 250 }, (_, i) => paid(500 + i, 100 + i))
  rows = [...pays.map((p) => ({ ...p, invoiceId: 12 }))]
  api.transactions.list.mockImplementation(async (f: { invoiceId?: number; kind?: string; limit?: number; offset?: number }) => {
    const found = rows.filter((r) => r.invoiceId === f.invoiceId && (f.kind === undefined || r.kind === f.kind))
    const offset = f.offset ?? 0
    return { rows: found.slice(offset, offset + (f.limit ?? 100)), total: found.length }
  })
  renderDetail()
  await pick('Fatura de janeiro de 2027, aberta')
  const pagamentos = await screen.findByRole('region', { name: 'Pagamentos' })
  await waitFor(() => expect(within(pagamentos).getAllByRole('listitem')).toHaveLength(250))
  expect(api.transactions.list).toHaveBeenCalledWith(expect.objectContaining({ invoiceId: 12, kind: 'transferencia', offset: 200 }))
})

async function openPay() {
  renderDetail()
  await userEvent.click(within(await panel('Fatura de dezembro')).getByRole('button', { name: 'Pagar fatura' }))
  return screen.findByRole('dialog', { name: 'Pagar fatura de dezembro' })
}

test('pagar: Enter sem mexer paga o que falta, da conta do cartão, hoje, na fatura escolhida', async () => {
  api.cards.pay.mockResolvedValue({ ok: true, value: paid(99, 45_230) })
  const dialog = await openPay()
  expect(within(dialog).getByText(/Sai/)).toHaveTextContent(
    'Sai R$ 452,30 de Nubank em 15 de dezembro. Não conta como gasto: as compras já contaram.'
  )
  await userEvent.keyboard('{Enter}')
  expect(api.cards.pay).toHaveBeenCalledWith({ cardId: 1, invoiceId: 11, accountId: 1, amountCents: 45_230, date: '2026-12-15' })
})

test('pagar a fechada: a tela fica nela e mostra "Paga" (não pula para a aberta)', async () => {
  api.cards.pay.mockImplementation(async () => {
    invoices = [{ ...pagaDez, settledOn: '2026-12-15' }, { ...jan, previousCents: 0, remainingCents: 28_990 }, fev]
    rows = [...rows, { ...pagamento, id: 99, amountCents: 45_230, date: '2026-12-15' }]
    return { ok: true, value: paid(99, 45_230) }
  })
  const dialog = await openPay()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }))
  await screen.findByText('Pagamento de R$ 452,30 registrado')
  await waitFor(() => expect(screen.getByRole('region', { name: 'Fatura de dezembro' })).toHaveTextContent('Paga em 15 de dezembro'))
  expect(screen.queryByRole('region', { name: 'Fatura de janeiro de 2027' })).toBeNull()
})

test('fatura que deixa de se pagar com o modal aberto: o modal fecha com um aviso', async () => {
  await openPay()
  invoices = [pagaDez, { ...jan, previousCents: 0 }, fev]
  await act(() => queryClient.invalidateQueries())
  expect(await screen.findByText('A fatura de dezembro não tem mais o que pagar')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Pagar fatura de dezembro' })).toBeNull())
})

test('a data do pagamento não passa de hoje', async () => {
  const dialog = await openPay()
  const date = within(dialog).getByLabelText('Data do pagamento')
  expect(date).toHaveAttribute('max', '2026-12-15')
  fireEvent.change(date, { target: { value: '2026-12-20' } })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }))
  expect(within(dialog).getByText('O pagamento não pode ter data depois de hoje')).toBeInTheDocument()
  expect(api.cards.pay).not.toHaveBeenCalled()
})

async function typeAmount(dialog: HTMLElement, text: string) {
  const amount = within(dialog).getByLabelText('Valor')
  await userEvent.clear(amount)
  await userEvent.type(amount, text)
}

// Para onde vai o pagamento: a regra das faturas roda no núcleo (`cards.previewPayment`); o modal só põe em palavras.
const preview = (movements: [string, number][], unallocatedCents = 0) =>
  api.cards.previewPayment.mockResolvedValue({ ok: true, value: { movements: movements.map(([toMonth, cents]) => ({ toMonth, cents })), unallocatedCents } })
const mar = invoice({ id: 14, closeMonth: '2027-03', closingDate: '2027-03-10', dueDate: '2027-03-20', purchasesCents: 10_000, ownRemainingCents: 10_000 })
const abr = invoice({ id: 15, closeMonth: '2027-04', closingDate: '2027-04-10', dueDate: '2027-04-20', purchasesCents: 10_000, ownRemainingCents: 10_000 })

test('pagar a mais: a frase vem da regra das faturas (previewPayment), com os meses seguidos juntos', async () => {
  invoices = [{ ...dez, remainingCents: 30_000, ownRemainingCents: 30_000, dueCents: 30_000 }, jan, fev, mar, abr]
  preview([['2026-12', 30_000], ['2027-01', 28_990], ['2027-02', 20_000], ['2027-03', 10_000], ['2027-04', 10_000]], 43_240)
  const dialog = await openPay()
  await typeAmount(dialog, '1.442,30')
  await waitFor(() => expect(api.cards.previewPayment).toHaveBeenLastCalledWith(1, 144_230, '2026-12-15'))
  expect(
    await within(dialog).findByText(
      'R$ 289,90 abate também as compras da fatura de janeiro de 2027, R$ 400,00 abate as parcelas de fevereiro a abril de 2027 e R$ 432,40 fica de crédito para as próximas compras.'
    )
  ).toBeInTheDocument()
})

test('pagar só o que vence: nenhuma frase a mais; data antes de hoje pede a previsão com a data escolhida', async () => {
  invoices = [{ ...dez, remainingCents: 30_000, ownRemainingCents: 30_000, dueCents: 30_000 }, jan, fev]
  preview([['2026-12', 30_000]])
  const dialog = await openPay()
  await typeAmount(dialog, '300,00')
  await waitFor(() => expect(api.cards.previewPayment).toHaveBeenCalledWith(1, 30_000, '2026-12-15'))
  expect(within(dialog).queryByText(/abate|crédito/)).toBeNull()
  preview([['2026-12', 30_000], ['2027-02', 10_000]])
  fireEvent.change(within(dialog).getByLabelText('Data do pagamento'), { target: { value: '2026-12-10' } })
  await waitFor(() => expect(api.cards.previewPayment).toHaveBeenLastCalledWith(1, 30_000, '2026-12-10'))
  expect(await within(dialog).findByText('R$ 100,00 abate as parcelas de fevereiro de 2027.')).toBeInTheDocument()
})

test('pagar a mais sem nenhuma fatura depois: o excedente vira crédito', async () => {
  invoices = [{ ...dez, remainingCents: 30_000, dueCents: 30_000 }, { ...jan, purchasesCents: 0, ownRemainingCents: 0, dueCents: 0 }]
  preview([['2026-12', 30_000]], 10_000)
  const dialog = await openPay()
  await typeAmount(dialog, '400,00')
  expect(await within(dialog).findByText('R$ 100,00 fica de crédito para as próximas compras.')).toBeInTheDocument()
})

test('pagar a aberta com a fechada devendo: diz quanto quita primeiro da fechada (pela previsão)', async () => {
  invoices = [{ ...dez, remainingCents: 30_000, ownRemainingCents: 30_000, dueCents: 30_000 }, jan, fev]
  preview([['2026-12', 10_000]])
  const first = await openPay()
  await userEvent.click(within(first).getByRole('radio', { name: /^Janeiro de 2027/ }))
  const dialog = await screen.findByRole('dialog', { name: 'Pagar fatura de janeiro de 2027' })
  await typeAmount(dialog, '100,00')
  expect(await within(dialog).findByText('Primeiro quita R$ 100,00 da fatura de dezembro.')).toBeInTheDocument()
})

test('fechada com o saldo passado e quitado depois, mas ainda devendo: "Falta pagar" vem antes de "Paga em"', () => {
  const all = [{ ...dez, settledOn: '2026-12-11', dueCents: 10_000, ownRemainingCents: 0 }, jan, fev]
  expect(invoiceStatement(all[0], all, '2027-01', '2026-12-15').result).toEqual({ kind: 'falta', label: 'Falta pagar', cents: 10_000 })
})

test('aberta só com crédito: "Crédito de", não "Até agora R$ 0,00"', async () => {
  const aberta = { ...jan, purchasesCents: 0, countedPurchasesCents: 0, ownRemainingCents: 0, dueCents: 0, paymentsCents: 5_000, unallocatedCents: 5_000,
    previousCents: 0, totalCents: 0, remainingCents: -5_000 }
  invoices = [pagaDez, aberta]
  expect(invoiceStatement(aberta, invoices, '2027-01', '2026-12-15').result).toEqual({ kind: 'credito', label: 'Crédito', cents: 5_000 })
  rows = []
  renderDetail(card({ current: aberta, due: null }))
  const j = await panel('Fatura de janeiro de 2027')
  expect(j).toHaveTextContent('Crédito deR$ 50,00')
  expect(j).not.toHaveTextContent('Até agora')
  // Só crédito: nada a adiantar, e o crédito aparece uma vez só (no destaque, com o que ele faz).
  expect(within(j).queryByRole('button', { name: 'Adiantar pagamento' })).toBeNull()
  expect(j).toHaveTextContent('abate as próximas compras')
  expect(j).not.toHaveTextContent('Estornos e pagamentos lançados nesta fatura')
  expect(j).not.toHaveTextContent('Crédito para as próximas compras')
})

test('aberta com compras já cobertas e crédito sobrando: "Crédito de", nunca "Até agora R$ 0,00"', () => {
  const aberta = { ...jan, purchasesCents: 2_000, countedPurchasesCents: 2_000, ownRemainingCents: 0, dueCents: 0, paymentsCents: 5_000, unallocatedCents: 3_000 }
  expect(invoiceStatement(aberta, [pagaDez, aberta], '2027-01', '2026-12-15').result).toEqual({ kind: 'credito', label: 'Crédito', cents: 3_000 })
})

test('para onde foi o abatimento: a frase diz se foi o pagamento ou o estorno que passou das compras', () => {
  const dezEstorno = { ...pagaDez, allocations: [...pagaDez.allocations, mov('estorno', '2026-12', '2027-01', 1_000)] }
  const s = invoiceStatement(dezEstorno, [dezEstorno, jan], '2027-01', '2026-12-15')
  expect(s.sent?.lines.find((l) => l.key === 'para-2027-01-estorno')?.sub).toBe('o estorno passou das compras que já contam nesta fatura')
})

test('crédito lançado em outra fatura: toda fatura do cartão diz quanto e onde, com o atalho', async () => {
  // O crédito está em dezembro; a tela abre em janeiro (a aberta).
  const dezCredito = { ...pagaDez, unallocatedCents: 30_000 }
  invoices = [dezCredito, jan, fev]
  rows = []
  renderDetail(card({ current: jan, due: null }))
  const j = await panel('Fatura de janeiro de 2027')
  const line = within(j).getByText(/Este cartão tem/)
  expect(line).toHaveTextContent('Este cartão tem R$ 300,00 de crédito (lançado na fatura de dezembro) — abate as próximas compras.')
  await userEvent.click(within(line).getByRole('button', { name: 'Ver a fatura' }))
  const d = await panel('Fatura de dezembro')
  // Na própria fatura do crédito, a linha não se repete (ela já mostra o crédito no extrato).
  expect(within(d).queryByText(/Este cartão tem/)).toBeNull()
})

test('conta que fica negativa: a frase diz com quanto', async () => {
  api.accounts.list.mockResolvedValue([{ ...nubank, balanceCents: 10_000 }])
  const dialog = await openPay()
  expect(await within(dialog).findByText(/fica com/)).toHaveTextContent('Nubank fica com − R$ 352,30.')
})

test('recusa da ponte com código fica no campo e mantém o modal aberto', async () => {
  api.cards.pay.mockResolvedValue({ ok: false, error: 'Confira os dados: a data é inválida.', codes: ['data'] })
  const dialog = await openPay()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }))
  expect(await within(dialog).findByText('A data precisa ser até hoje')).toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: 'Pagar fatura de dezembro' })).toBeInTheDocument()
})

test('desfazer o pagamento exclui a transferência uma vez e some', async () => {
  api.cards.pay.mockResolvedValue({ ok: true, value: paid(99, 45_230) })
  api.transactions.remove.mockResolvedValue({ ok: true, value: paid(99, 45_230) })
  const dialog = await openPay()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }))
  expect(await screen.findByText('Pagamento de R$ 452,30 registrado')).toBeInTheDocument()
  const undo = screen.getByRole('button', { name: 'Desfazer' })
  await userEvent.click(undo)
  fireEvent.click(undo)
  expect(api.transactions.remove).toHaveBeenCalledTimes(1)
  expect(api.transactions.remove).toHaveBeenCalledWith(99)
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull())
})

test('excluir um pagamento, sair e voltar ao cartão, pagar: o "Desfazer" antigo sai do ar', async () => {
  api.transactions.remove.mockResolvedValue({ ok: true, value: pagamento })
  api.cards.pay.mockResolvedValue({ ok: true, value: paid(99, 45_230) })
  renderDetail()
  const pagamentos = await screen.findByRole('region', { name: 'Pagamentos' })
  await userEvent.click(within(pagamentos).getByRole('button', { name: /Excluir pagamento de R\$\s400,00/ }))
  await screen.findByText('Pagamento de R$ 400,00 excluído')
  await userEvent.click(screen.getByRole('button', { name: 'Cartões' }))
  act(() => openCard(1))
  await userEvent.click(within(await panel('Fatura de dezembro')).getByRole('button', { name: 'Pagar fatura' }))
  const dialog = await screen.findByRole('dialog', { name: 'Pagar fatura de dezembro' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }))
  await screen.findByText('Pagamento de R$ 452,30 registrado')
  await waitFor(() => expect(screen.queryByText('Pagamento de R$ 400,00 excluído')).toBeNull())
  expect(screen.getAllByRole('button', { name: 'Desfazer' })).toHaveLength(1)
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  expect(api.transactions.restore).not.toHaveBeenCalled()
  expect(api.transactions.remove).toHaveBeenLastCalledWith(99)
})

test('duas exclusões seguidas: só o último "Desfazer" vale', async () => {
  api.transactions.remove.mockImplementation(async (id: number) => ({ ok: true, value: id === 30 ? pagamento : pizza }))
  api.transactions.restore.mockImplementation(async (r: Transaction) => ({ ok: true, value: r }))
  renderDetail()
  const pagamentos = await screen.findByRole('region', { name: 'Pagamentos' })
  await userEvent.click(within(pagamentos).getByRole('button', { name: /Excluir pagamento de R\$\s400,00/ }))
  await screen.findByText('Pagamento de R$ 400,00 excluído')
  await pick('Fatura de janeiro de 2027, aberta')
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Pizza' }))
  await screen.findByText('“Pizza” foi excluída')
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Desfazer' })).toHaveLength(1))
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.transactions.restore).toHaveBeenCalledWith(pizza))
  expect(api.transactions.restore).toHaveBeenCalledTimes(1)
})

test('excluir pagamento e desfazer usa restore com o que voltou', async () => {
  api.transactions.remove.mockResolvedValue({ ok: true, value: pagamento })
  api.transactions.restore.mockResolvedValue({ ok: true, value: pagamento })
  renderDetail()
  const pagamentos = await screen.findByRole('region', { name: 'Pagamentos' })
  expect(pagamentos).toHaveTextContent('exclua e pague de novo')
  await userEvent.click(within(pagamentos).getByRole('button', { name: /Excluir pagamento de R\$\s400,00/ }))
  expect(api.transactions.remove).toHaveBeenCalledWith(30)
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  expect(api.transactions.restore).toHaveBeenCalledWith(pagamento)
})

async function deleteCasaco() {
  renderDetail()
  await pick('Fatura de janeiro de 2027, aberta')
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Casaco' }))
  return screen.findByRole('dialog', { name: 'Excluir a parcela 2/6?' })
}

test('excluir parcela: "esta e as próximas" diz quantas e quanto', async () => {
  const dialog = await deleteCasaco()
  await waitFor(() => expect(within(dialog).getByRole('button', { name: /Esta e as próximas/ })).toHaveTextContent('as 2 parcelas restantes · R$ 400,00'))
})

test('excluir parcela: "só esta" usa remove', async () => {
  api.transactions.remove.mockResolvedValue({ ok: true, value: casaco })
  const dialog = await deleteCasaco()
  await userEvent.click(within(dialog).getByRole('button', { name: /Só esta/ }))
  expect(api.transactions.remove).toHaveBeenCalledWith(22)
  expect(api.transactions.removeGroup).not.toHaveBeenCalled()
})

test('excluir parcela: "esta e as próximas" usa removeGroup e desfaz com restoreMany', async () => {
  const removed = [casaco, casaco3]
  api.transactions.removeGroup.mockResolvedValue({ ok: true, value: removed })
  api.transactions.restoreMany.mockResolvedValue({ ok: true, value: removed })
  const dialog = await deleteCasaco()
  await userEvent.click(within(dialog).getByRole('button', { name: /Esta e as próximas/ }))
  expect(api.transactions.removeGroup).toHaveBeenCalledWith(22)
  expect(await screen.findByText('2 parcelas de “Casaco” excluídas')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  expect(api.transactions.restoreMany).toHaveBeenCalledTimes(1)
  expect(api.transactions.restoreMany).toHaveBeenCalledWith(removed)
})

test('compra de fatura fechada: excluir avisa antes', async () => {
  rows = [tx({ id: 50, invoiceId: 11, description: 'Mercado' }), pagamento]
  api.transactions.remove.mockResolvedValue({ ok: true, value: rows[0] })
  renderDetail()
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Mercado' }))
  const dialog = await screen.findByRole('dialog', { name: 'Excluir compra?' })
  expect(dialog).toHaveTextContent('Esta compra está numa fatura já fechada.')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  expect(api.transactions.remove).toHaveBeenCalledWith(50)
})

test('mover para uma fatura paga: "Desfazer" na hora, e o aviso de quanto ela voltou a ter a pagar', async () => {
  invoices = [pagaDez, { ...jan, previousCents: 0 }, fev]
  api.transactions.move.mockImplementation(async () => {
    invoices = [
      { ...pagaDez, purchasesCents: 94_220, countedPurchasesCents: 94_220, totalCents: 94_220, remainingCents: 8_990, ownRemainingCents: 8_990, dueCents: 8_990, state: 'fechada', settledOn: null },
      jan, fev
    ]
    return { ok: true, value: [{ ...pizza, invoiceId: 11, invoiceMoved: true }] }
  })
  renderDetail(card({ due: null }))
  await userEvent.click(await screen.findByRole('button', { name: 'Mover Pizza para a fatura anterior' }))
  expect(api.transactions.move).toHaveBeenCalledWith(21, -1)
  expect(await screen.findByText('Movida para a fatura de dezembro')).toBeInTheDocument()
  expect(await screen.findByText('Fatura de dezembro voltou a ter R$ 89,90 a pagar')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  expect(api.transactions.move).toHaveBeenLastCalledWith(21, 1)
})

test('o "Desfazer" aparece antes da releitura terminar (excluir)', async () => {
  api.transactions.remove.mockResolvedValue({ ok: true, value: pagamento })
  renderDetail()
  const pagamentos = await screen.findByRole('region', { name: 'Pagamentos' })
  // Daqui em diante a releitura das faturas não termina.
  api.cards.invoices.mockImplementation(() => new Promise(() => {}))
  await userEvent.click(within(pagamentos).getByRole('button', { name: /Excluir pagamento de R\$\s400,00/ }))
  expect(await screen.findByRole('button', { name: 'Desfazer' })).toBeInTheDocument()
})

test('saldo carregado ainda não vencido (a anterior vence depois de hoje): "Saldo que veio", sem "em atraso"', () => {
  const nov = out(10, '2026-11', '2026-12-20', { purchasesCents: 20_000, ownRemainingCents: 20_000, rolledOver: true, rolledToMonth: '2026-12' })
  const all = [nov, { ...dez, dueCents: 65_230 }, jan]
  const s = invoiceStatement(all[1], all, '2027-01', '2026-12-15')
  expect(s.lines.find((l) => l.key === 'anteriores')).toMatchObject({ label: 'Saldo que veio da fatura de dezembro', sub: 'o que faltou pagar dela' })
})
