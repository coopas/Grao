import { expect, test } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BottomNav } from '../../../src/renderer/ui/BottomNav'
import { go } from '../../../src/renderer/nav'

test('a barra de baixo tem todas as telas, com o nome só da aberta, e troca de tela', async () => {
  go('inicio')
  render(<BottomNav />)
  const menu = screen.getByRole('navigation', { name: 'Menu' })
  const labels = [...menu.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))
  expect(labels).toEqual(['Início', 'Lançamentos', 'Calendário', 'Contas', 'Cartões', 'Contas fixas', 'Planejar', 'Metas', 'Pessoas', 'Configurações'])
  expect(screen.getByRole('button', { name: 'Início' })).toHaveAttribute('aria-current', 'page')
  expect(menu).toHaveTextContent('Início')
  expect(menu).not.toHaveTextContent('Calendário')

  await userEvent.click(screen.getByRole('button', { name: 'Calendário' }))
  expect(screen.getByRole('button', { name: 'Calendário' })).toHaveAttribute('aria-current', 'page')
  expect(menu).toHaveTextContent('Calendário')
  go('inicio')
})
