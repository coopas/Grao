import { expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'

// O menu lê contas e o painel do mês: uma ponte mínima, sem dados.
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {
    accounts: { list: async () => [] },
    cards: { list: async () => [] },
    dashboard: { get: async () => ({ totalCents: 0, incomeCents: 0, expenseCents: 0, byCategory: [], netWorth: [], recent: [], pendingCount: 0, agenda: [], accountsCents: 0, cardsOwedCents: 0, cardsCommittedCents: 0, monthToPayCents: 0, overdueBeforeMonthCents: 0, monthToReceiveCents: 0, receiveOverdueBeforeMonthCents: 0 }) }
  }
})

import { queryClient } from '../../../src/renderer/queries'
import { Drawer } from '../../../src/renderer/ui/Drawer'
import { Modal } from '../../../src/renderer/ui/Modal'
import { Sidebar } from '../../../src/renderer/ui/Sidebar'

const SidebarWithData = () => (
  <QueryClientProvider client={queryClient}>
    <Sidebar />
  </QueryClientProvider>
)

test('Esc com modal aberta sobre a gaveta fecha só a modal', async () => {
  const closeDrawer = vi.fn()
  const closeModal = vi.fn()
  render(
    <>
      <Drawer open onClose={closeDrawer} title="Novo lançamento">
        <input aria-label="Descrição" />
      </Drawer>
      <Modal open onClose={closeModal} title="Descartar?">
        <button type="button">Descartar</button>
      </Modal>
    </>
  )
  await userEvent.keyboard('{Escape}')
  expect(closeModal).toHaveBeenCalledTimes(1)
  expect(closeDrawer).not.toHaveBeenCalled()
})

test('Esc fecha a gaveta quando ela é a única aberta', async () => {
  const closeDrawer = vi.fn()
  render(
    <Drawer open onClose={closeDrawer} title="Novo lançamento">
      <input aria-label="Descrição" />
    </Drawer>
  )
  await userEvent.keyboard('{Escape}')
  expect(closeDrawer).toHaveBeenCalledTimes(1)
})

test('Ctrl+B não mexe no menu enquanto uma janela está aberta', async () => {
  localStorage.clear()
  const { rerender } = render(
    <>
      <SidebarWithData />
      <Modal open onClose={() => {}} title="Excluir?">
        <button type="button">Excluir</button>
      </Modal>
    </>
  )
  const toggle = screen.getByRole('button', { name: /menu$/, hidden: true })
  await userEvent.keyboard('{Control>}b{/Control}')
  expect(toggle).toHaveAttribute('aria-expanded', 'true')

  rerender(
    <>
      <SidebarWithData />
      <Modal open={false} onClose={() => {}} title="Excluir?" />
    </>
  )
  await userEvent.keyboard('{Control>}b{/Control}')
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
})
