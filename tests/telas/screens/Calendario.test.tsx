import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { calendarMonthTotals } from '../../../src/core/summary'
import type { AgendaItem, CalendarEntry, CalendarItem, CardSummary, Dashboard, GraoApi, RecurrenceSummary } from '../../../src/shared/api'
import type { InvoiceView, Transaction } from '../../../src/shared/types'

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn() },
  categories: { list: vi.fn() },
  cards: { list: vi.fn(), invoices: vi.fn(), pay: vi.fn() },
  calendar: { get: vi.fn() },
  dashboard: { get: vi.fn() },
  transactions: { list: vi.fn(), update: vi.fn(), remove: vi.fn() },
  recurrences: { settle: vi.fn(), list: vi.fn(async (): Promise<unknown[]> => []) }
}))
const entry = vi.hoisted(() => ({ openQuickEntry: vi.fn(), openTransactionEditor: vi.fn() }))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})
vi.mock('../../../src/renderer/features/transaction-form/QuickEntry', () => ({
  openQuickEntry: entry.openQuickEntry,
  openTransactionEditor: entry.openTransactionEditor,
  QuickEntry: () => null
}))

import { cellLayout, DayCell, isRoomy, totalLineOf } from '../../../src/renderer/features/calendar/DayCell'
import { calendarGrid, weeksIn } from '../../../src/renderer/features/calendar/grid'
import { itemCents } from '../../../src/renderer/features/calendar/items'
import { clearBillFocus, closeCard, go, useBillFocus, useCardFocus, useNav } from '../../../src/renderer/nav'
import { queryClient } from '../../../src/renderer/queries'
import { Calendario, forgetCalendarPosition } from '../../../src/renderer/screens/Calendario'
import { MOTION_MIRROR_KEY, MotionPrefsProvider } from '../../../src/renderer/ui/motion'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

/** O valor em dinheiro como `formatBRL` escreve (espaços que não quebram dentro do valor). */
const brl = (s: string): string => s.replace(/([−+]) R\$\s/g, '$1\u00a0R$\u00a0').replace(/R\$\s/g, 'R$\u00a0')


const grao = (window as unknown as { grao: Partial<GraoApi> }).grao
grao.accounts = api.accounts as unknown as GraoApi['accounts']
grao.categories = api.categories as unknown as GraoApi['categories']
grao.cards = api.cards as unknown as GraoApi['cards']
grao.calendar = api.calendar as unknown as GraoApi['calendar']
grao.dashboard = api.dashboard as unknown as GraoApi['dashboard']
grao.transactions = api.transactions as unknown as GraoApi['transactions']
grao.recurrences = api.recurrences as unknown as GraoApi['recurrences']

const nubank = { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 100_000, archived: false, balanceCents: 100_000 }
const antiga = { id: 3, name: 'Antiga', type: 'corrente', initialBalanceCents: 0, archived: true, balanceCents: 0 }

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
// Laranjinha: dezembro fechou dia 1 e venceu dia 5 sem pagamento. Azul: a fatura de dezembro já está paga.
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
const azulDez = invoice({ id: 41, cardId: 4, closingDate: '2026-11-30', dueDate: '2026-12-10', purchasesCents: 5_000, paymentsCents: 5_000, totalCents: 5_000, state: 'paga' })

function card(over: Partial<CardSummary>): CardSummary {
  return {
    id: 2, name: 'Roxinho', limitCents: 500_000, closingDay: 3, dueDay: 15, payAccountId: 1, artKey: null, archived: false,
    position: { owedCents: 71_220, committedCents: 0, availableCents: 428_780, openMonth: '2027-01' },
    current: roxJan, due: roxDez, unallocatedCents: 0, advanceCents: 0,
    ...over
  }
}
const roxinho = card({})
const laranja = card({ id: 3, name: 'Laranjinha', closingDay: 1, dueDay: 5, current: larJan, due: larDez })
const azul = card({ id: 4, name: 'Azul', closingDay: 30, dueDay: 10, current: null, due: null })
const INVOICES: Record<number, InvoiceView[]> = { 2: [roxDez, roxJan], 3: [larDez, larJan], 4: [azulDez] }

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
// Conta fixa do dia 18 paga antes, no dia 12.
const agua = tx({ id: 44, status: 'pago', date: '2026-12-12', amountCents: 8_000, description: 'Água', recurrence: { id: 13, date: '2026-12-18' } })
const feira = tx({ id: 45, status: 'pago', date: '2026-12-10', amountCents: 35_680, description: 'Feira' })
const internetNov = tx({ id: 40, date: '2026-11-06', amountCents: 9_990, description: 'Internet', recurrence: { id: 7, date: '2026-11-06' } })
const pendenteArquivada = tx({ id: 60, date: '2026-11-02', amountCents: 5_000, description: 'Conta velha', accountId: 3 })
const PAID = [feira, agua, academia]

const lanc = (t: Transaction, date = t.date): CalendarItem => ({ type: 'lancamento', date, tx: t, amountCents: t.amountCents })
const fatura = (date: string, cardId: number, cardName: string, invoiceId: number, cents: number, state: InvoiceView['state']): CalendarItem =>
  ({ type: 'fatura', date, cardId, cardName, invoiceId, amountCents: cents, state })
const dia = (date: string, spentCents: number, receivedCents = 0): CalendarEntry =>
  ({ type: 'dia', date, spentCents, receivedCents, count: 1, amountCents: spentCents })
const previsto = (
  recurrenceId: number, date: string, description: string, amountCents: number,
  over: Partial<Extract<CalendarItem, { type: 'previsto' }>> = {}
): CalendarItem => ({
  type: 'previsto', date, recurrenceId, kind: 'despesa', description, amountCents, accountId: 1, cardId: null, destAccountId: null,
  categoryId: null, auto: false, ...over
})

const ITEMS: CalendarEntry[] = [
  lanc(aluguel),
  fatura('2026-12-05', 3, 'Laranjinha', 31, 20_000, 'vencida'),
  fatura('2026-12-10', 4, 'Azul', 41, 0, 'paga'),
  dia('2026-12-10', 35_680),
  lanc(agua),
  dia('2026-12-12', 8_000),
  lanc(academia),
  fatura('2026-12-15', 2, 'Roxinho', 21, 42_230, 'fechada'),
  dia('2026-12-15', 11_900),
  // Um dia cheio: cinco itens.
  lanc(luz),
  previsto(8, '2026-12-20', 'Streaming', 5_590, { accountId: null, cardId: 2, auto: true }),
  previsto(9, '2026-12-20', 'Celular', 4_990, { auto: true }),
  previsto(10, '2026-12-20', 'Salário', 500_000, { kind: 'receita', auto: true }),
  previsto(11, '2026-12-20', 'Seguro', 6_430),
  previsto(12, '2026-12-22', 'Freela', 150_000, { kind: 'receita' }),
  { type: 'fechamento', date: '2027-01-03', cardId: 2, cardName: 'Roxinho', invoiceId: 22, soFarCents: 28_990, amountCents: 28_990 },
  previsto(7, '2027-01-05', 'Internet', 9_990),
  // A aberta do Laranjinha sem compras (o resto já venceu em dezembro): nada a pagar por ela agora.
  fatura('2027-01-05', 3, 'Laranjinha', 32, 0, 'aberta'),
  fatura('2027-01-15', 2, 'Roxinho', 22, 28_990, 'aberta')
]
const DEC = ITEMS.filter((i) => i.date.startsWith('2026-12'))

let items: CalendarEntry[] = ITEMS

// O que a API diz do mês de hoje: o que está na grade de dezembro mais a internet de novembro, vencida antes.
const before = 9_990
function dashboard(over: Partial<Dashboard> = {}): Dashboard {
  return {
    totalCents: 0, incomeCents: 0, expenseCents: 0, accountsCents: 0, cardsOwedCents: 0, cardsCommittedCents: 0,
    agenda: [lanc(internetNov) as AgendaItem, ITEMS[1] as AgendaItem],
    monthToPayCents: calendarMonthTotals(DEC, '2026-12').toPayCents + before, overdueBeforeMonthCents: before,
    monthToReceiveCents: calendarMonthTotals(DEC, '2026-12').toReceiveCents, receiveOverdueBeforeMonthCents: 0,
    byCategory: [], netWorth: [], recent: [], pendingCount: 2,
    ...over
  }
}

/** Mostra a tela de destino dos atalhos (fatura, conta fixa). */
function NavProbe() {
  const { screen: s } = useNav()
  const card = useCardFocus()
  const bill = useBillFocus()
  return <output data-testid="nav">{JSON.stringify({ screen: s, card, bill })}</output>
}

function renderScreen(options: { reduced?: boolean } = {}) {
  if (options.reduced) localStorage.setItem(MOTION_MIRROR_KEY, 'true')
  return render(
    <MotionPrefsProvider>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <Calendario />
          <NavProbe />
        </ToastProvider>
      </QueryClientProvider>
    </MotionPrefsProvider>
  )
}

const grid = (name = 'Dezembro de 2026') => screen.findByRole('grid', { name })
/** A célula do dia ("5 de dezembro"): pelo começo do nome acessível ("sábado, 5 de dezembro…"). */
const day = async (date: string, month?: string) => within(await grid(month)).getByRole('gridcell', { name: new RegExp(`^[^,]+, ${date}(?![0-9])`) })
const marksOf = (cell: HTMLElement) => cell.querySelectorAll('li[data-tone]')
const ok = <T,>(value: T) => ({ ok: true as const, value })
const navState = () => JSON.parse(screen.getByTestId('nav').textContent ?? '{}')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 15, 12))
  queryClient.clear()
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: false } })
  forgetCalendarPosition()
  go('inicio')
  closeCard()
  clearBillFocus()
  items = ITEMS
  api.accounts.list.mockReset().mockResolvedValue([nubank, antiga])
  api.categories.list.mockReset().mockResolvedValue([])
  api.cards.list.mockReset().mockResolvedValue([roxinho, laranja, azul])
  api.cards.invoices.mockReset().mockImplementation(async (id: number) => ok(INVOICES[id] ?? []))
  api.cards.pay.mockReset().mockResolvedValue(ok(tx({ id: 95, kind: 'transferencia', status: 'pago', date: '2026-12-15', amountCents: 42_230, destCardId: 2, invoiceId: 21 })))
  api.calendar.get.mockReset().mockImplementation(async (from: string, to: string, options?: { days?: boolean }) =>
    items.filter((i) => i.date >= from && i.date <= to && (i.type !== 'dia' || options?.days === true))
  )
  api.dashboard.get.mockReset().mockResolvedValue(dashboard())
  api.transactions.list.mockReset().mockImplementation(async (f: { from?: string; to?: string; status?: string }) => {
    const rows = PAID.filter((t) => (!f.from || t.date >= f.from) && (!f.to || t.date <= f.to) && (!f.status || t.status === f.status))
    return { rows, total: rows.length }
  })
  api.transactions.update.mockReset().mockImplementation(async (id: number, input: object) => ok({ ...aluguel, ...input, id }))
  api.transactions.remove.mockReset().mockImplementation(async (id: number) => ok(tx({ id })))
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

test('o valor de cada item vem de um lugar só (amountCents)', () => {
  expect(itemCents(ITEMS[1] as CalendarItem)).toBe(20_000)
  expect(itemCents(ITEMS[0] as CalendarItem)).toBe(120_000)
  expect(itemCents(previsto(7, '2027-01-05', 'Internet', 9_990))).toBe(9_990)
  // Fechamento não é conta a pagar.
  expect(itemCents(ITEMS[15] as CalendarItem)).toBeNull()
})

test('dezembro tem 5 semanas a partir do domingo 29/11, janeiro tem 6, e cada mês pede a sua faixa com os totais', async () => {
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
  expect(api.calendar.get).toHaveBeenCalledWith('2026-11-29', '2027-01-02', { days: true })

  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  const jan = await grid('Janeiro de 2027')
  expect(within(jan).getAllByRole('row')).toHaveLength(1 + 6)
  expect(within(jan).getAllByRole('gridcell')[0]).toHaveAccessibleName(/^domingo, 27 de dezembro/)
  expect(api.calendar.get).toHaveBeenCalledWith('2026-12-27', '2027-02-06', { days: true })

  await userEvent.click(screen.getByRole('button', { name: 'Mês anterior' }))
  await userEvent.click(screen.getByRole('button', { name: 'Mês anterior' }))
  await grid('Novembro de 2026')
  expect(api.calendar.get).toHaveBeenCalledWith('2026-11-01', '2026-12-05', { days: true })
})

test('hoje fica marcado', async () => {
  renderScreen()
  const today = await day('15 de dezembro')
  expect(today).toHaveAttribute('aria-current', 'date')
  expect(today).toHaveAccessibleName(/^terça, 15 de dezembro, hoje/)
  expect(await day('16 de dezembro')).not.toHaveAttribute('aria-current')
})

test('o nome de cada dia diz os seus itens por extenso', async () => {
  renderScreen()
  const cinco = await day('5 de dezembro')
  await waitFor(() =>
    expect(cinco).toHaveAccessibleName(
      brl('sábado, 5 de dezembro, 2 itens: Aluguel · venceu há 10 dias · Nubank · R$ 1.200,00; Fatura Laranjinha · venceu há 10 dias · R$ 200,00')
    )
  )
  // As marcas visíveis: o nome do cartão no fundo da fatura a pagar e o valor.
  expect(within(cinco).getByText('Laranjinha').closest('li')).toHaveAttribute('data-kind', 'fatura')
  expect(within(cinco).getByText('200,00')).toBeInTheDocument()
  // Hoje: a fatura e o total do dia (a academia paga está nele, não vira marca).
  const hoje = await day('15 de dezembro')
  expect(hoje).toHaveAccessibleName(brl('terça, 15 de dezembro, hoje, 2 itens: Fatura Roxinho · vence hoje · R$ 422,30; Gastos do dia R$ 119,00'))
  expect(within(hoje).queryByText('Academia')).toBeNull()
  expect(within(hoje).getByText('Roxinho').closest('li')).toHaveAttribute('title', brl('Fatura Roxinho · vence hoje · R$ 422,30'))
})

test('mais de três itens num dia: três marcas, "+N" e "e mais N" no nome', async () => {
  renderScreen()
  const vinte = await day('20 de dezembro')
  await waitFor(() => expect(marksOf(vinte)).toHaveLength(3))
  expect(within(vinte).getByText('+2')).toBeInTheDocument()
  expect(vinte).toHaveAccessibleName(
    brl('domingo, 20 de dezembro, 5 itens: Luz · vence em 5 dias · Nubank · R$ 180,00; ') +
      brl('Streaming · previsto · Roxinho · entra na fatura · R$ 55,90; Celular · previsto · Nubank · automática · R$ 49,90; e mais 2')
  )
})

test('janela baixa: duas linhas por dia, o resto em "+N"', async () => {
  const original = window.matchMedia
  window.matchMedia = vi.fn((q: string) => ({ matches: q.includes('max-height'), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  try {
    renderScreen()
    const vinte = await day('20 de dezembro')
    await waitFor(() => expect(marksOf(vinte)).toHaveLength(2))
    expect(within(vinte).getByText('+3')).toBeInTheDocument()
    // O total do dia ocupa uma das duas linhas.
    const hoje = await day('15 de dezembro')
    expect(marksOf(hoje)).toHaveLength(1)
    expect(within(hoje).getByText('−119,00')).toBeInTheDocument()
  } finally {
    window.matchMedia = original
  }
})

test('as previstas dizem "previsto" e ficam mais leves', async () => {
  renderScreen()
  const vinte = await day('20 de dezembro')
  await waitFor(() => expect(within(vinte).getByText('Streaming').closest('li')).toHaveAttribute('data-tone', 'previsto'))
  expect(vinte).toHaveAccessibleName(/Streaming · previsto · Roxinho · entra na fatura · R\$\s55,90/)
})

test('dia que passou: o total do dia, em cinza, com o que foi gasto', async () => {
  renderScreen()
  const dez = await day('10 de dezembro')
  await waitFor(() => expect(within(dez).getByText('−356,80')).toBeInTheDocument())
  expect(dez).toHaveAccessibleName(brl('quinta, 10 de dezembro, 2 itens: Fatura Azul · paga; Gastos do dia R$ 356,80'))
  // A fatura paga: com o visto, sem valor.
  expect(within(dez).getByText('Azul').closest('li')).toHaveAttribute('data-tone', 'feito')
})

test('conta fixa paga antes do dia: no dia dela, "paga em …"', async () => {
  renderScreen()
  const dezoito = await day('18 de dezembro')
  await waitFor(() => expect(dezoito).toHaveAccessibleName(brl('sexta, 18 de dezembro, 1 item: Água · paga em 12 de dezembro · conta fixa · Nubank · R$ 80,00')))
  expect(within(dezoito).getByText('Água').closest('li')).toHaveAttribute('data-tone', 'feito')
  // No dia do pagamento ela está só no total.
  expect(await day('12 de dezembro')).toHaveAccessibleName(brl('sábado, 12 de dezembro, 1 item: Gastos do dia R$ 80,00'))
})

test('o fechamento fica no alto do dia ("fecha"), fora das marcas, com o cartão no nome', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  const tres = await day('3 de janeiro', 'Janeiro de 2027')
  await waitFor(() =>
    expect(tres).toHaveAccessibleName(
      brl('domingo, 3 de janeiro de 2027, 1 item: Fatura Roxinho · fecha em 19 dias · até agora R$ 289,90 — ainda não é para pagar')
    )
  )
  expect(within(tres).getByText('fecha')).toBeInTheDocument()
  expect(marksOf(tres)).toHaveLength(0)
  await userEvent.click(tres)
  const panel = await screen.findByRole('dialog', { name: 'Domingo, 3 de janeiro de 2027' })
  const row = within(panel).getByRole('listitem', { name: brl('Fatura Roxinho · fecha em 19 dias · até agora R$ 289,90 — ainda não é para pagar') })
  expect(within(row).queryByRole('button', { name: 'Pagar fatura' })).toBeNull()
  await userEvent.click(within(row).getByRole('button', { name: 'Ver fatura' }))
  expect(navState()).toEqual({ screen: 'cartoes', card: { cardId: 2, invoiceId: 22 }, bill: null })
})

// ---- o painel do dia ----

test('dia com fatura vencida e pendente abre o painel com uma ação cada', async () => {
  renderScreen()
  const cinco = await day('5 de dezembro')
  await waitFor(() => expect(within(cinco).getByText('Laranjinha').closest('li')).toHaveAttribute('data-tone', 'vencido'))
  await userEvent.click(cinco)
  const panel = await screen.findByRole('dialog', { name: 'Sábado, 5 de dezembro' })
  const fatura = within(panel).getByRole('listitem', { name: brl('Fatura Laranjinha · venceu há 10 dias · R$ 200,00') })
  expect(within(fatura).getByRole('button', { name: 'Pagar fatura' })).toBeInTheDocument()
  await userEvent.click(within(fatura).getByRole('button', { name: 'Ver fatura' }))
  expect(navState()).toEqual({ screen: 'cartoes', card: { cardId: 3, invoiceId: 31 }, bill: null })
})

test('"Abrir lançamento" abre o editor com o lançamento', async () => {
  renderScreen()
  await userEvent.click(await day('5 de dezembro'))
  const panel = await screen.findByRole('dialog', { name: 'Sábado, 5 de dezembro' })
  const pendente = within(panel).getByRole('listitem', { name: brl('Aluguel · venceu há 10 dias · Nubank · R$ 1.200,00') })
  await userEvent.click(within(pendente).getByRole('button', { name: 'Abrir lançamento' }))
  expect(entry.openTransactionEditor).toHaveBeenCalledWith(aluguel)
})

test('o painel diz cada tipo com as suas palavras e uma ação; "Ver conta fixa" abre a conta fixa', async () => {
  renderScreen()
  await userEvent.click(await day('20 de dezembro'))
  const panel = await screen.findByRole('dialog', { name: 'Domingo, 20 de dezembro' })
  const row = (name: string) => within(panel).getByRole('listitem', { name })
  expect(within(row(brl('Luz · vence em 5 dias · Nubank · R$ 180,00'))).getByRole('button', { name: 'Marcar como pago' })).toBeInTheDocument()
  // No cartão e automática: sem botão de pagar, só o que vai acontecer.
  const streaming = row(brl('Streaming · previsto · Roxinho · entra na fatura · R$ 55,90'))
  expect(within(streaming).queryByRole('button', { name: /Pagar/ })).toBeNull()
  expect(streaming).toHaveTextContent('Roxinho · entra na fatura sozinha no dia')
  expect(row(brl('Celular · previsto · Nubank · automática · R$ 49,90'))).toHaveTextContent('Nubank · lançada automaticamente no dia')
  expect(within(row(brl('Seguro · previsto · Nubank · você confirma · R$ 64,30'))).getByRole('button', { name: 'Pagar agora' })).toBeInTheDocument()
  expect(within(row(brl('Salário · previsto · Nubank · automática · R$ 5.000,00'))).queryByRole('button', { name: /agora/ })).toBeNull()
  await userEvent.click(within(streaming).getByRole('button', { name: 'Ver conta fixa' }))
  expect(navState()).toEqual({ screen: 'recorrentes', card: null, bill: 8 })
})

test('dia que passou: "O que aconteceu neste dia" com o total da API e as linhas de sempre', async () => {
  renderScreen()
  await userEvent.click(await day('15 de dezembro'))
  const panel = await screen.findByRole('dialog', { name: 'Terça, 15 de dezembro' })
  const happened = await within(panel).findByRole('region', { name: 'O que aconteceu neste dia' })
  expect(happened).toHaveTextContent('Gastos R$ 119,00')
  // A cobrança da conta fixa aparece uma vez só: aqui, marcada.
  await within(happened).findByText('Academia')
  expect(happened).toHaveTextContent('conta fixa')
  expect(within(panel).queryByRole('listitem', { name: /^Academia/ })).toBeNull()
  expect(api.transactions.list).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-12-15', to: '2026-12-15', status: 'pago' }))
  await userEvent.click(within(happened).getByText('Academia'))
  expect(entry.openTransactionEditor).toHaveBeenCalledWith(academia)
})

test('conta fixa com fim: a prevista e a cobrança feita dizem qual é ("2 de 3"); sem fim, nada', async () => {
  const term = (id: number, description: string, startDate: string, endDate: string | null) =>
    ({
      id, kind: 'despesa', accountId: 1, cardId: null, destAccountId: null, categoryId: null, description, notes: '', unit: 'mes', every: 1,
      startDate, endDate, auto: false, paused: false, generatedThrough: '2026-12-15', amounts: [{ fromDate: startDate, amountCents: 100 }],
      state: 'ativa', pausedReason: null, currentAmountCents: 100, nextDate: null, monthCents: 0, attention: false
    }) as RecurrenceSummary
  api.recurrences.list.mockResolvedValue([
    term(11, 'Seguro', '2026-11-20', '2027-01-20'), term(4, 'Academia', '2026-10-15', '2027-03-15'), term(9, 'Celular', '2026-10-20', null)
  ])
  renderScreen()
  await userEvent.click(await day('20 de dezembro'))
  const panel = await screen.findByRole('dialog', { name: 'Domingo, 20 de dezembro' })
  const seguro = await within(panel).findByRole('listitem', { name: brl('Seguro · previsto · Nubank · você confirma · 2 de 3 · R$ 64,30') })
  expect(seguro).toHaveTextContent('Nubank · você confirma · 2 de 3')
  expect(within(panel).getByRole('listitem', { name: brl('Celular · previsto · Nubank · automática · R$ 49,90') })).not.toHaveTextContent(' de ')
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Domingo, 20 de dezembro' })).toBeNull())

  await userEvent.click(await day('15 de dezembro'))
  const today = await screen.findByRole('dialog', { name: 'Terça, 15 de dezembro' })
  const happened = await within(today).findByRole('region', { name: 'O que aconteceu neste dia' })
  await within(happened).findByText('Academia')
  expect(await within(happened).findByTitle('Cobrança 3 de 6 da conta fixa')).toHaveTextContent('3 de 6')
})

test('dia que passou com transferência e pagamento de fatura: à parte, sob um título que diz que não entram nos gastos', async () => {
  const reserva = tx({ id: 46, kind: 'transferencia', status: 'pago', date: '2026-12-15', amountCents: 50_000, destAccountId: 2, description: 'Reserva' })
  const pagou = tx({
    id: 47, kind: 'transferencia', status: 'pago', date: '2026-12-15', amountCents: 20_000, destCardId: 2, invoiceId: 21,
    description: 'Pagamento da fatura · Roxinho'
  })
  PAID.push(reserva, pagou)
  try {
    renderScreen()
    await userEvent.click(await day('15 de dezembro'))
    const panel = await screen.findByRole('dialog', { name: 'Terça, 15 de dezembro' })
    const happened = await within(panel).findByRole('region', { name: 'O que aconteceu neste dia' })
    expect(happened).toHaveTextContent('Gastos R$ 119,00')
    const moves = await within(happened).findByRole('region', { name: 'Transferências e pagamentos de fatura' })
    expect(within(moves).getByRole('heading')).toHaveTextContent('Transferências e pagamentos de fatura (não entram nos gastos)')
    expect(within(moves).getByText('Reserva')).toBeInTheDocument()
    expect(within(moves).getByText('Pagamento da fatura · Roxinho')).toBeInTheDocument()
    expect(within(moves).queryByText('Academia')).toBeNull()
    expect(within(happened).getByText('Academia').closest('section')).not.toBe(moves)
  } finally {
    PAID.splice(PAID.indexOf(reserva), 2)
  }
})

test('dia vazio: no passado "Nada foi lançado", no futuro "Nada marcado"', async () => {
  renderScreen()
  await userEvent.click(await day('9 de dezembro'))
  expect(await screen.findByText('Nada foi lançado neste dia.')).toBeInTheDocument()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await userEvent.click(await day('30 de dezembro'))
  expect(await screen.findByText('Nada marcado para este dia.')).toBeInTheDocument()
})

test('pagar a fatura pelo painel abre o pagamento da fatura certa; "Desfazer" apaga o pagamento', async () => {
  renderScreen()
  await userEvent.click(await day('15 de dezembro'))
  const panel = await screen.findByRole('dialog', { name: 'Terça, 15 de dezembro' })
  const fatura = within(panel).getByRole('listitem', { name: brl('Fatura Roxinho · vence hoje · R$ 422,30') })
  await userEvent.click(within(fatura).getByRole('button', { name: 'Pagar fatura' }))
  const pay = await screen.findByRole('dialog', { name: 'Pagar fatura de dezembro' })
  expect(within(pay).getByLabelText('Valor')).toHaveValue('422,30')
  await userEvent.click(within(pay).getByRole('button', { name: 'Pagar' }))
  await waitFor(() => expect(api.cards.pay).toHaveBeenCalledWith(expect.objectContaining({ cardId: 2, invoiceId: 21, amountCents: 42_230 })))
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.transactions.remove).toHaveBeenCalledWith(95))
})

test('a fatura do pagamento deixou de se pagar: o modal fecha com um aviso', async () => {
  renderScreen()
  await userEvent.click(await day('15 de dezembro'))
  const panel = await screen.findByRole('dialog', { name: 'Terça, 15 de dezembro' })
  const fatura = within(panel).getByRole('listitem', { name: brl('Fatura Roxinho · vence hoje · R$ 422,30') })
  await userEvent.click(within(fatura).getByRole('button', { name: 'Pagar fatura' }))
  await screen.findByRole('dialog', { name: 'Pagar fatura de dezembro' })
  // Paga em outra tela.
  const paga = { ...roxDez, paymentsCents: 42_230, remainingCents: 0, ownRemainingCents: 0, dueCents: 0, state: 'paga' as const }
  api.cards.invoices.mockImplementation(async (id: number) => ok(id === 2 ? [paga, roxJan] : INVOICES[id] ?? []))
  await act(async () => queryClient.invalidateQueries({ queryKey: ['invoices'] }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Pagar fatura de dezembro' })).toBeNull())
  expect(await screen.findByText('A fatura de dezembro não tem mais o que pagar')).toBeInTheDocument()
})

test('faturas que não carregaram: em vez de "Pagar fatura", "Tentar de novo"', async () => {
  api.cards.invoices.mockImplementation(async (id: number) => {
    if (id === 2) throw new Error('falhou')
    return ok(INVOICES[id] ?? [])
  })
  renderScreen()
  await userEvent.click(await day('15 de dezembro'))
  const panel = await screen.findByRole('dialog', { name: 'Terça, 15 de dezembro' })
  const fatura = within(panel).getByRole('listitem', { name: /^Fatura Roxinho/ })
  expect(await within(fatura).findByRole('button', { name: 'Não deu para ler a fatura · Tentar de novo' })).toBeInTheDocument()
  expect(within(fatura).queryByRole('button', { name: 'Pagar fatura' })).toBeNull()
})

test('marcar como pago no painel pede data e conta; "Desfazer" volta como estava', async () => {
  renderScreen()
  await userEvent.click(await day('5 de dezembro'))
  const panel = await screen.findByRole('dialog', { name: 'Sábado, 5 de dezembro' })
  const pendente = within(panel).getByRole('listitem', { name: brl('Aluguel · venceu há 10 dias · Nubank · R$ 1.200,00') })
  await userEvent.click(within(pendente).getByRole('button', { name: 'Marcar como pago' }))
  const modal = await screen.findByRole('dialog', { name: 'Marcar como pago' })
  expect(within(modal).getByLabelText('Data do pagamento')).toHaveValue('2026-12-05')
  await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar' }))
  await waitFor(() =>
    expect(api.transactions.update).toHaveBeenCalledWith(41, expect.objectContaining({ status: 'pago', date: '2026-12-05', accountId: 1 }))
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() =>
    expect(api.transactions.update).toHaveBeenLastCalledWith(41, expect.objectContaining({ status: 'pendente', date: '2026-12-05', accountId: 1 }))
  )
})

test('o "Desfazer" aparece antes de a releitura terminar', async () => {
  renderScreen()
  await userEvent.click(await day('5 de dezembro'))
  const panel = await screen.findByRole('dialog', { name: 'Sábado, 5 de dezembro' })
  const pendente = within(panel).getByRole('listitem', { name: /^Aluguel/ })
  await userEvent.click(within(pendente).getByRole('button', { name: 'Marcar como pago' }))
  const modal = await screen.findByRole('dialog', { name: 'Marcar como pago' })
  // Daqui em diante a releitura nunca termina.
  api.calendar.get.mockImplementation(() => new Promise(() => {}))
  api.dashboard.get.mockImplementation(() => new Promise(() => {}))
  await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar' }))
  expect(await screen.findByRole('button', { name: 'Desfazer' })).toBeInTheDocument()
})

test('pagar agora uma prevista chama settle com a ocorrência; o modal tem o nome da ação', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  await userEvent.click(await day('5 de janeiro', 'Janeiro de 2027'))
  const panel = await screen.findByRole('dialog', { name: 'Terça, 5 de janeiro de 2027' })
  const row = within(panel).getByRole('listitem', { name: brl('Internet · previsto · Nubank · você confirma · R$ 99,90') })
  await userEvent.click(within(row).getByRole('button', { name: 'Pagar agora' }))
  const modal = await screen.findByRole('dialog', { name: 'Pagar agora' })
  expect(modal).toHaveTextContent('Internet · R$ 99,90')
  await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar' }))
  await waitFor(() => expect(api.recurrences.settle).toHaveBeenCalledWith(7, '2027-01-05', { date: '2026-12-15', accountId: 1 }))
  // "Desfazer" apaga o pagamento feito antes do dia (a ocorrência volta a ser prevista).
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.transactions.remove).toHaveBeenCalledWith(90))
})

test('"Receber agora" numa entrada prevista que espera confirmação', async () => {
  renderScreen()
  await userEvent.click(await day('22 de dezembro'))
  const panel = await screen.findByRole('dialog', { name: 'Terça, 22 de dezembro' })
  const row = within(panel).getByRole('listitem', { name: brl('Freela · previsto · Nubank · você confirma · R$ 1.500,00') })
  await userEvent.click(within(row).getByRole('button', { name: 'Receber agora' }))
  const modal = await screen.findByRole('dialog', { name: 'Receber agora' })
  await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar' }))
  await waitFor(() => expect(api.recurrences.settle).toHaveBeenCalledWith(12, '2026-12-22', { date: '2026-12-15', accountId: 1 }))
})

test('fatura paga: sem valor e sem "Pagar fatura"', async () => {
  renderScreen()
  await userEvent.click(await day('10 de dezembro'))
  const panel = await screen.findByRole('dialog', { name: 'Quinta, 10 de dezembro' })
  const row = within(panel).getByRole('listitem', { name: 'Fatura Azul · paga' })
  expect(within(row).queryByRole('button', { name: 'Pagar fatura' })).toBeNull()
  expect(within(row).getByRole('button', { name: 'Ver fatura' })).toBeInTheDocument()
  expect(await within(panel).findByRole('region', { name: 'O que aconteceu neste dia' })).toHaveTextContent('Gastos R$ 356,80')
})

test('fatura sem nada a pagar agora: sem valor na grade e sem "Pagar fatura"', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  const cinco = await day('5 de janeiro', 'Janeiro de 2027')
  await waitFor(() => expect(within(cinco).getByText('Laranjinha').closest('li')).toHaveAttribute('data-tone', 'previsto'))
  expect(within(cinco).queryByText('0,00')).toBeNull()
  await userEvent.click(cinco)
  const panel = await screen.findByRole('dialog', { name: 'Terça, 5 de janeiro de 2027' })
  const row = within(panel).getByRole('listitem', { name: brl('Fatura Laranjinha · vence em 21 dias · aberta, até agora · R$ 0,00') })
  expect(within(row).queryByRole('button', { name: 'Pagar fatura' })).toBeNull()
  expect(within(row).getByRole('button', { name: 'Ver fatura' })).toBeInTheDocument()
})

test('"Lançar neste dia" abre o lançamento rápido com a data do dia', async () => {
  renderScreen()
  await userEvent.click(await day('5 de dezembro'))
  const panel = await screen.findByRole('dialog', { name: 'Sábado, 5 de dezembro' })
  await userEvent.click(within(panel).getByRole('button', { name: 'Lançar neste dia' }))
  expect(entry.openQuickEntry).toHaveBeenCalledWith({ date: '2026-12-05' })
})

// ---- teclado e navegação ----

test('setas movem o foco entre dias, PageUp/PageDown trocam o mês, Home volta a hoje e Enter abre', async () => {
  renderScreen()
  const hoje = await day('15 de dezembro')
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

test('Home já em hoje não deixa o foco "pendurado" para a próxima troca de mês', async () => {
  renderScreen()
  const hoje = await day('15 de dezembro')
  hoje.focus()
  await userEvent.keyboard('{Home}')
  expect(document.activeElement).toBe(hoje)
  const next = screen.getByRole('button', { name: 'Próximo mês' })
  await userEvent.click(next)
  await grid('Janeiro de 2027')
  expect(document.activeElement).toBe(next)
})

test('"Hoje" volta ao mês de hoje', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  await grid('Fevereiro de 2027')
  await userEvent.click(screen.getByRole('button', { name: 'Hoje' }))
  expect(await day('15 de dezembro')).toHaveAttribute('aria-current', 'date')
})

test('o mês e o dia escolhidos continuam ao sair e voltar', async () => {
  const first = renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  const cinco = await day('5 de janeiro', 'Janeiro de 2027')
  await userEvent.click(cinco)
  await userEvent.keyboard('{Escape}')
  first.unmount()
  renderScreen()
  expect(await day('5 de janeiro', 'Janeiro de 2027')).toHaveAttribute('aria-selected', 'true')
})

test('troca de mês: com movimento, desfoque e deslize; com movimento reduzido, só a opacidade', async () => {
  const first = renderScreen()
  await grid()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  const moving = within(await grid('Janeiro de 2027')).getAllByRole('rowgroup')[0]
  expect(moving.style.filter).toContain('blur')
  first.unmount()
  forgetCalendarPosition()
  renderScreen({ reduced: true })
  await grid()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  const calm = within(await grid('Janeiro de 2027')).getAllByRole('rowgroup')[0]
  expect(calm.style.filter).toBe('')
  expect(calm.style.transform).toBe('')
})

// ---- o resumo do mês ----

test('o mês de hoje: os números da API; os itens do mês mais o que venceu antes dão o número', async () => {
  renderScreen()
  const resumo = await screen.findByRole('region', { name: 'Resumo de dezembro' })
  const toPay = dashboard().monthToPayCents
  // O que está na grade de dezembro (pela regra da API) + o que venceu antes = o "a pagar".
  expect(calendarMonthTotals(DEC, '2026-12').toPayCents + before).toBe(toPay)
  await waitFor(() => expect(within(resumo).getByText('R$ 2.216,40')).toBeInTheDocument())
  expect(within(resumo).getByText('inclui R$ 99,90 vencido antes de dezembro')).toBeInTheDocument()
  expect(within(resumo).getByText('R$ 6.500,00')).toBeInTheDocument()
  // A diferença dos dois: 6.500,00 a receber − 2.216,40 a pagar.
  expect(within(resumo).getByText('Sobra no mês')).toBeInTheDocument()
  expect(within(resumo).getByText('R$ 4.283,60')).not.toHaveAttribute('data-tone')
  expect(api.dashboard.get).toHaveBeenCalledWith('mes', '2026-12-15')
  // O próximo é de novembro (não está na grade): o mês vem no texto.
  expect(screen.getByText('Internet de novembro venceu há 39 dias · R$ 99,90')).toBeInTheDocument()
})

test('a receber com a parte de antes do mês, do mesmo jeito', async () => {
  api.dashboard.get.mockResolvedValue(dashboard({ monthToReceiveCents: 680_000, receiveOverdueBeforeMonthCents: 30_000 }))
  renderScreen()
  const resumo = await screen.findByRole('region', { name: 'Resumo de dezembro' })
  await waitFor(() => expect(within(resumo).getByText('R$ 6.800,00')).toBeInTheDocument())
  expect(within(resumo).getByText('inclui R$ 300,00 de antes de dezembro')).toBeInTheDocument()
})

test('conta arquivada: o próximo vencimento a pula', async () => {
  api.dashboard.get.mockResolvedValue(dashboard({ agenda: [lanc(pendenteArquivada) as AgendaItem, ITEMS[1] as AgendaItem] }))
  renderScreen()
  expect(await screen.findByText('Fatura Laranjinha venceu há 10 dias · R$ 200,00')).toBeInTheDocument()
  expect(screen.queryByText(/Conta velha/)).toBeNull()
})

test('outro mês: o que fica a pagar nele (calendarMonthTotals), sem o fechamento', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  const resumo = await screen.findByRole('region', { name: 'Resumo de janeiro de 2027' })
  // Internet prevista (99,90) + a fatura aberta do Roxinho que vence em janeiro (289,90).
  await waitFor(() => expect(within(resumo).getAllByText('R$ 389,80')).toHaveLength(2))
  expect(within(resumo).getByText('R$ 0,00')).toBeInTheDocument()
  // Nada a receber: o que sai passa do que entra, "Falta no mês" (em vermelho), sem sinal de menos.
  expect(within(resumo).getByText('Falta no mês')).toBeInTheDocument()
  expect(within(resumo).getAllByText('R$ 389,80')[1]).toHaveAttribute('data-tone', 'negative')
  expect(within(resumo).queryByText(/inclui/)).toBeNull()
  expect(screen.getByText('Internet vence em 21 dias · R$ 99,90')).toBeInTheDocument()
})

test('mês que passou sem nada em aberto: "Nada ficou a pagar"', async () => {
  renderScreen()
  await userEvent.click(screen.getByRole('button', { name: 'Mês anterior' }))
  await grid('Novembro de 2026')
  expect(await screen.findByText('Nada ficou a pagar em novembro')).toBeInTheDocument()
})

test('o painel não carregou: o resumo oferece "Tentar de novo"', async () => {
  api.dashboard.get.mockRejectedValueOnce(new Error('falhou'))
  renderScreen()
  const resumo = await screen.findByRole('region', { name: 'Resumo de dezembro' })
  const retry = await within(resumo).findAllByRole('button', { name: 'Não carregou · Tentar de novo' })
  await userEvent.click(retry[0])
  expect(await within(resumo).findByText('R$ 2.216,40')).toBeInTheDocument()
  expect(api.dashboard.get).toHaveBeenCalledTimes(2)
})

// ---- estados ----

test('mês sem nada: aviso calmo com o lançamento rápido', async () => {
  renderScreen()
  for (let i = 0; i < 2; i++) await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  await grid('Fevereiro de 2027')
  expect(await screen.findByText('Nada marcado neste mês')).toBeInTheDocument()
  // Um botão de lançar só: o do convite (o "Lançar" do topo sai enquanto o mês está vazio).
  expect(screen.queryByRole('button', { name: 'Lançar' })).toBeNull()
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
  const cinco = await day('5 de dezembro')
  await waitFor(() => expect(within(cinco).getByText('Laranjinha')).toBeInTheDocument())
  expect(screen.queryByText('Não foi possível carregar o calendário.')).toBeNull()
})

test('o dia virou: "hoje" passa para o dia novo', async () => {
  renderScreen()
  expect(await day('15 de dezembro')).toHaveAttribute('aria-current', 'date')
  vi.setSystemTime(new Date(2026, 11, 16, 9))
  await act(async () => window.dispatchEvent(new Event('focus')))
  await waitFor(async () => expect(await day('16 de dezembro')).toHaveAttribute('aria-current', 'date'))
  expect(await day('15 de dezembro')).not.toHaveAttribute('aria-current')
})

test('virando o mês, quem olhava o mês de hoje passa para o novo', async () => {
  vi.setSystemTime(new Date(2026, 11, 31, 12))
  renderScreen()
  await grid()
  vi.setSystemTime(new Date(2027, 0, 1, 9))
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(await day('1º de janeiro', 'Janeiro de 2027')).toHaveAttribute('aria-current', 'date')
})

test('célula: duas marcas num orçamento de cinco linhas ficam com duas linhas cada; três não', () => {
  expect(isRoomy(2, 0, 5)).toBe(true)
  expect(isRoomy(3, 0, 5)).toBe(false)
  expect(isRoomy(2, 1, 5)).toBe(true)
  expect(isRoomy(2, 2, 5)).toBe(false)
  expect(isRoomy(0, 0, 5)).toBe(false)
})

test('célula: as marcas a pagar ganham as linhas primeiro; o total do dia é uma linha só, e sai quando não cabe', () => {
  // Janela baixa (2 linhas): duas marcas e o total → as duas marcas, sem o total (ele fica no nome e no painel).
  expect(cellLayout(2, true, 2)).toEqual({ marks: 2, total: false, roomy: false })
  expect(cellLayout(3, true, 2)).toEqual({ marks: 2, total: false, roomy: false })
  expect(cellLayout(1, true, 2)).toEqual({ marks: 1, total: true, roomy: false })
  expect(cellLayout(0, true, 2)).toEqual({ marks: 0, total: true, roomy: false })
  expect(cellLayout(2, true, 5)).toEqual({ marks: 2, total: true, roomy: true })
  // A linha do total: o gasto (ou os estornos, quando passam das compras); sem gasto, o recebido.
  const day = (spentCents: number, receivedCents: number) => ({ type: 'dia' as const, date: '2026-12-05', spentCents, receivedCents, count: 2, amountCents: spentCents })
  expect(totalLineOf(undefined)).toBeNull()
  expect(totalLineOf(day(22_148, 620_000))).toEqual({ kind: 'gasto', cents: 22_148 })
  expect(totalLineOf(day(-4_000, 0))).toEqual({ kind: 'estorno', cents: 4_000 })
  expect(totalLineOf(day(0, 620_000))).toEqual({ kind: 'recebido', cents: 620_000 })
  expect(totalLineOf(day(0, 0))).toBeNull()
})

test('dia vencido com conta a pagar, a fatura de hoje e o total, a 2 linhas: as marcas a pagar ficam à vista', () => {
  const ctx = { today: '2026-12-20', accounts: new Map([[1, nubank]]), cards: new Map(), invoices: new Map() }
  const pending = lanc(tx({ id: 71, status: 'pendente', date: '2026-12-20', description: 'Laranjinha' }))
  const total = { type: 'dia' as const, date: '2026-12-20', spentCents: 22_148, receivedCents: 620_000, count: 4, amountCents: 22_148 }
  const { container } = render(
    <DayCell date="2026-12-20" outside={false} today="2026-12-20" selected={false} focusable={false} items={[pending, lanc(luz)]} total={total} context={ctx} lines={2} onOpen={() => {}} />
  )
  const rows = [...container.querySelectorAll('li')].map((li) => li.textContent)
  expect(rows).toHaveLength(2)
  expect(rows.join('|')).toContain('Laranjinha')
  expect(container.querySelector('[role="gridcell"]')!.getAttribute('aria-label')).toContain('Gastos do dia')
})

test('a 2 linhas, a fatura a pagar e o pendente vêm antes das previstas (o que pagar nunca fica atrás do "+N")', () => {
  const ctx = { today: '2026-12-08', accounts: new Map([[1, nubank]]), cards: new Map(), invoices: new Map() }
  const items = [
    previsto(71, '2026-12-15', 'Guardar todo mês', 40_000, { kind: 'transferencia', destAccountId: 2, auto: true }),
    previsto(72, '2026-12-15', 'Diarista', 15_000, { auto: true }),
    fatura('2026-12-15', 2, 'Roxinho', 21, 87_810, 'fechada')
  ]
  const { container } = render(
    <DayCell date="2026-12-15" outside={false} today="2026-12-08" selected={false} focusable={false} items={items} total={undefined} context={ctx} lines={2} onOpen={() => {}} />
  )
  const rows = [...container.querySelectorAll('li')].map((li) => li.getAttribute('data-kind'))
  expect(rows[0]).toBe('fatura')
  expect(container).toHaveTextContent('+1')
})

test('dia em que os estornos passam das compras: "Estornos + R$ X" na célula, no nome e no painel', () => {
  const ctx = { today: '2026-12-20', accounts: new Map([[1, nubank]]), cards: new Map(), invoices: new Map() }
  const total = { type: 'dia' as const, date: '2026-12-09', spentCents: -4_000, receivedCents: 0, count: 1, amountCents: -4_000 }
  const { container } = render(
    <DayCell date="2026-12-09" outside={false} today="2026-12-20" selected={false} focusable={false} items={[]} total={total} context={ctx} lines={2} onOpen={() => {}} />
  )
  expect(container.querySelector('li')).toHaveTextContent('Estornos+40,00')
  expect(container.querySelector('[role="gridcell"]')!.getAttribute('aria-label')).toContain(brl('Estornos do dia + R$ 40,00'))
})

test('célula com duas marcas e cinco linhas: marcas com `data-wrap`; com três, não', () => {
  const ctx = { today: '2026-12-15', accounts: new Map([[1, nubank]]), cards: new Map(), invoices: new Map() }
  const two = [lanc(aluguel), lanc(luz)]
  const { container, rerender } = render(
    <DayCell date="2026-12-20" outside={false} today="2026-12-15" selected={false} focusable={false} items={two} total={undefined} context={ctx} lines={5} onOpen={() => {}} />
  )
  expect(container.querySelector('ul')).toHaveAttribute('data-wrap')
  rerender(
    <DayCell date="2026-12-20" outside={false} today="2026-12-15" selected={false} focusable={false} items={[...two, lanc(tx({ id: 70, description: 'Gás' }))]} total={undefined} context={ctx} lines={5} onOpen={() => {}} />
  )
  expect(container.querySelector('ul')).not.toHaveAttribute('data-wrap')
})
