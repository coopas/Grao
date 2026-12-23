import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { AgendaItem, CardSummary, Dashboard, GraoApi, RecurrenceSummary } from '../../../src/shared/api'
import { periodRange } from '../../../src/shared/dates'
import type { Account, InvoiceView, Transaction } from '../../../src/shared/types'
import { netWorthSeries, periodSummary, spendingByCategory } from '../../../src/core/summary'
import { totalBalance } from '../../../src/core/balances'

const api = vi.hoisted(() => ({
  budgets: { list: vi.fn() },
  people: { summary: vi.fn() },
  planning: { months: vi.fn() },
  accounts: { list: vi.fn(), create: vi.fn(), update: vi.fn() },
  categories: { list: vi.fn() },
  dashboard: { get: vi.fn() },
  cards: { list: vi.fn(), invoices: vi.fn(), pay: vi.fn() },
  recurrences: { list: vi.fn(), settle: vi.fn() },
  transactions: { update: vi.fn(), remove: vi.fn() },
  settings: { get: vi.fn(), set: vi.fn() },
  investments: { overview: vi.fn() },
  month: { summary: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { listPreset, clearListPreset } from '../../../src/renderer/features/transaction-list/preset'
import { beforeMonthNote } from '../../../src/renderer/monthNote'
import { clearBillFocus, closeCard, go, useBillFocus, useCardFocus, useNav } from '../../../src/renderer/nav'
import { queryClient } from '../../../src/renderer/queries'
import { Inicio } from '../../../src/renderer/screens/Inicio'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

/** O valor em dinheiro como `formatBRL` escreve (espaços que não quebram dentro do valor). */
const brl = (s: string): string => s.replace(/([−+]) R\$\s/g, '$1\u00a0R$\u00a0').replace(/R\$\s/g, 'R$\u00a0')


Object.assign((window as unknown as { grao: Partial<GraoApi> }).grao, api)

// Hoje é terça, 15/12/2026.
const today = '2026-12-15'
const nubank: Account = { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 100000, archived: false }
const carteira: Account = { id: 2, name: 'Carteira', type: 'dinheiro', initialBalanceCents: 5000, archived: false }
const categories = [
  { id: 10, name: 'Mercado', kind: 'despesa', parentId: null, artKey: 'categorias/mercado', archived: false },
  { id: 11, name: 'Restaurante', kind: 'despesa', parentId: null, artKey: 'categorias/restaurante', archived: false }
]
const ok = <T,>(value: T) => ({ ok: true as const, value })

function invoice(over: Partial<InvoiceView>): InvoiceView {
  return {
    id: 21, cardId: 2, closeMonth: '2026-12', closingDate: '2026-12-03', dueDate: '2026-12-15',
    purchasesCents: 0, creditsCents: 0, paymentsCents: 0, previousCents: 0, totalCents: 0, remainingCents: 0,
    ownRemainingCents: 0, dueCents: 0, state: 'aberta', rolledOver: false, rolledToMonth: null,
    countedPurchasesCents: over.purchasesCents ?? 0, laterPurchasesCents: 0, allocations: [], settledOn: null,
    unallocatedCents: 0, laterCreditsCents: 0,
    ...over
  }
}

// Roxinho: dezembro fechou dia 3 e vence hoje; janeiro aberta. Laranjinha: dezembro venceu dia 5.
// Azul: pagou a mais; a sobra já abate as próximas faturas (adiantado).
const roxDez = invoice({ id: 21, purchasesCents: 42_230, totalCents: 42_230, remainingCents: 42_230, ownRemainingCents: 42_230, dueCents: 42_230, state: 'fechada' })
const roxJan = invoice({ id: 22, closeMonth: '2027-01', closingDate: '2027-01-03', dueDate: '2027-01-15', purchasesCents: 28_990, totalCents: 28_990, remainingCents: 28_990, ownRemainingCents: 28_990, dueCents: 28_990 })
const larDez = invoice({ id: 31, cardId: 3, closingDate: '2026-12-01', dueDate: '2026-12-05', purchasesCents: 20_000, totalCents: 20_000, remainingCents: 20_000, ownRemainingCents: 20_000, dueCents: 20_000, state: 'vencida' })
const larJan = invoice({ id: 32, cardId: 3, closeMonth: '2027-01', closingDate: '2027-01-01', dueDate: '2027-01-05' })
const azulJan = invoice({ id: 41, cardId: 4, closeMonth: '2027-01', closingDate: '2027-01-03', dueDate: '2027-01-15' })
const INVOICES: Record<number, InvoiceView[]> = { 2: [roxDez, roxJan], 3: [larDez, larJan], 4: [azulJan] }

function card(over: Partial<CardSummary>): CardSummary {
  return {
    id: 2, name: 'Roxinho', limitCents: 500_000, closingDay: 3, dueDay: 15, payAccountId: 1, artKey: null, archived: false,
    position: { owedCents: 71_220, committedCents: 6_666, availableCents: 422_114, openMonth: '2027-01' },
    current: roxJan, due: roxDez, unallocatedCents: 0, advanceCents: 0,
    ...over
  }
}
const roxinho = card({})
const laranja = card({
  id: 3, name: 'Laranjinha', limitCents: 300_000, closingDay: 1, dueDay: 5, current: larJan, due: larDez,
  position: { owedCents: 20_000, committedCents: 0, availableCents: 280_000, openMonth: '2027-01' }
})
const azul = card({
  id: 4, name: 'Azul', limitCents: 0, current: azulJan, due: null, advanceCents: 6_666, unallocatedCents: 0,
  position: { owedCents: -6_666, committedCents: 0, availableCents: null, openMonth: '2027-01' }
})
const guardado = card({ id: 5, name: 'Guardado', archived: true, current: null, due: null })

function tx(over: Partial<Transaction>): Transaction {
  return {
    id: 1, kind: 'despesa', status: 'pendente', date: today, amountCents: 18_000, accountId: 1, cardId: null,
    destAccountId: null, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null, recurrence: null,
    categoryId: 10, description: 'Luz', notes: '', tags: [],
    ...over
  }
}
const internetNov = tx({ id: 40, date: '2026-11-06', amountCents: 9_990, description: 'Internet', recurrence: { id: 7, date: '2026-11-06' } })
const luz = tx({ id: 42, date: '2026-12-20', amountCents: 18_000, description: 'Luz' })

const lanc = (t: Transaction): AgendaItem => ({ type: 'lancamento', date: t.date, tx: t, amountCents: t.amountCents })
const fatura = (date: string, c: CardSummary, invoiceId: number, cents: number, state: InvoiceView['state']): AgendaItem =>
  ({ type: 'fatura', date, cardId: c.id, cardName: c.name, invoiceId, amountCents: cents, state })
const celular: AgendaItem = {
  type: 'previsto', date: '2026-12-20', recurrenceId: 9, kind: 'despesa', description: 'Celular', amountCents: 4_990,
  accountId: 1, cardId: null, destAccountId: null, categoryId: null, auto: true
}

const AGENDA: AgendaItem[] = [
  lanc(internetNov),
  fatura('2026-12-05', laranja, 31, 20_000, 'vencida'),
  fatura('2026-12-15', roxinho, 21, 42_230, 'fechada'),
  lanc(luz),
  celular
]
// A API não manda a fatura aberta na agenda (não é conta a vencer: o devido dela está no cartão).

function dashboard(over: Partial<Dashboard> = {}): Dashboard {
  return {
    totalCents: 1_248_000,
    accountsCents: 1_248_000, cardsOwedCents: 0, cardsCommittedCents: 0, agenda: [],
    monthToPayCents: 0, overdueBeforeMonthCents: 0, monthToReceiveCents: 0, receiveOverdueBeforeMonthCents: 0,
    incomeCents: 620_000,
    expenseCents: 391_000,
    byCategory: [
      { categoryId: 10, name: 'Mercado', artKey: 'categorias/mercado', cents: 250_000 },
      { categoryId: 11, name: 'Restaurante', artKey: 'categorias/restaurante', cents: 141_000 }
    ],
    netWorth: ['07', '08', '09', '10', '11', '12'].map((m, i) => ({ month: `2026-${m}`, cents: 1_000_000 + i * 50_000 })),
    recent: [],
    pendingCount: 0,
    ...over
  }
}

function bill(over: Partial<RecurrenceSummary>): RecurrenceSummary {
  return {
    id: 1, kind: 'despesa', accountId: 1, cardId: null, destAccountId: null, categoryId: null, description: 'Internet', notes: '',
    unit: 'mes', every: 1, startDate: '2026-10-06', endDate: null, auto: false, paused: false, generatedThrough: null,
    amounts: [{ fromDate: '2026-10-06', amountCents: 9_990 }], state: 'ativa', pausedReason: null, currentAmountCents: 9_990,
    nextDate: '2027-01-06', monthCents: 9_990, attention: false,
    ...over
  }
}

function Probe() {
  const { screen: current } = useNav()
  const focus = useCardFocus()
  const billFocus = useBillFocus()
  return <output data-testid="nav">{JSON.stringify({ screen: current, card: focus, bill: billFocus })}</output>
}
const navState = () => JSON.parse(screen.getByTestId('nav').textContent ?? '{}')

function renderInicio() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Probe />
        <Inicio />
      </ToastProvider>
    </QueryClientProvider>
  )
}

const card$ = (title: string) => screen.getByRole('heading', { name: title }).closest('section') as HTMLElement
/** O bloco pelo título, já carregado (sem `aria-busy`). */
async function block(title: string): Promise<HTMLElement> {
  const el = (await screen.findByRole('heading', { name: title })).closest('section') as HTMLElement
  await waitFor(() => expect(el).not.toHaveAttribute('aria-busy'))
  return el
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 15, 12))
  queryClient.clear()
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: false } })
  clearListPreset()
  go('inicio')
  closeCard()
  clearBillFocus()
  api.budgets.list.mockReset().mockResolvedValue([])
  api.people.summary.mockReset().mockResolvedValue([])
  api.planning.months.mockReset().mockResolvedValue([])
  api.accounts.list.mockReset().mockResolvedValue([{ ...nubank, balanceCents: 100000 }])
  api.categories.list.mockReset().mockResolvedValue(categories)
  api.dashboard.get.mockReset().mockResolvedValue(dashboard())
  api.settings.get.mockReset().mockResolvedValue(null)
  api.settings.set.mockReset().mockResolvedValue(undefined)
  api.investments.overview.mockReset().mockResolvedValue({ ok: false, error: 'sem caixinhas neste teste' })
  api.month.summary.mockReset().mockResolvedValue({ ok: false, error: 'sem mês neste teste' })
  api.cards.list.mockReset().mockResolvedValue([])
  api.cards.invoices.mockReset().mockImplementation(async (id: number) => ok(INVOICES[id] ?? []))
  api.cards.pay.mockReset().mockResolvedValue(ok(tx({ id: 95, kind: 'transferencia', status: 'pago', amountCents: 42_230, destCardId: 2, invoiceId: 21 })))
  api.recurrences.list.mockReset().mockResolvedValue([])
  api.recurrences.settle.mockReset()
  api.transactions.update.mockReset().mockImplementation(async (id: number, input: object) => ok({ ...luz, ...input, id }))
  api.transactions.remove.mockReset().mockImplementation(async (id: number) => ok(tx({ id })))
})

afterEach(() => {
  vi.useRealTimers()
})

// ---- o dinheiro de hoje ----

test('saldo total, entradas e saídas vêm do painel', async () => {
  renderInicio()
  expect(within(await block('Saldo total')).getByText('R$ 12.480,00')).toBeInTheDocument()
  const month = card$('Entradas e saídas')
  expect(within(month).getByText('R$ 6.200,00')).toBeInTheDocument()
  expect(within(month).getByText('R$ 3.910,00')).toBeInTheDocument()
  // Saldo é "de hoje"; entradas e saídas seguem o período (padrão: mês).
  expect(within(card$('Saldo total')).getByText('hoje, em todas as contas')).toBeInTheDocument()
  expect(within(month).getByText('dezembro')).toBeInTheDocument()
  expect(api.dashboard.get).toHaveBeenCalledWith('mes', today)
  expect(screen.getByRole('radio', { name: 'Mês' })).toBeChecked()
  // Sem cartão, nada de "Contas · Cartões" nem do bloco dos cartões.
  expect(screen.queryByText(/^Contas R\$/)).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Cartões' })).toBeNull()
})

test('saldo total desconta os cartões e mostra o comprometido', async () => {
  api.cards.list.mockResolvedValue([roxinho])
  api.dashboard.get.mockResolvedValue(dashboard({ totalCents: 66_666, accountsCents: 100_000, cardsOwedCents: 33_334, cardsCommittedCents: 6_666 }))
  renderInicio()
  const saldo = await block('Saldo total')
  expect(within(saldo).getByText('R$ 666,66')).toBeInTheDocument()
  expect(within(saldo).getByText('Contas R$ 1.000,00 · Cartões − R$ 333,34')).toBeInTheDocument()
  expect(within(saldo).getByText('Comprometido em parcelas futuras: R$ 66,66')).toBeInTheDocument()
  expect(within(saldo).getByText('hoje, contas menos cartões')).toBeInTheDocument()
})

test('sem comprometido, a linha dele não aparece', async () => {
  api.cards.list.mockResolvedValue([roxinho])
  api.dashboard.get.mockResolvedValue(dashboard({ totalCents: 66_666, accountsCents: 100_000, cardsOwedCents: 33_334, cardsCommittedCents: -500 }))
  renderInicio()
  const saldo = await block('Saldo total')
  expect(within(saldo).getByText('Contas R$ 1.000,00 · Cartões − R$ 333,34')).toBeInTheDocument()
  expect(within(saldo).queryByText(/Comprometido/)).toBeNull()
})

// ---- cartões ----

test('cartões: o devido de hoje, a fatura a pagar com o vencimento, o disponível; adiantado e crédito', async () => {
  api.cards.list.mockResolvedValue([roxinho, laranja, azul, guardado])
  renderInicio()
  const cards = await block('Cartões')
  const rox = within(cards).getByRole('listitem', { name: /^Roxinho/ })
  expect(rox).toHaveTextContent('R$ 712,20')
  expect(rox).toHaveTextContent('Fatura de dezembro · vence hoje')
  expect(rox).toHaveTextContent('R$ 422,30')
  expect(rox).toHaveTextContent('Disponível R$ 4.221,14')
  const lar = within(cards).getByRole('listitem', { name: /^Laranjinha/ })
  expect(within(lar).getByText(/venceu há 10 dias/)).toHaveAttribute('data-overdue')
  // Devido negativo só adiantado: "Adiantado", nunca "Crédito"; o devido mostrado é zero.
  const az = within(cards).getByRole('listitem', { name: /^Azul/ })
  expect(az).toHaveTextContent('R$ 0,00')
  expect(az).toHaveTextContent('Adiantado R$ 66,66')
  expect(az).not.toHaveTextContent('Crédito')
  expect(az).toHaveTextContent('Limite não informado')
  // Arquivado fica de fora.
  expect(within(cards).queryByText('Guardado')).toBeNull()
  // Cada cartão leva ao cartão.
  await userEvent.click(within(rox).getByRole('button', { name: /^Roxinho/ }))
  expect(navState()).toMatchObject({ screen: 'cartoes', card: { cardId: 2 } })
})

test('cartões: no máximo três no Início (os que devem primeiro) e "Ver todos (N)"', async () => {
  const verde = card({ id: 5, name: 'Verde', due: null, position: { owedCents: 0, committedCents: 0, availableCents: 100_000, openMonth: '2027-01' } })
  api.cards.list.mockResolvedValue([verde, roxinho, laranja, azul])
  renderInicio()
  const cards = await block('Cartões')
  expect(within(cards).getAllByRole('listitem').map((li) => li.getAttribute('aria-label')?.split(' · ')[0])).toEqual(['Roxinho', 'Laranjinha', 'Verde'])
  await userEvent.click(within(cards).getByRole('button', { name: 'Ver todos (4)' }))
  expect(navState()).toMatchObject({ screen: 'cartoes' })
})

test('cartões: crédito só com sobra que não abateu nada', async () => {
  api.cards.list.mockResolvedValue([{ ...azul, unallocatedCents: 5_000, position: { ...azul.position, owedCents: -11_666 } }])
  renderInicio()
  const az = within(await block('Cartões')).getByRole('listitem', { name: /^Azul/ })
  expect(az).toHaveTextContent('Crédito R$ 50,00')
  expect(az).toHaveTextContent('Adiantado R$ 66,66')
})

test('cartões que não carregaram: o bloco avisa e tenta de novo; o resto da tela continua', async () => {
  api.cards.list.mockRejectedValueOnce(new Error('falhou'))
  renderInicio()
  const cards = await block('Cartões')
  await userEvent.click(within(cards).getByRole('button', { name: 'Tentar de novo' }))
  expect(within(card$('Saldo total')).getByText('R$ 12.480,00')).toBeInTheDocument()
  await waitFor(() => expect(api.cards.list).toHaveBeenCalledTimes(2))
  // Sem cartões depois de tentar de novo: o bloco some.
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Cartões' })).toBeNull())
})

// ---- próximas contas ----

test('próximas contas: vencidas primeiro e em vermelho, cada uma com a sua ação', async () => {
  api.cards.list.mockResolvedValue([roxinho, laranja])
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: AGENDA }))
  renderInicio()
  const list = within(await block('Próximas contas')).getByRole('list')
  const rows = within(list).getAllByRole('listitem')
  expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual([
    brl('Internet · venceu há 39 dias · Nubank · conta fixa · R$ 99,90'),
    brl('Fatura Laranjinha · venceu há 10 dias · R$ 200,00'),
    brl('Fatura Roxinho · vence hoje · R$ 422,30'),
    brl('Luz · vence em 5 dias · Nubank · R$ 180,00'),
    brl('Celular · vence em 5 dias · Nubank · automática · R$ 49,90')
  ])
  expect(within(rows[0]).getByText(/venceu há 39 dias/)).toHaveAttribute('data-overdue')
  expect(within(rows[3]).getByText(/vence em 5 dias/)).not.toHaveAttribute('data-overdue')
  expect(rows[0]).toHaveAttribute('data-overdue')
  // Uma ação por item.
  expect(within(rows[0]).getAllByRole('button').map((b) => b.textContent)).toEqual(['Marcar como pago'])
  expect(await within(rows[1]).findByRole('button', { name: 'Pagar fatura' })).toBeInTheDocument()
  expect(await within(rows[2]).findByRole('button', { name: 'Pagar fatura' })).toBeInTheDocument()
  expect(within(rows[4]).getAllByRole('button').map((b) => b.textContent)).toEqual(['Ver conta fixa'])
  expect(within(rows[4]).getByText('automática')).toBeInTheDocument()
})

test('próximas contas: a cobrança de uma conta fixa com fim diz qual é ("2 de 3"), a pendente e a prevista', async () => {
  api.recurrences.list.mockResolvedValue([
    bill({ id: 7, startDate: '2026-10-06', endDate: '2027-01-06' }),
    bill({ id: 9, description: 'Celular', startDate: '2026-11-20', endDate: '2027-01-20' })
  ])
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: [lanc(internetNov), celular] }))
  renderInicio()
  const list = within(await block('Próximas contas')).getByRole('list')
  await waitFor(() =>
    expect(within(list).getAllByRole('listitem').map((r) => r.getAttribute('aria-label'))).toEqual([
      brl('Internet · venceu há 39 dias · Nubank · conta fixa · 2 de 4 · R$ 99,90'),
      brl('Celular · vence em 5 dias · Nubank · 2 de 3 · automática · R$ 49,90')
    ])
  )
  expect(within(list).getByText('Nubank · 2 de 3')).toBeInTheDocument()
})

test('próximas contas: "Ver conta fixa" abre a conta fixa e "ver no calendário" abre o calendário', async () => {
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: [celular] }))
  renderInicio()
  const agenda = await block('Próximas contas')
  await userEvent.click(within(agenda).getByRole('button', { name: 'Ver conta fixa' }))
  expect(navState()).toMatchObject({ screen: 'recorrentes', bill: 9 })
  go('inicio')
  await userEvent.click(within(await block('Próximas contas')).getByRole('button', { name: /ver no calendário/i }))
  expect(navState()).toMatchObject({ screen: 'calendario' })
})

test('pagar a fatura pela Início: o pagamento da fatura certa, relê tudo e oferece "Desfazer"', async () => {
  api.cards.list.mockResolvedValue([roxinho, laranja])
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: AGENDA }))
  renderInicio()
  const row = within(await block('Próximas contas')).getByRole('listitem', { name: /^Fatura Roxinho/ })
  await userEvent.click(await within(row).findByRole('button', { name: 'Pagar fatura' }))
  const pay = await screen.findByRole('dialog', { name: 'Pagar fatura de dezembro' })
  expect(within(pay).getByLabelText('Valor')).toHaveValue('422,30')
  const reads = api.dashboard.get.mock.calls.length
  await userEvent.click(within(pay).getByRole('button', { name: 'Pagar' }))
  await waitFor(() => expect(api.cards.pay).toHaveBeenCalledWith(expect.objectContaining({ cardId: 2, invoiceId: 21, amountCents: 42_230 })))
  await waitFor(() => expect(api.dashboard.get.mock.calls.length).toBeGreaterThan(reads))
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.transactions.remove).toHaveBeenCalledWith(95))
})

test('marcar como pago pela Início pede data e conta; "Desfazer" volta como estava', async () => {
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: [lanc(luz)] }))
  renderInicio()
  const row = within(await block('Próximas contas')).getByRole('listitem', { name: /^Luz/ })
  await userEvent.click(within(row).getByRole('button', { name: 'Marcar como pago' }))
  const modal = await screen.findByRole('dialog', { name: 'Marcar como pago' })
  await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar' }))
  await waitFor(() => expect(api.transactions.update).toHaveBeenCalledWith(42, expect.objectContaining({ status: 'pago', date: today, accountId: 1 })))
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() =>
    expect(api.transactions.update).toHaveBeenLastCalledWith(42, expect.objectContaining({ status: 'pendente', date: '2026-12-20' }))
  )
})

test('próximas contas vazias: "Nada a pagar nem a receber nos próximos 30 dias"', async () => {
  api.cards.list.mockResolvedValue([roxinho])
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: [] }))
  renderInicio()
  expect(within(await block('Próximas contas')).getByText('Nada a pagar nem a receber nos próximos 30 dias.')).toBeInTheDocument()
  // Sem nada na agenda, o saldo não tem a linha da próxima.
  expect(within(card$('Saldo total')).queryByText(/^Próxima:/)).toBeNull()
})

test('receita pendente: "a receber", valor com sinal, "Marcar como recebido" no botão e no modal', async () => {
  const freela = tx({ id: 50, kind: 'receita', date: '2026-12-29', amountCents: 150_000, description: 'Freela', categoryId: null })
  const atrasada = tx({ id: 51, kind: 'receita', date: '2026-12-10', amountCents: 30_000, description: 'Reembolso', categoryId: null })
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: [lanc(atrasada), lanc(freela)] }))
  renderInicio()
  const agenda = await block('Próximas contas')
  const row = within(agenda).getByRole('listitem', { name: /^Freela/ })
  expect(row).toHaveAccessibleName(brl('Freela · a receber em 14 dias · Nubank · + R$ 1.500,00'))
  expect(within(agenda).getByRole('listitem', { name: /^Reembolso/ })).toHaveAccessibleName(brl('Reembolso · a receber desde 10 de dezembro · Nubank · + R$ 300,00'))
  // Receita atrasada não é dívida: nada de vermelho.
  expect(within(agenda).getByRole('listitem', { name: /^Reembolso/ })).not.toHaveAttribute('data-overdue')
  await userEvent.click(within(row).getByRole('button', { name: 'Marcar como recebido' }))
  const modal = await screen.findByRole('dialog', { name: 'Marcar como recebido' })
  await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar' }))
  expect(await screen.findByText('Marcado como recebido')).toBeInTheDocument()
})

test('"Próxima" é a primeira a pagar (nunca uma receita) e fica vermelha quando venceu', async () => {
  const freela = tx({ id: 50, kind: 'receita', date: '2026-12-01', amountCents: 150_000, description: 'Freela', categoryId: null })
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: [lanc(freela), lanc(luz)] }))
  const { unmount } = renderInicio()
  let next = within(await block('Saldo total')).getByRole('button', { name: /^Próxima:/ })
  expect(next).toHaveTextContent('Próxima: Luz · vence em 5 dias · R$ 180,00')
  expect(next).not.toHaveAttribute('data-overdue')
  unmount()
  queryClient.clear()
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: [lanc(freela), lanc(internetNov)] }))
  renderInicio()
  next = within(await block('Saldo total')).getByRole('button', { name: /^Próxima:/ })
  expect(next).toHaveTextContent('Próxima: Internet · venceu há 39 dias · R$ 99,90')
  expect(next).toHaveAttribute('data-overdue')
})

test('só receitas na agenda: sem a linha "Próxima"', async () => {
  const freela = tx({ id: 50, kind: 'receita', date: '2026-12-29', amountCents: 150_000, description: 'Freela', categoryId: null })
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: [lanc(freela)] }))
  renderInicio()
  expect(within(await block('Saldo total')).queryByRole('button', { name: /^Próxima:/ })).toBeNull()
})

test('a próxima da agenda aparece no saldo, em uma linha, e leva ao bloco', async () => {
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: AGENDA }))
  renderInicio()
  const saldo = await block('Saldo total')
  const next = within(saldo).getByRole('button', { name: /^Próxima:/ })
  expect(next).toHaveTextContent('Próxima: Internet · venceu há 39 dias · R$ 99,90')
  const scroll = vi.fn()
  ;(document.getElementById('inicio-proximas-contas') as HTMLElement).scrollIntoView = scroll
  await userEvent.click(next)
  expect(scroll).toHaveBeenCalled()
})

test('sem cartão, "Próximas contas" vem antes do mês (logo depois do saldo)', async () => {
  renderInicio()
  await block('Saldo total')
  const titles = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
  expect(titles.slice(0, 3)).toEqual(['Meu mês', 'Saldo total', 'Próximas contas'])
  const grid = card$('Saldo total').parentElement as HTMLElement
  expect(grid).not.toHaveAttribute('data-cards')
})

test('cada ação das próximas contas se alcança pelo teclado, na ordem das linhas', async () => {
  api.cards.list.mockResolvedValue([roxinho, laranja])
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: AGENDA }))
  renderInicio()
  const list = within(await block('Próximas contas')).getByRole('list')
  await within(list).findAllByRole('button', { name: 'Pagar fatura' })
  const actions = within(list).getAllByRole('button')
  expect(actions.map((b) => b.textContent)).toEqual(['Marcar como pago', 'Pagar fatura', 'Pagar fatura', 'Marcar como pago', 'Ver conta fixa'])
  actions[0].focus()
  for (const next of actions.slice(1)) {
    await userEvent.tab()
    expect(next).toHaveFocus()
  }
})

test('o "Desfazer" do pagamento pela Início aparece antes de a releitura terminar', async () => {
  api.cards.list.mockResolvedValue([roxinho, laranja])
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: AGENDA }))
  renderInicio()
  const row = within(await block('Próximas contas')).getByRole('listitem', { name: /^Fatura Roxinho/ })
  await userEvent.click(await within(row).findByRole('button', { name: 'Pagar fatura' }))
  const pay = await screen.findByRole('dialog', { name: 'Pagar fatura de dezembro' })
  // Daqui em diante a releitura nunca termina.
  api.dashboard.get.mockImplementation(() => new Promise(() => {}))
  api.cards.list.mockImplementation(() => new Promise(() => {}))
  api.accounts.list.mockImplementation(() => new Promise(() => {}))
  await userEvent.click(within(pay).getByRole('button', { name: 'Pagar' }))
  expect(await screen.findByRole('button', { name: 'Desfazer' })).toBeInTheDocument()
})

test('a fatura do pagamento aberto pela Início deixou de se pagar: o modal fecha com um aviso', async () => {
  api.cards.list.mockResolvedValue([roxinho, laranja])
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: AGENDA }))
  renderInicio()
  const row = within(await block('Próximas contas')).getByRole('listitem', { name: /^Fatura Roxinho/ })
  await userEvent.click(await within(row).findByRole('button', { name: 'Pagar fatura' }))
  await screen.findByRole('dialog', { name: 'Pagar fatura de dezembro' })
  const paga = { ...roxDez, paymentsCents: 42_230, remainingCents: 0, ownRemainingCents: 0, dueCents: 0, state: 'paga' as const }
  api.cards.invoices.mockImplementation(async (id: number) => ok(id === 2 ? [paga, roxJan] : INVOICES[id] ?? []))
  await act(async () => queryClient.invalidateQueries({ queryKey: ['invoices'] }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Pagar fatura de dezembro' })).toBeNull())
  expect(await screen.findByText('A fatura de dezembro não tem mais o que pagar')).toBeInTheDocument()
})

// ---- o mês ----

test('o mês: a pagar e a receber até o fim do mês, com a parte de antes; contas fixas pelo resumo delas', async () => {
  api.dashboard.get.mockResolvedValue(dashboard({
    monthToPayCents: 345_550, overdueBeforeMonthCents: 9_990, monthToReceiveCents: 650_000, receiveOverdueBeforeMonthCents: 30_000
  }))
  api.recurrences.list.mockResolvedValue([
    bill({ id: 1, monthCents: 9_990 }),
    bill({ id: 2, description: 'Academia', monthCents: 11_900 }),
    bill({ id: 3, kind: 'receita', description: 'Salário', monthCents: 620_000 })
  ])
  renderInicio()
  const month = await block('Entradas e saídas')
  const line = (label: string) => within(month).getByText(label).closest('div') as HTMLElement
  expect(within(month).getByText('Até o fim de dezembro')).toBeInTheDocument()
  expect(line('A pagar')).toHaveTextContent('R$ 3.455,50')
  expect(line('A pagar')).toHaveTextContent('inclui R$ 99,90 vencido antes de dezembro')
  expect(line('A receber')).toHaveTextContent('R$ 6.500,00')
  expect(line('A receber')).toHaveTextContent('inclui R$ 300,00 de antes de dezembro')
  expect(await within(month).findByText('R$ 218,90')).toBeInTheDocument()
  expect(line('Contas fixas')).toHaveTextContent('R$ 218,90')
})

test('o mês sem nada de antes: sem a nota; contas fixas que não carregaram tentam de novo sozinhas', async () => {
  api.dashboard.get.mockResolvedValue(dashboard({ monthToPayCents: 18_000 }))
  api.recurrences.list.mockRejectedValueOnce(new Error('falhou'))
  renderInicio()
  const month = await block('Entradas e saídas')
  expect(month).not.toHaveTextContent('inclui')
  const fixed = within(month).getByText('Contas fixas').closest('div') as HTMLElement
  await userEvent.click(await within(fixed).findByRole('button', { name: 'Tentar de novo' }))
  expect(await within(fixed).findByText('R$ 0,00')).toBeInTheDocument()
})

test('a nota da parte de antes do mês: a mesma frase do calendário', () => {
  expect(beforeMonthNote(9_990, 'dezembro', 'pagar')).toBe(brl('inclui R$ 99,90 vencido antes de dezembro'))
  expect(beforeMonthNote(30_000, 'dezembro', 'receber')).toBe(brl('inclui R$ 300,00 de antes de dezembro'))
  expect(beforeMonthNote(0, 'dezembro', 'pagar')).toBeNull()
})

test('o painel que não carregou: um aviso e um "Tentar de novo" só, no saldo, sem apagar os cartões', async () => {
  api.cards.list.mockResolvedValue([roxinho])
  api.dashboard.get.mockRejectedValueOnce(new Error('falhou'))
  renderInicio()
  expect(await block('Cartões')).toBeInTheDocument()
  const saldo = await block('Saldo total')
  // Os seis blocos do painel falharam juntos: um botão só.
  expect(screen.getAllByRole('button', { name: 'Tentar de novo' })).toHaveLength(1)
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  expect(within(card$('Próximas contas')).getByText(/Não carregou/)).toBeInTheDocument()
  await userEvent.click(within(saldo).getByRole('button', { name: 'Tentar de novo' }))
  expect(await within(saldo).findByText('R$ 12.480,00')).toBeInTheDocument()
  expect(within(card$('Próximas contas')).queryByText(/Não carregou/)).toBeNull()
})

test('cartões que não carregaram: o saldo diz que desconta os cartões (o número do painel desconta)', async () => {
  api.cards.list.mockRejectedValue(new Error('falhou'))
  api.dashboard.get.mockResolvedValue(dashboard({ totalCents: 66_666, accountsCents: 100_000, cardsOwedCents: 33_334 }))
  renderInicio()
  const saldo = await block('Saldo total')
  expect(within(saldo).getByText('hoje, contas menos cartões')).toBeInTheDocument()
  expect(within(saldo).getByText('Contas R$ 1.000,00 · Cartões − R$ 333,34')).toBeInTheDocument()
})

test('o número dos cartões no saldo é líquido (desconta o pago a mais): o saldo diz, sem conta na tela', async () => {
  api.cards.list.mockResolvedValue([roxinho, laranja, azul])
  api.dashboard.get.mockResolvedValue(dashboard({ totalCents: 1_000_000, accountsCents: 1_084_554, cardsOwedCents: 84_554 }))
  renderInicio()
  const parts = within(await block('Saldo total')).getByText('Contas R$ 10.845,54 · Cartões − R$ 845,54')
  expect(parts).toHaveTextContent('(já descontado o que foi pago a mais)')
})

test('sem nada pago a mais, o saldo não fala disso', async () => {
  api.cards.list.mockResolvedValue([roxinho, laranja])
  api.dashboard.get.mockResolvedValue(dashboard({ totalCents: 1_000_000, accountsCents: 1_091_220, cardsOwedCents: 91_220 }))
  renderInicio()
  expect(within(await block('Saldo total')).queryByText(/pago a mais/)).toBeNull()
})

test('"Cartões" no Início diz o devido de hoje somado (bruto): o adiantado de um cartão não paga outro', async () => {
  api.cards.list.mockResolvedValue([roxinho, laranja, azul])
  // Líquido do painel: 712,20 + 200,00 − 66,66 = 845,54; bruto: 912,20.
  api.dashboard.get.mockResolvedValue(dashboard({ cardsOwedCents: 84_554 }))
  renderInicio()
  const cards = await block('Cartões')
  expect(within(cards).getByText('R$ 912,20 devido hoje')).toBeInTheDocument()
  expect(cards).not.toHaveTextContent('845,54')
})

// ---- período e gráficos (como antes) ----

test('trocar o período pede o painel do novo período e guarda a escolha', async () => {
  renderInicio()
  await block('Saldo total')
  api.dashboard.get.mockResolvedValue(dashboard({ incomeCents: 0, expenseCents: 8640 }))

  await userEvent.click(screen.getByRole('radio', { name: 'Semana' }))
  expect(api.dashboard.get).toHaveBeenLastCalledWith('semana', today)
  expect(api.settings.set).toHaveBeenCalledWith('periodoInicio', 'semana')
  expect(await within(card$('Entradas e saídas')).findByText('R$ 86,40')).toBeInTheDocument()

  await userEvent.click(screen.getByRole('radio', { name: 'Dia' }))
  expect(api.dashboard.get).toHaveBeenLastCalledWith('dia', today)
  expect(api.settings.set).toHaveBeenLastCalledWith('periodoInicio', 'dia')
  expect(within(card$('Entradas e saídas')).getByText('hoje')).toBeInTheDocument()
})

test('o período guardado é o primeiro pedido', async () => {
  api.settings.get.mockResolvedValue('dia')
  renderInicio()
  await block('Saldo total')
  expect(api.dashboard.get).toHaveBeenCalledWith('dia', today)
  expect(api.dashboard.get).not.toHaveBeenCalledWith('mes', today)
  expect(screen.getByRole('radio', { name: 'Dia' })).toBeChecked()
})

test('só transferência: entradas e saídas ficam em R$ 0,00 e o gráfico avisa que não há nada', async () => {
  const transfer: Transaction = {
    id: 1, kind: 'transferencia', status: 'pago', date: today, amountCents: 20000,
    accountId: 1, cardId: null, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null, recurrence: null, destAccountId: 2, categoryId: null, description: 'Saque', notes: '', tags: []
  }
  const accounts = [nubank, carteira]
  const txs = [transfer]
  const range = { from: '2026-12-01', to: '2026-12-31' }
  api.accounts.list.mockResolvedValue(accounts.map((a) => ({ ...a, balanceCents: 0 })))
  api.dashboard.get.mockResolvedValue({
    totalCents: totalBalance(accounts, txs, today),
    accountsCents: totalBalance(accounts, txs, today), cardsOwedCents: 0, cardsCommittedCents: 0, agenda: [],
    monthToPayCents: 0, overdueBeforeMonthCents: 0, monthToReceiveCents: 0, receiveOverdueBeforeMonthCents: 0,
    ...periodSummary(txs, range),
    byCategory: spendingByCategory(txs, categories as never, range),
    netWorth: netWorthSeries(accounts, txs, 6, today),
    recent: txs,
    pendingCount: 0
  } satisfies Dashboard)

  renderInicio()
  expect(within(await block('Saldo total')).getByText('R$ 1.050,00')).toBeInTheDocument()
  const flows = card$('Entradas e saídas')
  expect(within(flows).getByText('Entradas').closest('div')).toHaveTextContent('R$ 0,00')
  expect(within(flows).getByText('Saídas').closest('div')).toHaveTextContent('R$ 0,00')
  expect(within(card$('Gastos por categoria')).getByText('Nada neste período')).toBeInTheDocument()
  expect(within(card$('Últimos lançamentos')).getByText('Saque')).toBeInTheDocument()
})

test('sem nenhuma conta, convida a criar a primeira e leva para Contas', async () => {
  api.accounts.list.mockResolvedValue([])
  renderInicio()
  expect(await screen.findByText('Comece pela sua primeira conta')).toBeInTheDocument()
  expect(screen.queryByRole('radiogroup', { name: 'Período' })).not.toBeInTheDocument()
  expect(screen.queryByText('Saldo total')).not.toBeInTheDocument()
  expect(screen.queryByText('Próximas contas')).not.toBeInTheDocument()
  expect(api.dashboard.get).not.toHaveBeenCalled()

  await userEvent.click(screen.getByRole('button', { name: 'Criar a primeira conta' }))
  expect(navState()).toMatchObject({ screen: 'contas' })
})

test('clicar numa barra abre Lançamentos filtrado pela categoria, no mês', async () => {
  renderInicio()
  const bar = await screen.findByRole('button', { name: brl('Restaurante: R$ 1.410,00. Ver lançamentos') })
  await userEvent.click(bar)
  expect(listPreset()).toEqual({ month: today, filters: { categoryId: 11 } })
  await waitFor(() => expect(navState()).toMatchObject({ screen: 'lancamentos' }))
})

test('em Semana, a barra leva o intervalo da semana (o total da lista bate com o da barra)', async () => {
  renderInicio()
  await block('Saldo total')
  await userEvent.click(screen.getByRole('radio', { name: 'Semana' }))
  await userEvent.click(await screen.findByRole('button', { name: brl('Restaurante: R$ 1.410,00. Ver lançamentos') }))
  expect(listPreset()).toEqual({ month: today, range: periodRange('semana', today), filters: { categoryId: 11 } })
})

test('a barra em destaque é a da maior categoria, mesmo fora de ordem', async () => {
  api.dashboard.get.mockResolvedValue(
    dashboard({
      byCategory: [
        { categoryId: 11, name: 'Restaurante', artKey: 'categorias/restaurante', cents: 141000 },
        { categoryId: 10, name: 'Mercado', artKey: 'categorias/mercado', cents: 250000 },
        { categoryId: 12, name: 'Lazer', artKey: null, cents: 90000 }
      ]
    })
  )
  renderInicio()
  await block('Saldo total')
  const chart = card$('Gastos por categoria')
  const shapes = [...chart.querySelectorAll('svg rect[data-bar-shape]')]
  const names = within(chart).getAllByRole('rowheader').map((th) => th.textContent)
  const highlighted = shapes.findIndex((r) => r.hasAttribute('data-highlight'))
  expect(chart.querySelectorAll('svg rect[data-highlight]')).toHaveLength(1)
  expect(names[highlighted]).toBe('Mercado')
  expect(names).toEqual(['Mercado', 'Restaurante', 'Lazer'])
})

test('"Sem categoria" aparece no gráfico, mas sem clique', async () => {
  api.dashboard.get.mockResolvedValue(
    dashboard({
      byCategory: [
        { categoryId: 10, name: 'Mercado', artKey: 'categorias/mercado', cents: 250000 },
        { categoryId: 0, name: 'Sem categoria', artKey: null, cents: 30000 }
      ]
    })
  )
  renderInicio()
  await screen.findByRole('button', { name: /^Mercado:/ })
  expect(screen.queryByRole('button', { name: /^Sem categoria:/ })).not.toBeInTheDocument()
  expect(within(card$('Gastos por categoria')).getByRole('rowheader', { name: 'Sem categoria' })).toBeInTheDocument()
})

test('categoria que só teve estorno no período (gasto abaixo de zero) não vira barra de gasto', async () => {
  api.dashboard.get.mockResolvedValue(
    dashboard({
      byCategory: [
        { categoryId: 10, name: 'Mercado', artKey: 'categorias/mercado', cents: 250000 },
        { categoryId: 12, name: 'Lazer', artKey: null, cents: -4000 }
      ]
    })
  )
  renderInicio()
  await screen.findByRole('button', { name: /^Mercado:/ })
  expect(within(card$('Gastos por categoria')).queryByRole('rowheader', { name: 'Lazer' })).not.toBeInTheDocument()
})

test('falha ao guardar o período: a troca vale e o erro vai para o log', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  api.settings.set.mockRejectedValue(new Error('ponte caiu'))
  renderInicio()
  await block('Saldo total')
  await userEvent.click(screen.getByRole('radio', { name: 'Semana' }))
  expect(screen.getByRole('radio', { name: 'Semana' })).toBeChecked()
  await waitFor(() => expect(log).toHaveBeenCalledWith('início: não foi possível guardar o período', expect.any(String)))
  log.mockRestore()
})

test('sem conta, o convite traz o Nino grande e nenhum outro', async () => {
  api.accounts.list.mockResolvedValue([])
  renderInicio()
  await screen.findByText('Comece pela sua primeira conta')
  expect(screen.getAllByRole('img', { name: 'Nino acenando' })).toHaveLength(1)
  expect(screen.getByRole('button', { name: 'Lançar' }).className).not.toMatch(/primary/)
})

test('lançamentos recentes do cartão: compra com o nome do cartão abre o editor; pagamento não tem clique', async () => {
  api.cards.list.mockResolvedValue([{ ...roxinho, id: 5, current: null, due: null }])
  const base = {
    status: 'pago', date: today, destAccountId: null, destCardId: null, invoiceMoved: false, installment: null, recurrence: null,
    notes: '', tags: []
  }
  const compra = { ...base, id: 1, kind: 'despesa', amountCents: 8990, accountId: null, cardId: 5, invoiceId: 31, categoryId: 10, description: 'Pizza' }
  const pagamento = {
    ...base, id: 2, kind: 'transferencia', amountCents: 40000, accountId: 1, cardId: null, destCardId: 5, invoiceId: 31,
    categoryId: null, description: 'Pagamento da fatura'
  }
  api.dashboard.get.mockResolvedValue(dashboard({ recent: [compra, pagamento] as Transaction[] }))
  renderInicio()
  const pizza = await screen.findByRole('button', { name: /Pizza/ })
  await waitFor(() => expect(pizza).toHaveTextContent('Roxinho'))
  expect(pizza).not.toHaveTextContent('Conta')
  const pay = screen.getByText('Pagamento da fatura').closest('li') as HTMLElement
  expect(within(pay).queryByRole('button')).toBeNull()
  expect(pay).toHaveTextContent('Nubank → Roxinho')
})

// ---- planejamento ----

test('orçamento do mês: só as categorias com limite, o que sobra e o que passou; sem limite, o bloco some', async () => {
  api.budgets.list.mockResolvedValue([
    { categoryId: 10, limitCents: 200_000 },
    { categoryId: 11, limitCents: 300_000 }
  ])
  renderInicio()
  const el = await block('Orçamento do mês')
  // Mercado passou (R$ 2.500,00 de R$ 2.000,00); Restaurante sobra.
  expect(within(el).getByText('Passou R$ 500,00')).toBeInTheDocument()
  expect(within(el).getByText('Sobram R$ 1.590,00')).toBeInTheDocument()
  const bars = within(el).getAllByRole('progressbar')
  expect(bars[0]).toHaveAttribute('aria-label', 'Mercado: 125% do limite')
  expect(bars[0]).toHaveAttribute('aria-valuenow', '100')
  // O gasto do mês é o do painel do mês de hoje.
  expect(api.dashboard.get).toHaveBeenCalledWith('mes', today)
})

test('sem nenhum limite, nada de orçamento no Início', async () => {
  renderInicio()
  await block('Saldo total')
  expect(screen.queryByRole('heading', { name: 'Orçamento do mês' })).toBeNull()
})

test('previsto para o fim do mês: saldo de hoje + a receber − a pagar, com a conta aberta ao tocar', async () => {
  api.dashboard.get.mockResolvedValue(dashboard({ accountsCents: 300_000, monthToReceiveCents: 50_000, monthToPayCents: 120_000 }))
  renderInicio()
  const el = await block('Previsto para o fim do mês')
  const figure = within(el).getByRole('button', { name: /Sobram R\$\s2\.300,00/ })
  expect(figure).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(figure)
  expect(within(el).getByText('Saldo de hoje nas contas').nextSibling).toHaveTextContent('R$ 3.000,00')
  expect(within(el).getByText('+ A receber até o fim do mês').nextSibling).toHaveTextContent('R$ 500,00')
  expect(within(el).getByText('− A pagar até o fim do mês').nextSibling).toHaveTextContent('R$ 1.200,00')
})

test('previsto: faltam, e o que as pessoas devem à parte', async () => {
  api.dashboard.get.mockResolvedValue(dashboard({ accountsCents: 10_000, monthToReceiveCents: 0, monthToPayCents: 25_000 }))
  api.people.summary.mockResolvedValue([
    { personId: 1, name: 'Ana', monthCents: 0, owedCents: 20_000, laterCents: 0, totalCents: 20_000, paidMonthCents: 0 }
  ])
  renderInicio()
  const el = await block('Previsto para o fim do mês')
  expect(within(el).getByRole('button', { name: /Faltam R\$\s150,00/ })).toBeInTheDocument()
  expect(await within(el).findByText(/Se as pessoas pagarem o que devem \(R\$ 200,00\): sobram R\$ 50,00/)).toBeInTheDocument()
  expect(api.people.summary).toHaveBeenCalledWith('2026-12')
})

test('evolução: a sobra de cada um dos últimos 6 meses, positiva e negativa', async () => {
  api.planning.months.mockResolvedValue([
    { month: '2026-07', incomeCents: 500_000, expenseCents: 400_000 },
    { month: '2026-08', incomeCents: 500_000, expenseCents: 550_000 },
    { month: '2026-09', incomeCents: 0, expenseCents: 0 },
    { month: '2026-10', incomeCents: 500_000, expenseCents: 300_000 },
    { month: '2026-11', incomeCents: 500_000, expenseCents: 500_000 },
    { month: '2026-12', incomeCents: 100_000, expenseCents: 150_000 }
  ])
  renderInicio()
  const el = await block('Evolução')
  expect(api.planning.months).toHaveBeenCalledWith('2026-12', 6)
  const rows = within(el).getAllByRole('row')
  expect(rows.map((r) => r.textContent?.replace(/\s/g, ' '))).toEqual([
    'julR$ 1.000,00', 'ago− R$ 500,00', 'setR$ 0,00', 'outR$ 2.000,00', 'novR$ 0,00', 'dez− R$ 500,00'
  ])
  expect(el.querySelectorAll('[data-sign="-1"]')).toHaveLength(2)
  expect(within(el).getByText('Nos 6 meses, sobraram R$ 2.000,00.')).toBeInTheDocument()
})
