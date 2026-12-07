import { expect, test } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider, useToast } from '../../src/renderer/ui/Toast'

function Trigger({ message }: { message: string }) {
  const toast = useToast()
  return (
    <button type="button" onClick={() => toast.show(message)}>
      {message}
    </button>
  )
}

test('o mesmo aviso pedido de novo não empilha uma cópia', async () => {
  render(
    <ToastProvider>
      <Trigger message="Conta criada" />
      <Trigger message="Conta atualizada" />
    </ToastProvider>
  )
  const status = screen.getByRole('status')
  await userEvent.click(screen.getByRole('button', { name: 'Conta criada' }))
  await userEvent.click(screen.getByRole('button', { name: 'Conta criada' }))
  await userEvent.click(screen.getByRole('button', { name: 'Conta atualizada' }))
  expect(status.textContent).toBe('Conta criadaConta atualizada')
})
