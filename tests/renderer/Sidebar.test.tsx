import { beforeEach, expect, test } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Sidebar } from '../../src/renderer/ui/Sidebar'

beforeEach(() => localStorage.clear())

const toggle = () => screen.getByRole('button', { name: /menu$/ })

test('abre por padrão e o botão recolhe e expande, gravando em localStorage', async () => {
  render(<Sidebar />)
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
  render(<Sidebar />)
  await userEvent.keyboard('{Control>}b{/Control}')
  expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  await waitFor(() => expect(screen.queryByText('Dinheiro')).toBeNull())
  await userEvent.keyboard('{Control>}b{/Control}')
  expect(toggle()).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText('Dinheiro')).toBeInTheDocument()
})

test('lê o estado fechado salvo em localStorage', () => {
  localStorage.setItem('grao.sidebar', 'closed')
  render(<Sidebar />)
  expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByText('Visão')).toBeNull()
  // Fechado, os itens continuam acessíveis pelo nome.
  expect(screen.getByRole('button', { name: 'Contas' })).toBeInTheDocument()
})

test('fechado, a dica com o nome aparece no foco de teclado e some ao sair', async () => {
  localStorage.setItem('grao.sidebar', 'closed')
  render(<Sidebar />)
  expect(screen.queryByText('Contas')).toBeNull()
  // Tab: botão do menu, Início, Lançamentos, Contas.
  for (let i = 0; i < 4; i++) await userEvent.tab()
  expect(screen.getByRole('button', { name: 'Contas' })).toHaveFocus()
  expect(screen.getByText('Contas')).toBeInTheDocument()
  await userEvent.tab()
  expect(screen.queryByText('Contas')).toBeNull()
})
