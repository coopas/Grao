import { expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Drawer } from '../../src/renderer/ui/Drawer'
import { Modal } from '../../src/renderer/ui/Modal'
import { Sidebar } from '../../src/renderer/ui/Sidebar'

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
      <Sidebar />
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
      <Sidebar />
      <Modal open={false} onClose={() => {}} title="Excluir?" />
    </>
  )
  await userEvent.keyboard('{Control>}b{/Control}')
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
})
