import { beforeEach, expect, test, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { CardSummary, Dashboard, GraoApi } from '../../../src/shared/api'
import { todayLocal } from '../../../src/shared/dates'
import type { Account } from '../../../src/shared/types'

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn() },
  cards: { list: vi.fn() },
  dashboard: { get: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { clearListPreset, listPreset } from '../../../src/renderer/features/transaction-list/preset'
import { closeCard, go, openCard, useCardFocus, useNav } from '../../../src/renderer/nav'
import { queryClient } from '../../../src/renderer/queries'
import { Sidebar } from '../../../src/renderer/ui/Sidebar'
import { AccountsBlock, MonthCard } from '../../../src/renderer/ui/SidebarBlocks'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

Object.assign((window as unknown as { grao: Partial<GraoApi> }).grao, api)

const today = todayLocal()
type Row = Account & { balanceCents: number }
const nubank: Row = { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 0, archived: false, balanceCents: 420000 }
const carteira: Row = { id: 2, name: 'Carteira', type: 'dinheiro', initialBalanceCents: 0, archived: false, balanceCents: -3050 }
const antiga: Row = { id: 3, name: 'Antiga', type: 'poupanca', initialBalanceCents: 0, archived: true, balanceCents: 100 }

function dashboard(over: Partial<Dashboard> = {}): Dashboard {
  return {
    totalCents: 0,
    accountsCents: 0, cardsOwedCents: 0, cardsCommittedCents: 0, agenda: [],
    monthToPayCents: 0, overdueBeforeMonthCents: 0, monthToReceiveCents: 0, receiveOverdueBeforeMonthCents: 0,
    incomeCents: 620000,
    expenseCents: 391000,
    byCategory: [],
    netWorth: [],
    recent: [],
    pendingCount: 0,
    ...over
  }
}

function cardSummary(over: Partial<CardSummary>): CardSummary {
  return {
    id: 7, name: 'Roxinho', limitCents: 500_000, closingDay: 3, dueDay: 15, payAccountId: 1, artKey: null, archived: false,
    position: { owedCents: 45_000, committedCents: 0, availableCents: 455_000, openMonth: '2027-01' },
    current: null, due: null, unallocatedCents: 0, advanceCents: 0,
    ...over
  }
}

function Current() {
  const focus = useCardFocus()
  return <span data-testid="screen">{useNav().screen}{focus ? ` cartão ${focus.cardId}` : ''}</span>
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
  closeCard()
  api.accounts.list.mockReset().mockResolvedValue([nubank, carteira, antiga])
  api.cards.list.mockReset().mockResolvedValue([])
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

test('menu: cartões com o devido e "A pagar" no mês', async () => {
  api.cards.list.mockResolvedValue([
    cardSummary({}),
    cardSummary({ id: 8, name: 'Azul', position: { owedCents: -6_666, committedCents: 0, availableCents: null, openMonth: '2027-01' }, advanceCents: 6_666 }),
    cardSummary({ id: 9, name: 'Guardado', archived: true })
  ])
  api.dashboard.get.mockResolvedValue(dashboard({ monthToPayCents: 25_580 }))
  renderSidebar()
  const block = await screen.findByRole('region', { name: 'Suas contas' })
  const rox = await within(block).findByRole('button', { name: /^Roxinho/ })
  expect(within(rox).getByText('− R$ 450,00')).toHaveAttribute('data-negative')
  // Devido negativo (pago a mais) aparece como zero: o cartão não deve nada hoje.
  expect(within(within(block).getByRole('button', { name: /^Azul/ })).getByText('R$ 0,00')).not.toHaveAttribute('data-negative')
  expect(within(block).queryByText('Guardado')).toBeNull()
  expect(within(block).getByText('Cartões')).toBeInTheDocument()
  const month = await screen.findByRole('region', { name: 'Este mês' })
  expect(within(month).getByText('A pagar').closest('div')).toHaveTextContent('R$ 255,80')

  await userEvent.click(rox)
  expect(screen.getByTestId('screen')).toHaveTextContent('cartoes cartão 7')
})

function renderBlock(node: React.ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        {node}
        <Current />
      </ToastProvider>
    </QueryClientProvider>
  )
}

test('contas que não cabem: só as linhas inteiras que cabem e "ver todas (N)", que abre Contas', async () => {
  api.cards.list.mockResolvedValue([cardSummary({})])
  renderBlock(<AccountsBlock fit={{ month: 'compact', block: true, accounts: 1, accountsMore: true, cards: 0, cardsMore: false, cardsLine: false }} />)
  const block = await screen.findByRole('region', { name: 'Suas contas' })
  expect(await within(block).findByRole('button', { name: /^Nubank/ })).toBeInTheDocument()
  expect(within(block).queryByRole('button', { name: /^Carteira/ })).toBeNull()
  // Cartões não cabem e não deixam nem o rótulo.
  expect(within(block).queryByText('Cartões')).toBeNull()
  await userEvent.click(within(block).getByRole('button', { name: 'ver todas (2)' }))
  expect(screen.getByTestId('screen')).toHaveTextContent('contas')
})

test('cartões que não cabem: "ver todos (N)" abre Cartões', async () => {
  api.cards.list.mockResolvedValue([cardSummary({}), cardSummary({ id: 8, name: 'Azul' })])
  renderBlock(<AccountsBlock fit={{ month: 'full', block: true, accounts: 2, accountsMore: false, cards: 1, cardsMore: true, cardsLine: false }} />)
  const block = await screen.findByRole('region', { name: 'Suas contas' })
  expect(await within(block).findByRole('button', { name: /^Roxinho/ })).toBeInTheDocument()
  expect(within(block).queryByRole('button', { name: /^Azul/ })).toBeNull()
  await userEvent.click(within(block).getByRole('button', { name: 'ver todos (2)' }))
  expect(screen.getByTestId('screen')).toHaveTextContent('cartoes')
})

test('"Este mês" compacto: o que sobrou e o que falta pagar, sem entradas e saídas', async () => {
  api.dashboard.get.mockResolvedValue(dashboard({ monthToPayCents: 25_580 }))
  renderBlock(<MonthCard compact />)
  const card = await screen.findByRole('region', { name: 'Este mês' })
  expect(within(card).getByText('Sobrou')).toBeInTheDocument()
  expect(within(card).getByText('R$ 2.290,00')).toBeInTheDocument()
  expect(within(card).getByText('A pagar').closest('div')).toHaveTextContent('R$ 255,80')
  expect(within(card).queryByText('Entradas')).toBeNull()
  expect(within(card).queryByText('Saídas')).toBeNull()
})

test('sem lugar para nenhuma linha de cartão: uma linha só com o devido de hoje de todos, que abre Cartões', async () => {
  // Roxinho deve 450,00, Azul 281,20, Verde pagou a mais (−100,00). O painel diz o líquido (631,20); devido hoje
  // é o bruto, 731,20: o adiantado do Verde não paga os outros. O mesmo número do bloco "Cartões" do Início.
  api.cards.list.mockResolvedValue([
    cardSummary({}),
    cardSummary({ id: 8, name: 'Azul', position: { owedCents: 28_120, committedCents: 0, availableCents: 0, openMonth: '2027-01' } }),
    cardSummary({ id: 9, name: 'Verde', position: { owedCents: -10_000, committedCents: 0, availableCents: 0, openMonth: '2027-01' }, advanceCents: 10_000 })
  ])
  api.dashboard.get.mockResolvedValue(dashboard({ cardsOwedCents: 63_120 }))
  renderBlock(<AccountsBlock fit={{ month: 'compact', block: true, accounts: 1, accountsMore: true, cards: 0, cardsMore: false, cardsLine: true }} />)
  const block = await screen.findByRole('region', { name: 'Suas contas' })
  const line = await within(block).findByRole('button', { name: /^Cartões/ })
  await waitFor(() => expect(line).toHaveTextContent('R$ 731,20 devido hoje'))
  expect(line).not.toHaveTextContent('631,20')
  expect(within(block).queryByRole('button', { name: /^Roxinho/ })).toBeNull()
  // "ver todas" das contas continua no cabeçalho.
  expect(within(block).getByRole('button', { name: 'ver todas (2)' })).toBeInTheDocument()
  await userEvent.click(line)
  expect(screen.getByTestId('screen')).toHaveTextContent('cartoes')
})

test('o item Cartões sempre abre a lista, mesmo com um cartão aberto antes', async () => {
  renderSidebar()
  act(() => openCard(7, 31))
  expect(screen.getByTestId('screen')).toHaveTextContent('cartoes cartão 7')
  act(() => go('inicio'))
  await userEvent.click(screen.getByRole('button', { name: 'Cartões' }))
  expect(screen.getByTestId('screen')).toHaveTextContent('cartoes')
  expect(screen.getByTestId('screen')).not.toHaveTextContent('cartão 7')
  // Já em Cartões, no detalhe: o item volta para a lista.
  act(() => openCard(7))
  expect(screen.getByTestId('screen')).toHaveTextContent('cartão 7')
  await userEvent.click(screen.getByRole('button', { name: 'Cartões' }))
  expect(screen.getByTestId('screen')).not.toHaveTextContent('cartão 7')
})
