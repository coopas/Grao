import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { CalendarItem, CardSummary, Dashboard, GraoApi } from '../../src/shared/api'
import type { InvoiceView, Transaction } from '../../src/shared/types'

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn() },
  categories: { list: vi.fn() },
  cards: { list: vi.fn(), invoices: vi.fn(), pay: vi.fn() },
  calendar: { get: vi.fn() },
  dashboard: { get: vi.fn() },
  transactions: { update: vi.fn(), remove: vi.fn() },
  recurrences: { settle: vi.fn() }
}))
const entry = vi.hoisted(() => ({ openQuickEntry: vi.fn(), openTransactionEditor: vi.fn() }))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})
vi.mock('../../src/renderer/features/transaction-form/QuickEntry', () => ({
  openQuickEntry: entry.openQuickEntry,
  openTransactionEditor: entry.openTransactionEditor,
  QuickEntry: () => null
}))

import { calendarGrid, weeksIn } from '../../src/renderer/features/calendar/grid'
import { itemCents } from '../../src/renderer/features/calendar/items'
import { queryClient } from '../../src/renderer/queries'
import { Calendario, forgetCalendarPosition } from '../../src/renderer/screens/Calendario'
import { ToastProvider } from '../../src/renderer/ui/Toast'

const grao = (window as unknown as { grao: Partial<GraoApi> }).grao
grao.accounts = api.accounts as unknown as GraoApi['accounts']
grao.categories = api.categories as unknown as GraoApi['categories']
grao.cards = api.cards as unknown as GraoApi['cards']
grao.calendar = api.calendar as unknown as GraoApi['calendar']
grao.dashboard = api.dashboard as unknown as GraoApi['dashboard']
grao.transactions = api.transactions as unknown as GraoApi['transactions']
grao.recurrences = api.recurrences as unknown as GraoApi['recurrences']

const nubank = { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 100_000, archived: false, balanceCents: 100_000 }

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

// Hoje é terça, 15/12/2026. Roxinho: dezembro fechou dia 3 e vence hoje; janeiro está aberta.
// Laranjinha: dezembro fechou dia 1 e venceu dia 5 sem pagamento.
const roxDez = invoice({ id: 21, purchasesCents: 42_230, totalCents: 42_230, remainingCents: 42_230, ownRemainingCents: 42_230, dueCents: 42_230, state: 'fechada' })
const roxJan = invoice({
  id: 22, closeMonth: '2027-01', closingDate: '2027-01-03', dueDate: '2027-01-15', purchasesCents: 28_990, totalCents: 28_990,
  remainingCents: 28_990, ownRemainingCents: 28_990, dueCents: 28_990
})
const larDez = invoice({
  id: 31, cardId: 3, closingDate: '2026-12-01', dueDate: '2026-12-05', purchasesCents: 20_000, totalCents: 20_000,
  remainingCents: 20_000, ownRemainingCents: 20_000, dueCents: 20_000, state: 'vencida'
})
const larJan = invoice({ id: 32, cardId: 3, closeMonth: '2027-01', closingDate: '2027-01-01', dueDate: '2027-01-05' })

function card(over: Partial<CardSummary>): CardSummary {
  return {
    id: 2, name: 'Roxinho', limitCents: 500_000, closingDay: 3, dueDay: 15, payAccountId: 1, artKey: null, archived: false,
    position: { owedCents: 71_220, committedCents: 0, availableCents: 428_780, openMonth: '2027-01' },
    current: roxJan, due: roxDez,
    ...over
  }
}
const roxinho = card({})
const laranja = card({ id: 3, name: 'Laranjinha', closingDay: 1, dueDay: 5, current: larJan, due: larDez })

function tx(over: Partial<Transaction>): Transaction {
  return {
    id: 1, kind: 'despesa', status: 'pendente', date: '2026-12-05', amountCents: 120_000, accountId: 1, cardId: null,
    destAccountId: null, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null, recurrence: null,
    categoryId: null, description: 'Aluguel', notes: '', tags: [],
    ...over
  }
}
const aluguel = tx({ id: 41 })
const luz = tx({ id: 42, date: '2026-12-20', amountCents: 18_000, description: 'Luz' })
const academia = tx({ id: 43, status: 'pago', date: '2026-12-15', amountCents: 11_900, description: 'Academia', recurrence: { id: 4, date: '2026-12-15' } })

const previsto = (
  recurrenceId: number, date: string, description: string, amountCents: number,
  over: Partial<Extract<CalendarItem, { type: 'previsto' }>> = {}
): CalendarItem => ({
  type: 'previsto', date, recurrenceId, kind: 'despesa', description, amountCents, accountId: 1, cardId: null, destAccountId: null,
  categoryId: null, auto: false, ...over
})

const ITEMS: CalendarItem[] = [
  { type: 'lancamento', date: '2026-12-05', tx: aluguel },
  { type: 'fatura', date: '2026-12-05', cardId: 3, cardName: 'Laranjinha', invoiceId: 31, remainingCents: 20_000, state: 'vencida' },
  { type: 'lancamento', date: '2026-12-15', tx: academia },
  { type: 'fatura', date: '2026-12-15', cardId: 2, cardName: 'Roxinho', invoiceId: 21, remainingCents: 42_230, state: 'fechada' },
  // Um dia cheio: cinco itens.
  { type: 'lancamento', date: '2026-12-20', tx: luz },
  previsto(8, '2026-12-20', 'Streaming', 5_590, { accountId: null, cardId: 2, auto: true }),
  previsto(9, '2026-12-20', 'Celular', 4_990, { auto: true }),
  previsto(10, '2026-12-20', 'Salário', 500_000, { kind: 'receita', auto: true }),
  previsto(11, '2026-12-20', 'Seguro', 6_430),
  { type: 'fechamento', date: '2027-01-03', cardId: 2, cardName: 'Roxinho', invoiceId: 22 },
  previsto(7, '2027-01-05', 'Internet', 9_990),
  // A aberta do Laranjinha sem compras (o resto já venceu em dezembro): nada a pagar por ela agora.
  { type: 'fatura', date: '2027-01-05', cardId: 3, cardName: 'Laranjinha', invoiceId: 32, remainingCents: 0, state: 'aberta' },
  { type: 'fatura', date: '2027-01-15', cardId: 2, cardName: 'Roxinho', invoiceId: 22, remainingCents: 28_990, state: 'aberta' }
]

let items: CalendarItem[] = ITEMS

function dashboard(over: Partial<Dashboard> = {}): Dashboard {
  return {
    totalCents: 0, incomeCents: 0, expenseCents: 0, accountsCents: 0, cardsOwedCents: 0, cardsCommittedCents: 0,
    agenda: [ITEMS[1] as Dashboard['agenda'][number]], monthToPayCents: 215_550, byCategory: [], netWorth: [], recent: [],
    upcoming: [], pendingCount: 2,
    ...over
  }
}

function renderScreen() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Calendario />
      </ToastProvider>
    </QueryClientProvider>
  )
}

const grid = (name = 'Dezembro de 2026') => screen.findByRole('grid', { name })
const day = async (name: RegExp, month?: string) => within(await grid(month)).getByRole('gridcell', { name })
const ok = <T,>(value: T) => ({ ok: true as const, value })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 15, 12))
  queryClient.clear()
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: false } })
  forgetCalendarPosition()
  items = ITEMS
  api.accounts.list.mockReset().mockResolvedValue([nubank])
  api.categories.list.mockReset().mockResolvedValue([])
  api.cards.list.mockReset().mockResolvedValue([roxinho, laranja])
  api.cards.invoices.mockReset().mockImplementation(async (id: number) => ok(id === 2 ? [roxDez, roxJan] : [larDez, larJan]))
  api.cards.pay.mockReset().mockResolvedValue(ok(tx({ id: 95, kind: 'transferencia', status: 'pago', date: '2026-12-15', amountCents: 42_230, destCardId: 2, invoiceId: 21 })))
  api.calendar.get.mockReset().mockImplementation(async (from: string, to: string) => items.filter((i) => i.date >= from && i.date <= to))
  api.dashboard.get.mockReset().mockResolvedValue(dashboard())
  api.transactions.update.mockReset().mockImplementation(async (id: number, input: object) => ok({ ...aluguel, ...input, id }))
  api.transactions.remove.mockReset()
  api.recurrences.settle.mockReset().mockResolvedValue(ok(tx({ id: 90, status: 'pago', description: 'Internet' })))
  entry.openQuickEntry.mockReset()
  entry.openTransactionEditor.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

// ---- a grade ----

test('grade de dezembro de 2026 começa no domingo 29/11 e tem 42 dias', () => {
  const g = calendarGrid('2026-12')
  expect(g).toHaveLength(42)
  expect(g[0]).toBe('2026-11-29')
  expect(g[41]).toBe('2027-01-09')
})

test('fevereiro de 2026 começa num domingo', () => expect(calendarGrid('2026-02')[0]).toBe('2026-02-01'))

test('semanas de cada mês: 4, 5 ou 6 linhas', () => {
  expect(weeksIn('2026-02')).toBe(4)
  expect(weeksIn('2026-12')).toBe(5)
  expect(weeksIn('2027-01')).toBe(6)
})

test('o valor de cada item vem de um lugar só', () => {
  expect(itemCents(ITEMS[1])).toBe(20_000)
  expect(itemCents(ITEMS[0])).toBe(120_000)
  expect(itemCents(ITEMS[10])).toBe(9_990)
  expect(itemCents(ITEMS[9])).toBeNull()
})

test('dezembro tem 5 semanas a partir do domingo 29/11, janeiro tem 6, e cada mês pede a sua faixa', async () => {
  renderScreen()
  const dez = await grid()
  // A linha dos dias da semana mais as semanas.
  expect(within(dez).getAllByRole('row')).toHaveLength(1 + 5)
  expect(within(dez).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'])
  const cells = within(dez).getAllByRole('gridcell')
  expect(cells).toHaveLength(35)
  expect(cells[0]).toHaveAccessibleName(/^domingo, 29 de novembro/)
  expect(cells[0]).toHaveAttribute('data-outside', 'true')
  expect(cells[34]).toHaveAccessibleName(/^sábado, 2 de janeiro/)
  expect(api.calendar.get).toHaveBeenCalledWith('2026-11-29', '2027-01-02')

  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  const jan = await grid('Janeiro de 2027')
  expect(within(jan).getAllByRole('row')).toHaveLength(1 + 6)
  expect(within(jan).getAllByRole('gridcell')[0]).toHaveAccessibleName(/^domingo, 27 de dezembro/)
  expect(api.calendar.get).toHaveBeenCalledWith('2026-12-27', '2027-02-06')

  await userEvent.click(screen.getByRole('button', { name: 'Mês anterior' }))
  await userEvent.click(screen.getByRole('button', { name: 'Mês anterior' }))
  await grid('Novembro de 2026')
  expect(api.calendar.get).toHaveBeenCalledWith('2026-11-01', '2026-12-05')
})

test('hoje fica marcado', async () => {
  renderScreen()
  const today = await day(/, 15 de dezembro/)
  expect(today).toHaveAttribute('aria-current', 'date')
  expect(today).toHaveAccessibleName(/^terça, 15 de dezembro, hoje/)
  expect(await day(/, 16 de dezembro/)).not.toHaveAttribute('aria-current')
})

test('os itens ficam nos seus dias, cada um com o nome por extenso', async () => {
  renderScreen()
  const cinco = await day(/^sábado, 5 de dezembro/)
  await waitFor(() => expect(cinco).toHaveAccessibleName('sábado, 5 de dezembro, 2 itens'))
  expect(within(cinco).getByText('Aluguel · venceu há 10 dias · Nubank · R$ 1.200,00')).toBeInTheDocument()
  expect(within(cinco).getByText('Fatura Laranjinha · venceu há 10 dias · R$ 200,00')).toBeInTheDocument()
  // As marcas visíveis: o texto curto e o valor.
  // O nome do cartão com o ícone do cartão: o vencimento (o fechamento tem o cadeado).
  expect(within(cinco).getByText('Laranjinha').closest('li')).toHaveAttribute('data-kind', 'fatura')
  expect(within(cinco).getByText('200,00')).toBeInTheDocument()

  const hoje = await day(/, 15 de dezembro/)
  expect(within(hoje).getByText('Fatura Roxinho · vence hoje · R$ 422,30')).toBeInTheDocument()
  expect(within(hoje).getByText('Academia · paga · conta fixa · Nubank · R$ 119,00')).toBeInTheDocument()
  expect(within(hoje).getByText('Roxinho').closest('li')).toHaveAttribute('title', 'Fatura Roxinho · vence hoje · R$ 422,30')
})

test('mais de três itens num dia: três marcas e "+N"', async () => {
  renderScreen()
  const vinte = await day(/, 20 de dezembro/)
  await waitFor(() => expect(within(vinte).getAllByRole('listitem')).toHaveLength(3))
  expect(within(vinte).getByText('+2')).toBeInTheDocument()
  expect(vinte).toHaveAccessibleName('domingo, 20 de dezembro, 5 itens')
})

test('as previstas dizem "previsto"', async () => {
  renderScreen()
  const vinte = await day(/, 20 de dezembro/)
  await waitFor(() => expect(within(vinte).getByText('Streaming · previsto · Roxinho · entra na fatura · R$ 55,90')).toBeInTheDocument())
  expect(within(vinte).getByText('Celular · previsto · Nubank · automática · R$ 49,90')).toBeInTheDocument()
  expect(within(vinte).getByText('Streaming').closest('li')).toHaveAttribute('data-tone', 'previsto')
})

// ---- o painel do dia ----

test('dia com fatura vencida e pendente mostra as marcas e abre o painel', async () => {
  renderScreen()
  const cinco = await day(/, 5 de dezembro/)
  await waitFor(() => expect(within(cinco).getByText('Laranjinha')).toBeInTheDocument())
  expect(within(cinco).getByText('Laranjinha').closest('li')).toHaveAttribute('data-tone', 'vencido')
  await userEvent.click(cinco)
  const panel = await screen.findByRole('dialog', { name: 'Sábado, 5 de dezembro' })
  const fatura = within(panel).getByRole('listitem', { name: 'Fatura Laranjinha · venceu há 10 dias · R$ 200,00' })
  expect(within(fatura).getByRole('button', { name: 'Pagar fatura' })).toBeInTheDocument()
  expect(within(fatura).getByRole('button', { name: 'Ver fatura' })).toBeInTheDocument()
  const pendente = within(panel).getByRole('listitem', { name: 'Aluguel · venceu há 10 dias · Nubank · R$ 1.200,00' })
  expect(within(pendente).getByRole('button', { name: 'Marcar como pago' })).toBeInTheDocument()
  expect(within(pendente).getByRole('button', { name: 'Abrir lançamento' })).toBeInTheDocument()
})

test('o painel diz cada tipo com as suas palavras e uma ação', async () => {
  renderScreen()
  await userEvent.click(await day(/, 20 de dezembro/))
  const panel = await screen.findByRole('dialog', { name: 'Domingo, 20 de dezembro' })
  const row = (name: string) => within(panel).getByRole('listitem', { name })
  expect(within(row('Luz · vence em 5 dias · Nubank · R$ 180,00')).getByRole('button', { name: 'Marcar como pago' })).toBeInTheDocument()
  // No cartão e automática: sem botão de pagar, só o que vai acontecer.
  const streaming = row('Streaming · previsto · Roxinho · entra na fatura · R$ 55,90')
  expect(within(streaming).queryByRole('button', { name: /Pagar/ })).toBeNull()
  expect(streaming).toHaveTextContent('Roxinho · entra na fatura sozinha no dia')
  expect(row('Celular · previsto · Nubank · automática · R$ 49,90')).toHaveTextContent('Nubank · lançada automaticamente no dia')
  expect(within(row('Seguro · previsto · Nubank · você confirma · R$ 64,30')).getByRole('button', { name: 'Pagar agora' })).toBeInTheDocument()
  expect(within(row('Salário · previsto · Nubank · automática · R$ 5.000,00')).queryByRole('button', { name: /agora/ })).toBeNull()
})

test('o fechamento da fatura aberta diz quanto tem até agora, sem parecer conta a pagar', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  const tres = await day(/, 3 de janeiro/, 'Janeiro de 2027')
  await waitFor(() => expect(within(tres).getByText('Roxinho').closest('li')).toHaveAttribute('data-kind', 'fechamento'))
  expect(within(tres).queryByText('289,90')).toBeNull()
  await userEvent.click(tres)
  const panel = await screen.findByRole('dialog', { name: 'Domingo, 3 de janeiro de 2027' })
  const row = within(panel).getByRole('listitem', { name: 'Fatura Roxinho · fecha em 19 dias · até agora R$ 289,90' })
  expect(within(row).queryByRole('button', { name: 'Pagar fatura' })).toBeNull()
  expect(within(row).getByRole('button', { name: 'Ver fatura' })).toBeInTheDocument()
})

test('pagar a fatura pelo painel abre o pagamento da fatura certa', async () => {
  renderScreen()
  await userEvent.click(await day(/, 15 de dezembro/))
  const panel = await screen.findByRole('dialog', { name: 'Terça, 15 de dezembro' })
  const fatura = within(panel).getByRole('listitem', { name: 'Fatura Roxinho · vence hoje · R$ 422,30' })
  await userEvent.click(within(fatura).getByRole('button', { name: 'Pagar fatura' }))
  const pay = await screen.findByRole('dialog', { name: 'Pagar fatura de dezembro' })
  expect(within(pay).getByLabelText('Valor')).toHaveValue('422,30')
  await userEvent.click(within(pay).getByRole('button', { name: 'Pagar' }))
  await waitFor(() => expect(api.cards.pay).toHaveBeenCalledWith(expect.objectContaining({ cardId: 2, invoiceId: 21, amountCents: 42_230 })))
})

test('marcar como pago no painel pede data e conta', async () => {
  renderScreen()
  await userEvent.click(await day(/, 5 de dezembro/))
  const panel = await screen.findByRole('dialog', { name: 'Sábado, 5 de dezembro' })
  const pendente = within(panel).getByRole('listitem', { name: 'Aluguel · venceu há 10 dias · Nubank · R$ 1.200,00' })
  await userEvent.click(within(pendente).getByRole('button', { name: 'Marcar como pago' }))
  const modal = await screen.findByRole('dialog', { name: 'Marcar como pago' })
  expect(within(modal).getByLabelText('Data do pagamento')).toHaveValue('2026-12-05')
  await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar' }))
  await waitFor(() =>
    expect(api.transactions.update).toHaveBeenCalledWith(41, expect.objectContaining({ status: 'pago', date: '2026-12-05', accountId: 1 }))
  )
  // "Desfazer" volta como estava.
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() =>
    expect(api.transactions.update).toHaveBeenLastCalledWith(41, expect.objectContaining({ status: 'pendente', date: '2026-12-05', accountId: 1 }))
  )
})

test('pagar agora uma prevista chama settle com a ocorrência', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  await userEvent.click(await day(/, 5 de janeiro/, 'Janeiro de 2027'))
  const panel = await screen.findByRole('dialog', { name: 'Terça, 5 de janeiro de 2027' })
  const row = within(panel).getByRole('listitem', { name: 'Internet · previsto · Nubank · você confirma · R$ 99,90' })
  await userEvent.click(within(row).getByRole('button', { name: 'Pagar agora' }))
  const modal = await screen.findByRole('dialog', { name: 'Marcar como pago' })
  expect(modal).toHaveTextContent('Internet · R$ 99,90')
  await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar' }))
  await waitFor(() => expect(api.recurrences.settle).toHaveBeenCalledWith(7, '2027-01-05', { date: '2026-12-15', accountId: 1 }))
  // "Desfazer" apaga o pagamento feito antes do dia (a ocorrência volta a ser prevista).
  api.transactions.remove.mockResolvedValue(ok(tx({ id: 90 })))
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.transactions.remove).toHaveBeenCalledWith(90))
})

test('fatura sem nada a pagar agora: sem valor na grade e sem "Pagar fatura"', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  const cinco = await day(/, 5 de janeiro/, 'Janeiro de 2027')
  await waitFor(() => expect(within(cinco).getByText('Laranjinha').closest('li')).toHaveAttribute('data-tone', 'previsto'))
  expect(within(cinco).queryByText('0,00')).toBeNull()
  await userEvent.click(cinco)
  const panel = await screen.findByRole('dialog', { name: 'Terça, 5 de janeiro de 2027' })
  const row = within(panel).getByRole('listitem', { name: 'Fatura Laranjinha · vence em 21 dias · aberta, até agora · R$ 0,00' })
  expect(within(row).queryByRole('button', { name: 'Pagar fatura' })).toBeNull()
  expect(within(row).getByRole('button', { name: 'Ver fatura' })).toBeInTheDocument()
})

test('"Lançar neste dia" abre o lançamento rápido com a data do dia', async () => {
  renderScreen()
  await userEvent.click(await day(/, 5 de dezembro/))
  const panel = await screen.findByRole('dialog', { name: 'Sábado, 5 de dezembro' })
  await userEvent.click(within(panel).getByRole('button', { name: 'Lançar neste dia' }))
  expect(entry.openQuickEntry).toHaveBeenCalledWith({ date: '2026-12-05' })
})

test('setas movem o foco entre dias, PageUp/PageDown trocam o mês, Home volta a hoje e Enter abre', async () => {
  renderScreen()
  const hoje = await day(/, 15 de dezembro/)
  expect(hoje).toHaveAttribute('tabindex', '0')
  hoje.focus()
  await userEvent.keyboard('{ArrowRight}')
  expect(document.activeElement).toHaveAccessibleName(/^quarta, 16 de dezembro/)
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toHaveAccessibleName(/^quarta, 23 de dezembro/)
  await userEvent.keyboard('{ArrowLeft}{ArrowUp}')
  expect(document.activeElement).toHaveAccessibleName(/^terça, 15 de dezembro/)
  await userEvent.keyboard('{PageDown}')
  await grid('Janeiro de 2027')
  await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^sexta, 15 de janeiro/))
  await userEvent.keyboard('{PageUp}')
  await grid('Dezembro de 2026')
  await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^terça, 15 de dezembro/))
  await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}')
  await grid('Janeiro de 2027')
  await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^terça, 5 de janeiro/))
  await userEvent.keyboard('{Home}')
  await grid('Dezembro de 2026')
  await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^terça, 15 de dezembro/))
  await userEvent.keyboard('{Enter}')
  expect(await screen.findByRole('dialog', { name: 'Terça, 15 de dezembro' })).toBeInTheDocument()
})

test('"Hoje" volta ao mês de hoje', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  await grid('Fevereiro de 2027')
  await userEvent.click(screen.getByRole('button', { name: 'Hoje' }))
  expect(await day(/, 15 de dezembro/)).toHaveAttribute('aria-current', 'date')
})

test('o mês e o dia escolhidos continuam ao sair e voltar', async () => {
  const first = renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  const cinco = await day(/, 5 de janeiro/, 'Janeiro de 2027')
  await userEvent.click(cinco)
  await userEvent.keyboard('{Escape}')
  first.unmount()
  renderScreen()
  expect(await day(/, 5 de janeiro/, 'Janeiro de 2027')).toHaveAttribute('aria-selected', 'true')
})

// ---- o resumo do mês ----

test('o mês de hoje: a pagar como o Início conta, a receber das previstas e o próximo vencimento', async () => {
  renderScreen()
  const resumo = await screen.findByRole('region', { name: 'Resumo de dezembro' })
  await waitFor(() => expect(within(resumo).getByText('R$ 2.155,50')).toBeInTheDocument())
  expect(within(resumo).getByText('R$ 5.000,00')).toBeInTheDocument()
  expect(api.dashboard.get).toHaveBeenCalledWith('mes', '2026-12-15')
  expect(screen.getByText('Fatura Laranjinha venceu há 10 dias · R$ 200,00')).toBeInTheDocument()
})

test('outro mês: a soma do que fica a pagar nele, sem o fechamento', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  const resumo = await screen.findByRole('region', { name: 'Resumo de janeiro de 2027' })
  // Internet prevista (99,90) + a fatura aberta do Roxinho que vence em janeiro (289,90).
  await waitFor(() => expect(within(resumo).getByText('R$ 389,80')).toBeInTheDocument())
  expect(within(resumo).getByText('R$ 0,00')).toBeInTheDocument()
  expect(screen.getByText('Internet vence em 21 dias · R$ 99,90')).toBeInTheDocument()
})

// ---- estados ----

test('mês sem nada: aviso calmo com o lançamento rápido', async () => {
  renderScreen()
  for (let i = 0; i < 2; i++) await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  await grid('Fevereiro de 2027')
  expect(await screen.findByText('Nada marcado neste mês')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Lançar neste mês' }))
  expect(entry.openQuickEntry).toHaveBeenCalledWith({ date: '2027-02-01' })
})

test('carregando: a grade já está lá, sem itens, marcada como ocupada', async () => {
  api.calendar.get.mockImplementation(() => new Promise(() => {}))
  renderScreen()
  const dez = await grid()
  expect(dez).toHaveAttribute('aria-busy', 'true')
  expect(within(dez).getAllByRole('gridcell')).toHaveLength(35)
  expect(screen.queryByText('Nada marcado neste mês')).toBeNull()
})

test('erro: aviso com "Tentar de novo"', async () => {
  api.calendar.get.mockRejectedValueOnce(new Error('falhou'))
  renderScreen()
  expect(await screen.findByText('Não foi possível carregar o calendário.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  const cinco = await day(/, 5 de dezembro/)
  await waitFor(() => expect(within(cinco).getByText('Laranjinha')).toBeInTheDocument())
  expect(screen.queryByText('Não foi possível carregar o calendário.')).toBeNull()
})

test('o dia virou: "hoje" passa para o dia novo', async () => {
  renderScreen()
  expect(await day(/, 15 de dezembro/)).toHaveAttribute('aria-current', 'date')
  vi.setSystemTime(new Date(2026, 11, 16, 9))
  await act(async () => window.dispatchEvent(new Event('focus')))
  await waitFor(() => expect(within(screen.getByRole('grid')).getByRole('gridcell', { name: /, 16 de dezembro/ })).toHaveAttribute('aria-current', 'date'))
  expect(within(screen.getByRole('grid')).getByRole('gridcell', { name: /, 15 de dezembro/ })).not.toHaveAttribute('aria-current')
})

test('virando o mês, quem olhava o mês de hoje passa para o novo', async () => {
  vi.setSystemTime(new Date(2026, 11, 31, 12))
  renderScreen()
  await grid()
  vi.setSystemTime(new Date(2027, 0, 1, 9))
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(await day(/, 1 de janeiro/, 'Janeiro de 2027')).toHaveAttribute('aria-current', 'date')
})
