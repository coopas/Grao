import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'

vi.setConfig({ testTimeout: 30_000 })

const api = vi.hoisted(() => ({
  budgets: { list: vi.fn(), set: vi.fn() },
  categories: { list: vi.fn() },
  dashboard: { get: vi.fn() },
  accounts: { list: vi.fn() },
  settings: { get: vi.fn(), set: vi.fn() },
  goals: { list: vi.fn(), set: vi.fn() },
  planning: { months: vi.fn() },
  transactions: { list: vi.fn(async () => ({ rows: [], total: 0 })) }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = api
})

import { queryClient } from '../../../src/renderer/queries'
import { Planejar } from '../../../src/renderer/screens/Planejar'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

const categories = [
  { id: 10, name: 'Mercado', kind: 'despesa', parentId: null, artKey: 'categorias/mercado', archived: false },
  { id: 12, name: 'Feira', kind: 'despesa', parentId: 10, artKey: null, archived: false },
  { id: 11, name: 'Lazer', kind: 'despesa', parentId: null, artKey: null, archived: false },
  { id: 20, name: 'Salário', kind: 'receita', parentId: null, artKey: null, archived: false }
]
const dash = (byCategory: { categoryId: number; cents: number }[]) => ({
  totalCents: 0, incomeCents: 0, expenseCents: 0, accountsCents: 0, cardsOwedCents: 0, cardsCommittedCents: 0, agenda: [],
  monthToPayCents: 0, overdueBeforeMonthCents: 0, monthToReceiveCents: 0, receiveOverdueBeforeMonthCents: 0,
  byCategory: byCategory.map((b) => ({ ...b, name: '', artKey: null })), netWorth: [], recent: [], pendingCount: 0
})

function renderPlanejar() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Planejar />
      </ToastProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 8, 12))
  queryClient.clear()
  api.budgets.list.mockReset().mockResolvedValue([{ categoryId: 10, limitCents: 80_000 }])
  api.budgets.set.mockReset().mockResolvedValue({ ok: true, value: null })
  api.categories.list.mockReset().mockResolvedValue(categories)
  api.dashboard.get.mockReset().mockResolvedValue(dash([{ categoryId: 10, cents: 50_000 }, { categoryId: 11, cents: 12_000 }]))
  api.accounts.list.mockReset().mockResolvedValue([
    { id: 1, name: 'Corrente', type: 'corrente', initialBalanceCents: 0, archived: false, balanceCents: 200_000 },
    { id: 2, name: 'Poupança', type: 'poupanca', initialBalanceCents: 0, archived: false, balanceCents: 1_386_000 }
  ])
  api.settings.get.mockReset().mockResolvedValue(null)
  api.settings.set.mockReset().mockResolvedValue(undefined)
  api.goals.list.mockReset().mockResolvedValue([])
  api.goals.set.mockReset().mockResolvedValue({ ok: true, value: {} })
  api.planning.months.mockReset().mockResolvedValue([
    { month: '2026-09', incomeCents: 0, expenseCents: 300_000 },
    { month: '2026-10', incomeCents: 0, expenseCents: 330_000 },
    { month: '2026-11', incomeCents: 0, expenseCents: 360_000 }
  ])
})

test('orçamento: as categorias principais de despesa, com o gasto do mês e o limite', async () => {
  renderPlanejar()
  const section = (await screen.findByRole('heading', { name: 'Orçamento por categoria' })).closest('section')!
  expect(await within(section).findAllByText('R$ 500,00 de R$ 800,00')).toHaveLength(2)
  expect(within(section).getByText('Sobram R$ 300,00')).toBeInTheDocument()
  expect(within(section).getByText('R$ 120,00 no mês')).toBeInTheDocument()
  expect(within(section).queryByText('Feira')).toBeNull()
  expect(within(section).queryByText('Salário')).toBeNull()
  expect(api.dashboard.get).toHaveBeenCalledWith('mes', '2026-12-01')
})

test('definir um limite manda os centavos; tirar manda null', async () => {
  renderPlanejar()
  await userEvent.click(await screen.findByRole('button', { name: 'Definir limite de Lazer' }))
  const modal = await screen.findByRole('dialog', { name: 'Limite de Lazer' })
  await userEvent.type(within(modal).getByLabelText('Limite por mês'), '250,00')
  await userEvent.click(within(modal).getByRole('button', { name: 'Salvar' }))
  expect(api.budgets.set).toHaveBeenCalledWith(11, 25_000)

  await userEvent.click(await screen.findByRole('button', { name: 'Mudar o limite de Mercado' }))
  const other = await screen.findByRole('dialog', { name: 'Limite de Mercado' })
  await userEvent.click(within(other).getByRole('button', { name: 'Tirar o limite' }))
  expect(api.budgets.set).toHaveBeenCalledWith(10, null)
})

test('o mês escolhido é o do gasto', async () => {
  renderPlanejar()
  await screen.findAllByText('R$ 500,00 de R$ 800,00')
  await userEvent.click(screen.getByRole('button', { name: 'Mês anterior' }))
  await waitFor(() => expect(api.dashboard.get).toHaveBeenCalledWith('mes', '2026-11-01'))
})

test('meta de economia: definir guarda os centavos; a sobra do mês contra a meta', async () => {
  api.dashboard.get.mockResolvedValue({ ...dash([]), incomeCents: 600_000, expenseCents: 560_000 })
  renderPlanejar()
  const card = (await screen.findByRole('heading', { name: 'Meta de economia' })).closest('section')!
  await userEvent.click(within(card).getByRole('button', { name: 'Definir' }))
  await userEvent.type(within(card).getByLabelText('Guardar por mês'), '1.000,00')
  await userEvent.click(within(card).getByRole('button', { name: 'Salvar' }))
  expect(api.settings.set).toHaveBeenCalledWith('metaEconomia', '100000')
  expect(await within(card).findByText('Faltam R$ 600,00')).toBeInTheDocument()
  expect(within(card).getByText('R$ 400,00 de R$ 1.000,00')).toBeInTheDocument()
})

test('meta de economia batida', async () => {
  api.settings.get.mockImplementation(async (key: string) => (key === 'metaEconomia' ? '50000' : null))
  api.dashboard.get.mockResolvedValue({ ...dash([]), incomeCents: 600_000, expenseCents: 500_000 })
  renderPlanejar()
  const card = (await screen.findByRole('heading', { name: 'Meta de economia' })).closest('section')!
  expect(await within(card).findByText('Meta batida!')).toBeInTheDocument()
})

test('reserva: poupança entra por padrão; cobre 4,2 meses; marcar a corrente grava', async () => {
  renderPlanejar()
  const card = (await screen.findByRole('heading', { name: 'Reserva de emergência' })).closest('section')!
  expect(await within(card).findByText(/Cobre 4,2 meses de gastos/)).toBeInTheDocument()
  expect(within(card).getByText(/O ideal costuma ser de 3 a 6/)).toBeInTheDocument()
  // Os três meses inteiros antes do de hoje (dezembro).
  expect(api.planning.months).toHaveBeenCalledWith('2026-11', 3)
  const switches = within(card).getAllByRole('switch')
  expect(switches[0]).toHaveAttribute('aria-checked', 'false')
  expect(switches[1]).toHaveAttribute('aria-checked', 'true')
  await userEvent.click(switches[0])
  expect(api.goals.set).toHaveBeenCalledWith(1, { reserve: true })
})
