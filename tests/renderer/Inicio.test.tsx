import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { Dashboard, GraoApi } from '../../src/shared/api'
import { periodRange, todayLocal } from '../../src/shared/dates'
import type { Account, Transaction } from '../../src/shared/types'
import { netWorthSeries, periodSummary, spendingByCategory, upcoming } from '../../src/core/summary'
import { totalBalance } from '../../src/core/balances'

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn(), create: vi.fn(), update: vi.fn() },
  categories: { list: vi.fn() },
  dashboard: { get: vi.fn() },
  cards: { list: vi.fn() },
  settings: { get: vi.fn(), set: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { listPreset, clearListPreset } from '../../src/renderer/features/transaction-list/preset'
import { useNav } from '../../src/renderer/nav'
import { queryClient } from '../../src/renderer/queries'
import { Inicio } from '../../src/renderer/screens/Inicio'
import { ToastProvider } from '../../src/renderer/ui/Toast'

Object.assign((window as unknown as { grao: Partial<GraoApi> }).grao, api)

const today = todayLocal()
const nubank: Account = { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 100000, archived: false }
const carteira: Account = { id: 2, name: 'Carteira', type: 'dinheiro', initialBalanceCents: 5000, archived: false }
const categories = [
  { id: 10, name: 'Mercado', kind: 'despesa', parentId: null, artKey: 'categorias/mercado', archived: false },
  { id: 11, name: 'Restaurante', kind: 'despesa', parentId: null, artKey: 'categorias/restaurante', archived: false }
]

function dashboard(over: Partial<Dashboard> = {}): Dashboard {
  return {
    totalCents: 1248000,
    accountsCents: 1248000, cardsOwedCents: 0, cardsCommittedCents: 0, agenda: [], monthToPayCents: 0,
    incomeCents: 620000,
    expenseCents: 391000,
    byCategory: [
      { categoryId: 10, name: 'Mercado', artKey: 'categorias/mercado', cents: 250000 },
      { categoryId: 11, name: 'Restaurante', artKey: 'categorias/restaurante', cents: 141000 }
    ],
    netWorth: ['07', '08', '09', '10', '11', '12'].map((m, i) => ({ month: `2026-${m}`, cents: 1000000 + i * 50000 })),
    recent: [],
    upcoming: [],
    pendingCount: 0,
    ...over
  }
}

function Screen() {
  const { screen: current } = useNav()
  return (
    <>
      <span data-testid="screen">{current}</span>
      <Inicio />
    </>
  )
}

function renderInicio() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Screen />
      </ToastProvider>
    </QueryClientProvider>
  )
}

const card = (title: string) => screen.getByRole('heading', { name: title }).closest('section') as HTMLElement

beforeEach(() => {
  queryClient.clear()
  clearListPreset()
  api.accounts.list.mockReset().mockResolvedValue([{ ...nubank, balanceCents: 100000 }])
  api.categories.list.mockReset().mockResolvedValue(categories)
  api.dashboard.get.mockReset().mockResolvedValue(dashboard())
  api.settings.get.mockReset().mockResolvedValue(null)
  api.settings.set.mockReset().mockResolvedValue(undefined)
  api.cards.list.mockReset().mockResolvedValue([])
})

test('os três totais vêm do painel', async () => {
  renderInicio()
  await screen.findByRole('heading', { name: 'Saldo total' })
  expect(within(card('Saldo total')).getByText('R$ 12.480,00')).toBeInTheDocument()
  expect(within(card('Entradas')).getByText('R$ 6.200,00')).toBeInTheDocument()
  expect(within(card('Saídas')).getByText('R$ 3.910,00')).toBeInTheDocument()
  // Saldo é "de hoje"; entradas e saídas seguem o período (padrão: mês).
  expect(within(card('Saldo total')).getByText('hoje, em todas as contas')).toBeInTheDocument()
  expect(api.dashboard.get).toHaveBeenCalledWith('mes', today)
  expect(screen.getByRole('radio', { name: 'Mês' })).toBeChecked()
})

test('trocar o período pede o painel do novo período e guarda a escolha', async () => {
  renderInicio()
  await screen.findByRole('heading', { name: 'Saldo total' })
  api.dashboard.get.mockResolvedValue(dashboard({ incomeCents: 0, expenseCents: 8640 }))

  await userEvent.click(screen.getByRole('radio', { name: 'Semana' }))
  expect(api.dashboard.get).toHaveBeenLastCalledWith('semana', today)
  expect(api.settings.set).toHaveBeenCalledWith('periodoInicio', 'semana')
  expect(await within(card('Saídas')).findByText('R$ 86,40')).toBeInTheDocument()

  await userEvent.click(screen.getByRole('radio', { name: 'Dia' }))
  expect(api.dashboard.get).toHaveBeenLastCalledWith('dia', today)
  expect(api.settings.set).toHaveBeenLastCalledWith('periodoInicio', 'dia')
  expect(within(card('Entradas')).getByText('hoje')).toBeInTheDocument()
})

test('o período guardado é o primeiro pedido', async () => {
  api.settings.get.mockResolvedValue('dia')
  renderInicio()
  await screen.findByRole('heading', { name: 'Saldo total' })
  expect(api.dashboard.get).toHaveBeenCalledTimes(1)
  expect(api.dashboard.get).toHaveBeenCalledWith('dia', today)
  expect(screen.getByRole('radio', { name: 'Dia' })).toBeChecked()
})

test('só transferência: entradas e saídas ficam em R$ 0,00 e o gráfico avisa que não há nada', async () => {
  const transfer: Transaction = {
    id: 1, kind: 'transferencia', status: 'pago', date: today, amountCents: 20000,
    accountId: 1, cardId: null, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null, recurrence: null, destAccountId: 2, categoryId: null, description: 'Saque', notes: '', tags: []
  }
  const accounts = [nubank, carteira]
  const txs = [transfer]
  const range = { from: today.slice(0, 8) + '01', to: today.slice(0, 8) + '31' }
  api.accounts.list.mockResolvedValue(accounts.map((a) => ({ ...a, balanceCents: 0 })))
  api.dashboard.get.mockResolvedValue({
    totalCents: totalBalance(accounts, txs, today),
    accountsCents: totalBalance(accounts, txs, today), cardsOwedCents: 0, cardsCommittedCents: 0, agenda: [], monthToPayCents: 0,
    ...periodSummary(txs, range),
    byCategory: spendingByCategory(txs, categories as never, range),
    netWorth: netWorthSeries(accounts, txs, 6, today),
    recent: txs,
    upcoming: upcoming(txs, today, 5),
    pendingCount: 0
  } satisfies Dashboard)

  renderInicio()
  await screen.findByRole('heading', { name: 'Saldo total' })
  expect(within(card('Saldo total')).getByText('R$ 1.050,00')).toBeInTheDocument()
  expect(within(card('Entradas')).getByText('R$ 0,00')).toBeInTheDocument()
  expect(within(card('Saídas')).getByText('R$ 0,00')).toBeInTheDocument()
  expect(within(card('Gastos por categoria')).getByText('Nada neste período')).toBeInTheDocument()
  expect(within(card('Últimos lançamentos')).getByText('Saque')).toBeInTheDocument()
})

test('sem nenhuma conta, convida a criar a primeira e leva para Contas', async () => {
  api.accounts.list.mockResolvedValue([])
  renderInicio()
  expect(await screen.findByText('Comece pela sua primeira conta')).toBeInTheDocument()
  expect(screen.queryByRole('radiogroup', { name: 'Período' })).not.toBeInTheDocument()
  expect(screen.queryByText('Saldo total')).not.toBeInTheDocument()
  expect(api.dashboard.get).not.toHaveBeenCalled()

  await userEvent.click(screen.getByRole('button', { name: 'Criar a primeira conta' }))
  expect(screen.getByTestId('screen')).toHaveTextContent('contas')
})

test('clicar numa barra abre Lançamentos filtrado pela categoria, no mês', async () => {
  renderInicio()
  const bar = await screen.findByRole('button', { name: 'Restaurante: R$ 1.410,00. Ver lançamentos' })
  await userEvent.click(bar)
  expect(listPreset()).toEqual({ month: today, filters: { categoryId: 11 } })
  await waitFor(() => expect(screen.getByTestId('screen')).toHaveTextContent('lancamentos'))
})

test('em Semana, a barra leva o intervalo da semana (o total da lista bate com o da barra)', async () => {
  renderInicio()
  await screen.findByRole('heading', { name: 'Saldo total' })
  await userEvent.click(screen.getByRole('radio', { name: 'Semana' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Restaurante: R$ 1.410,00. Ver lançamentos' }))
  expect(listPreset()).toEqual({ month: today, range: periodRange('semana', today), filters: { categoryId: 11 } })
})

test('próximas contas: vencida em vermelho com "venceu há N dias"', async () => {
  const d = new Date()
  d.setDate(d.getDate() - 3)
  const past = todayLocal(d)
  const pending = (id: number, date: string, description: string): Transaction => ({
    id, kind: 'despesa', status: 'pendente', date, amountCents: 18990,
    accountId: 1, cardId: null, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null, recurrence: null, destAccountId: null, categoryId: 10, description, notes: '', tags: []
  })
  api.dashboard.get.mockResolvedValue(dashboard({ upcoming: [pending(1, past, 'Internet'), pending(2, today, 'Luz')] }))
  renderInicio()
  const overdue = await screen.findByText('venceu há 3 dias')
  expect(overdue.className).toMatch(/overdue/)
  expect(screen.getByText('vence hoje').className).not.toMatch(/overdue/)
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
  await screen.findByRole('heading', { name: 'Saldo total' })
  const chart = card('Gastos por categoria')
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
  expect(within(card('Gastos por categoria')).getByRole('rowheader', { name: 'Sem categoria' })).toBeInTheDocument()
})

test('falha ao guardar o período: a troca vale e o erro vai para o log', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  api.settings.set.mockRejectedValue(new Error('ponte caiu'))
  renderInicio()
  await screen.findByRole('heading', { name: 'Saldo total' })
  await userEvent.click(screen.getByRole('radio', { name: 'Semana' }))
  expect(screen.getByRole('radio', { name: 'Semana' })).toBeChecked()
  await waitFor(() => expect(log).toHaveBeenCalledWith('início: não foi possível guardar o período', expect.any(String)))
  log.mockRestore()
})

test('sem conta, o convite traz o Nino grande e nenhum outro', async () => {
  api.accounts.list.mockResolvedValue([])
  render(
    <QueryClientProvider client={queryClient}>
      <Inicio />
    </QueryClientProvider>
  )
  await screen.findByText('Comece pela sua primeira conta')
  expect(screen.getAllByRole('img', { name: 'Nino acenando' })).toHaveLength(1)
})

test('lançamentos recentes do cartão: compra com o nome do cartão abre o editor; pagamento não tem clique', async () => {
  api.cards.list.mockResolvedValue([{ id: 5, name: 'Roxinho', closingDay: 10, dueDay: 15, artKey: null, archived: false }])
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
