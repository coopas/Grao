import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { Modal } from '../../../src/renderer/ui/Modal'
import userEvent from '@testing-library/user-event'
import { ToastProvider, toastPlacement, useToast } from '../../../src/renderer/ui/Toast'
import { callApi } from '../../../src/renderer/api'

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

function UndoTrigger({ name, run }: { name: string; run(): void }) {
  const toast = useToast()
  return (
    <button type="button" onClick={() => toast.show(`${name} excluído`, { label: 'Desfazer', run })}>
      {name}
    </button>
  )
}

describe('um só "Desfazer" vivo no app', () => {
  test('um novo aviso com ação tira o anterior; um aviso simples não', async () => {
    const a = vi.fn()
    const b = vi.fn()
    render(
      <ToastProvider>
        <UndoTrigger name="Feira" run={a} />
        <UndoTrigger name="Padaria" run={b} />
        <Trigger message="Conta criada" />
      </ToastProvider>
    )
    await userEvent.click(screen.getByRole('button', { name: 'Feira' }))
    await userEvent.click(screen.getByRole('button', { name: 'Padaria' }))
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Desfazer' })).toHaveLength(1))
    await userEvent.click(screen.getByRole('button', { name: 'Conta criada' }))
    expect(screen.getAllByRole('button', { name: 'Desfazer' })).toHaveLength(1)
    const undo = screen.getByRole('button', { name: 'Desfazer' })
    await userEvent.click(undo)
    undo.click()
    expect(b).toHaveBeenCalledTimes(1)
    expect(a).not.toHaveBeenCalled()
  })

  test('qualquer gravação por callApi tira o "Desfazer" do ar; uma leitura com keepUndo não', async () => {
    const run = vi.fn()
    render(
      <ToastProvider>
        <UndoTrigger name="Feira" run={run} />
      </ToastProvider>
    )
    await userEvent.click(screen.getByRole('button', { name: 'Feira' }))
    const undo = screen.getByRole('button', { name: 'Desfazer' })
    await callApi(async () => ({ ok: true, value: 1 }), { keepUndo: true })
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBe(undo)
    await callApi(async () => ({ ok: true, value: 1 }))
    undo.click()
    expect(run).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull())
  })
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

test('modal no meio em 1280×820 (400 px livres de cada lado): o aviso fica logo abaixo, não no canto', () => {
  const p = toastPlacement({ left: 400, right: 880, top: 300, bottom: 520 }, 1280, 820)
  expect(p).toEqual({ top: 536, bottom: 'auto' })
})

test('com uma confirmação aberta sobre outra janela, o aviso acompanha a do topo', async () => {
  // jsdom não mede: cada painel diz a própria altura pelo título.
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const bottom = this.getAttribute('role') !== 'dialog' ? 0 : this.textContent?.includes('Interna') ? 300 : 600
    return { left: 300, right: 700, top: bottom - 200, bottom, width: 400, height: 200, x: 300, y: bottom - 200, toJSON: () => ({}) } as DOMRect
  })
  function Scene() {
    const toast = useToast()
    const [inner, setInner] = useState(false)
    return (
      <Modal open onClose={() => {}} title="Externa">
        <button type="button" onClick={() => toast.show('Salvo')}>avisar</button>
        <button type="button" onClick={() => setInner(true)}>abrir</button>
        <Modal open={inner} onClose={() => setInner(false)} title="Interna" />
      </Modal>
    )
  }
  render(
    <ToastProvider>
      <Scene />
    </ToastProvider>
  )
  await userEvent.click(screen.getByRole('button', { name: 'avisar' }))
  const status = screen.getByRole('status')
  await waitFor(() => expect(status.style.top).toBe('616px'))
  await userEvent.click(screen.getByRole('button', { name: 'abrir' }))
  await waitFor(() => expect(status.style.top).toBe('316px'))
  rect.mockRestore()
})
