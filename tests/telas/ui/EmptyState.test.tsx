import { expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Wallet } from 'lucide-react'
import { EmptyState } from '../../../src/renderer/ui/EmptyState'

test('o estado vazio do app: arte do Nino, título, uma frase e uma ação principal', async () => {
  const onClick = vi.fn()
  render(
    <EmptyState art="vazios/sem-contas" fallbackIcon={Wallet} title="Nenhuma conta cadastrada" text="Uma frase." action={{ label: 'Nova conta', onClick }} />
  )
  expect(screen.getByRole('heading', { name: 'Nenhuma conta cadastrada' })).toBeInTheDocument()
  expect(screen.getByRole('img', { name: 'Nenhuma conta cadastrada' })).toBeInTheDocument()
  const button = screen.getByRole('button', { name: 'Nova conta' })
  expect(button.className).toMatch(/primary/)
  await userEvent.click(button)
  expect(onClick).toHaveBeenCalledTimes(1)
})
