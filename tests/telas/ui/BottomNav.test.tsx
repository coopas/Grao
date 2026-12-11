import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { Dashboard, GraoApi } from '../../../src/shared/api'

const api = vi.hoisted(() => ({ dashboard: { get: vi.fn() } }))
const quick = vi.hoisted(() => ({ openQuickEntry: vi.fn() }))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})
vi.mock('../../../src/renderer/features/transaction-form/QuickEntry', () => quick)

import { BAR_SCREENS, BottomNav, MORE_SECTIONS } from '../../../src/renderer/ui/BottomNav'
import { closeCard, go, MENU_SECTIONS, openCard, SCREEN_INFO, useCardFocus, useNav, type Screen } from '../../../src/renderer/nav'
import { queryClient } from '../../../src/renderer/queries'

Object.assign((window as unknown as { grao: Partial<GraoApi> }).grao, api)

function dashboard(pendingCount: number): Dashboard {
  return {
    totalCents: 0, accountsCents: 0, cardsOwedCents: 0, cardsCommittedCents: 0, agenda: [],
    monthToPayCents: 0, overdueBeforeMonthCents: 0, monthToReceiveCents: 0, receiveOverdueBeforeMonthCents: 0,
    incomeCents: 0, expenseCents: 0, byCategory: [], netWorth: [], recent: [], pendingCount
  } as Dashboard
}

function Current() {
  const focus = useCardFocus()
  return <span data-testid="screen">{useNav().screen}{focus ? ` cartão ${focus.cardId}` : ''}</span>
}

function renderNav() {
  return render(
    <QueryClientProvider client={queryClient}>
      <BottomNav />
      <Current />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  queryClient.clear()
  go('inicio')
  closeCard()
  quick.openQuickEntry.mockReset()
  api.dashboard.get.mockReset().mockResolvedValue(dashboard(0))
})

test('a barra tem cinco lugares, todos com o nome à vista: Início, Lançamentos, o Lançar, Cartões e Mais', () => {
  renderNav()
  const menu = screen.getByRole('navigation', { name: 'Menu' })
  const names = within(menu).getAllByRole('button').map((b) => b.getAttribute('aria-label'))
  expect(names).toEqual(['Início', 'Lançamentos', 'Novo lançamento', 'Cartões', 'Mais'])
  for (const label of ['Início', 'Lançamentos', 'Cartões', 'Mais']) expect(menu).toHaveTextContent(label)
  expect(within(menu).getByRole('button', { name: 'Início' })).toHaveAttribute('aria-current', 'page')
})

test('nenhuma tela fica de fora: as da barra e as de "Mais" são todas as do menu do PC, cada uma uma vez', () => {
  const all: Screen[] = [...MENU_SECTIONS.flatMap((s) => s.screens), 'configuracoes']
  const reachable = [...BAR_SCREENS, ...MORE_SECTIONS.flatMap((s) => s.screens)]
  expect([...reachable].sort()).toEqual([...all].sort())
  expect(new Set(reachable).size).toBe(reachable.length)
})

test('tocar numa tela da barra troca de tela; Cartões sempre abre a lista', async () => {
  openCard(7)
  go('inicio')
  renderNav()
  await userEvent.click(screen.getByRole('button', { name: 'Cartões' }))
  expect(screen.getByTestId('screen')).toHaveTextContent(/^cartoes$/)
  expect(screen.getByRole('button', { name: 'Cartões' })).toHaveAttribute('aria-current', 'page')
})

test('"Mais" abre a folha com as outras telas; escolher uma fecha a folha e "Mais" mostra o nome dela', async () => {
  renderNav()
  const more = screen.getByRole('button', { name: 'Mais' })
  expect(more).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(more)
  const sheet = await screen.findByRole('dialog', { name: 'Mais' })
  const options = within(sheet)
    .getAllByRole('button')
    .filter((b) => b.getAttribute('aria-label') !== 'Fechar')
    .map((b) => b.textContent)
  expect(options).toEqual(MORE_SECTIONS.flatMap((s) => s.screens).map((s) => SCREEN_INFO[s].label))

  await userEvent.click(within(sheet).getByRole('button', { name: 'Metas' }))
  expect(screen.getByTestId('screen')).toHaveTextContent('metas')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  const menu = screen.getByRole('navigation', { name: 'Menu' })
  expect(within(menu).getByRole('button', { name: 'Mais' })).toHaveTextContent('Metas')
  expect(within(menu).getByRole('button', { name: 'Mais' })).toHaveAccessibleDescription('Aberta: Metas')
  // Nenhum item da barra está marcado como a tela aberta.
  expect(within(menu).queryByRole('button', { current: 'page' })).not.toBeInTheDocument()

  await userEvent.click(within(menu).getByRole('button', { name: 'Mais' }))
  const again = await screen.findByRole('dialog', { name: 'Mais' })
  expect(within(again).getByRole('button', { name: 'Metas' })).toHaveAttribute('aria-current', 'page')
})

test('o botão do meio abre o lançamento rápido', async () => {
  renderNav()
  await userEvent.click(screen.getByRole('button', { name: 'Novo lançamento' }))
  expect(quick.openQuickEntry).toHaveBeenCalledTimes(1)
  expect(screen.getByTestId('screen')).toHaveTextContent('inicio')
})

test('com pendentes, Lançamentos diz quantos no nome acessível', async () => {
  api.dashboard.get.mockResolvedValue(dashboard(3))
  renderNav()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Lançamentos' })).toHaveAccessibleDescription('3 pendentes'))
})
