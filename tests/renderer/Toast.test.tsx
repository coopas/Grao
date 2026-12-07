import { describe, expect, test } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider, toastPlacement, useToast } from '../../src/renderer/ui/Toast'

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

describe('com uma gaveta ou modal aberta, o aviso não cobre os botões dela', () => {
  const vw = 1040
  const vh = 680
  test('gaveta à direita: o aviso vai para a faixa livre à esquerda', () => {
    const p = toastPlacement({ left: 584, right: 1024, top: 36, bottom: 664 }, vw, vh)
    expect(p).toMatchObject({ left: 292, maxWidth: 552 })
  })
  test('modal no meio: o aviso fica logo abaixo dele', () => {
    const p = toastPlacement({ left: 280, right: 760, top: 200, bottom: 480 }, vw, vh)
    expect(p).toMatchObject({ top: 496 })
  })
  test('modal alto, encostado embaixo: o aviso fica acima dele', () => {
    const p = toastPlacement({ left: 280, right: 760, top: 120, bottom: 640 }, vw, vh)
    expect(p).toMatchObject({ bottom: vh - 120 + 16 })
  })
  test('modal ocupando a altura toda: vai para a faixa ao lado', () => {
    const p = toastPlacement({ left: 280, right: 760, top: 36, bottom: 656 }, vw, vh)
    expect(p).toMatchObject({ left: 140 })
  })
})
