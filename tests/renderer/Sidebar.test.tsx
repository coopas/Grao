import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { Dashboard, GraoApi } from '../../src/shared/api'
import { todayLocal } from '../../src/shared/dates'
import type { Account } from '../../src/shared/types'

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn() },
  dashboard: { get: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { clearListPreset, listPreset } from '../../src/renderer/features/transaction-list/preset'
import { go, useNav } from '../../src/renderer/nav'
import { queryClient } from '../../src/renderer/queries'
import { Sidebar } from '../../src/renderer/ui/Sidebar'
import { ToastProvider } from '../../src/renderer/ui/Toast'

Object.assign((window as unknown as { grao: Partial<GraoApi> }).grao, api)

const today = todayLocal()
type Row = Account & { balanceCents: number }
const nubank: Row = { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 0, archived: false, balanceCents: 420000 }
const carteira: Row = { id: 2, name: 'Carteira', type: 'dinheiro', initialBalanceCents: 0, archived: false, balanceCents: -3050 }
const antiga: Row = { id: 3, name: 'Antiga', type: 'poupanca', initialBalanceCents: 0, archived: true, balanceCents: 100 }

function dashboard(over: Partial<Dashboard> = {}): Dashboard {
  return {
    totalCents: 0,
    accountsCents: 0, cardsOwedCents: 0, cardsCommittedCents: 0, agenda: [], monthToPayCents: 0,
    incomeCents: 620000,
    expenseCents: 391000,
    byCategory: [],
    netWorth: [],
    recent: [],
    upcoming: [],
    pendingCount: 0,
    ...over
  }
}

function Current() {
  return <span data-testid="screen">{useNav().screen}</span>
}

function renderSidebar() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Sidebar />
        <Current />
      </ToastProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  localStorage.clear()
  queryClient.clear()
  clearListPreset()
  go('inicio')
  api.accounts.list.mockReset().mockResolvedValue([nubank, carteira, antiga])
  api.dashboard.get.mockReset().mockResolvedValue(dashboard())
})

const toggle = () => screen.getByRole('button', { name: /menu$/ })
const menu = () => screen.getByRole('navigation', { name: 'Menu' })

test('o botão de abrir e fechar fica dentro do menu, na linha da marca', () => {
  renderSidebar()
  expect(menu()).toContainElement(toggle())
  // Mesmo cabeçalho que a marca (símbolo + "Grão"), não na faixa da janela.
  expect(toggle().parentElement).toHaveTextContent('Grão')
})

test('abre por padrão e o botão recolhe e expande, gravando em localStorage', async () => {
  renderSidebar()
  expect(toggle()).toHaveAttribute('aria-expanded', 'true')
  expect(toggle()).toHaveAccessibleName('Recolher menu')
  expect(screen.getByText('Visão')).toBeInTheDocument()

  await userEvent.click(toggle())
  expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  expect(toggle()).toHaveAccessibleName('Expandir menu')
  await waitFor(() => expect(screen.queryByText('Visão')).toBeNull())
  expect(localStorage.getItem('grao.sidebar')).toBe('closed')

  await userEvent.click(toggle())
  expect(toggle()).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText('Visão')).toBeInTheDocument()
  expect(localStorage.getItem('grao.sidebar')).toBe('open')
})

test('Ctrl+B alterna o menu', async () => {
  renderSidebar()
  await userEvent.keyboard('{Control>}b{/Control}')
  expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  await waitFor(() => expect(screen.queryByText('Dinheiro')).toBeNull())
  await userEvent.keyboard('{Control>}b{/Control}')
  expect(toggle()).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText('Dinheiro')).toBeInTheDocument()
})

test('lê o estado fechado salvo em localStorage', async () => {
  localStorage.setItem('grao.sidebar', 'closed')
  renderSidebar()
  expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByText('Visão')).toBeNull()
  // Fechado, os itens continuam acessíveis pelo nome.
  expect(screen.getByRole('button', { name: 'Contas' })).toBeInTheDocument()
  // Fechado, só ícones: nem lista de contas nem resumo do mês.
  await waitFor(() => expect(api.dashboard.get).toHaveBeenCalled())
  expect(screen.queryByRole('region', { name: 'Suas contas' })).toBeNull()
  expect(screen.queryByRole('region', { name: 'Este mês' })).toBeNull()
})

test('fechado, a dica com o nome aparece no foco de teclado e some ao sair', async () => {
  localStorage.setItem('grao.sidebar', 'closed')
  renderSidebar()
  expect(screen.queryByText('Contas')).toBeNull()
  // Tab: botão do menu, Início, Lançamentos, Calendário, Contas.
  await userEvent.tab()
  expect(toggle()).toHaveFocus()
  expect(screen.getByText('Expandir menu · Ctrl+B')).toBeInTheDocument()
  for (let i = 0; i < 4; i++) await userEvent.tab()
  expect(screen.getByRole('button', { name: 'Contas' })).toHaveFocus()
  expect(screen.getByText('Contas')).toBeInTheDocument()
  await userEvent.tab()
  expect(screen.queryByText('Contas')).toBeNull()
})

test('contas ativas aparecem com o saldo; arquivada fica de fora', async () => {
  renderSidebar()
  const block = await screen.findByRole('region', { name: 'Suas contas' })
  const nu = await within(block).findByRole('button', { name: /^Nubank/ })
  expect(nu).toHaveTextContent('R$ 4.200,00')
  const cart = within(block).getByRole('button', { name: /^Carteira/ })
  expect(cart).toHaveTextContent('− R$ 30,50')
  expect(within(cart).getByText('− R$ 30,50')).toHaveAttribute('data-negative')
  expect(within(block).queryByText('Antiga')).toBeNull()
})

test('clicar numa conta abre Lançamentos filtrada por ela', async () => {
  renderSidebar()
  const block = await screen.findByRole('region', { name: 'Suas contas' })
  await userEvent.click(await within(block).findByRole('button', { name: /^Carteira/ }))
  expect(screen.getByTestId('screen')).toHaveTextContent('lancamentos')
  expect(listPreset()).toEqual({ month: today, filters: { accountId: 2 } })
})

test('sem contas: uma linha convida a criar a primeira e abre a gaveta', async () => {
  api.accounts.list.mockResolvedValue([])
  renderSidebar()
  const block = await screen.findByRole('region', { name: 'Suas contas' })
  await userEvent.click(await within(block).findByRole('button', { name: 'Cadastre a primeira conta' }))
  expect(await screen.findByRole('dialog', { name: 'Nova conta' })).toBeInTheDocument()
  // Sem contas, o resumo do mês não aparece.
  expect(screen.queryByRole('region', { name: 'Este mês' })).toBeNull()
})

test('o + de "Suas contas" abre a gaveta de nova conta', async () => {
  renderSidebar()
  await userEvent.click(screen.getByRole('button', { name: 'Nova conta' }))
  expect(await screen.findByRole('dialog', { name: 'Nova conta' })).toBeInTheDocument()
})

test('"Este mês" mostra entradas, saídas e o que sobrou, do painel do mês', async () => {
  renderSidebar()
  const card = await screen.findByRole('region', { name: 'Este mês' })
  expect(api.dashboard.get).toHaveBeenCalledWith('mes', today)
  expect(within(card).getByText('+ R$ 6.200,00')).toBeInTheDocument()
  expect(within(card).getByText('− R$ 3.910,00')).toBeInTheDocument()
  expect(within(card).getByText('Sobrou')).toBeInTheDocument()
  expect(within(card).getByText('R$ 2.290,00')).toBeInTheDocument()
})

test('"Este mês" diz "Faltou" quando as saídas passam das entradas', async () => {
  api.dashboard.get.mockResolvedValue(dashboard({ incomeCents: 100000, expenseCents: 150050 }))
  renderSidebar()
  const card = await screen.findByRole('region', { name: 'Este mês' })
  expect(await within(card).findByText('Faltou')).toBeInTheDocument()
  expect(within(card).getByText('R$ 500,50')).toBeInTheDocument()
  expect(within(card).queryByText('Sobrou')).toBeNull()
})

test('Lançamentos mostra quantos pendentes há; sem pendentes, nada', async () => {
  api.dashboard.get.mockResolvedValue(dashboard({ pendingCount: 7 }))
  renderSidebar()
  const item = screen.getByRole('button', { name: 'Lançamentos' })
  await waitFor(() => expect(item).toHaveAccessibleDescription('7 pendentes'))
  expect(within(item).getByText('7')).toBeInTheDocument()

  api.dashboard.get.mockResolvedValue(dashboard({ pendingCount: 0 }))
  await queryClient.invalidateQueries()
  await waitFor(() => expect(item).not.toHaveAccessibleDescription())
  expect(within(item).queryByText('7')).toBeNull()
})

test('fechado, o contador vira um ponto no ícone de Lançamentos', async () => {
  localStorage.setItem('grao.sidebar', 'closed')
  api.dashboard.get.mockResolvedValue(dashboard({ pendingCount: 3 }))
  renderSidebar()
  const item = screen.getByRole('button', { name: 'Lançamentos' })
  await waitFor(() => expect(item).toHaveAccessibleDescription('3 pendentes'))
  expect(within(item).queryByText('3')).toBeNull()
  expect(item.querySelector('[class*="dot"]')).not.toBeNull()
})
