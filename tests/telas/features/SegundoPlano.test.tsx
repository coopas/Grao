import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, expect, test, vi } from 'vitest'
import type { BackgroundStatus } from '@shared/api'

// O segundo plano na tela: Configurações › Preferências › Segundo plano e o aviso da primeira vez que a janela fecha.
const background = vi.hoisted(() => {
  const state = {
    notice: null as (() => void) | null,
    status: vi.fn(),
    setKeep: vi.fn(),
    setAutostart: vi.fn(),
    hide: vi.fn(),
    quit: vi.fn()
  }
  ;(window as unknown as { grao: unknown }).grao = {
    settings: { get: () => Promise.resolve(null), set: () => Promise.resolve() },
    window: { titleBar: () => Promise.resolve() },
    background: {
      status: state.status,
      setKeep: state.setKeep,
      setAutostart: state.setAutostart,
      hide: state.hide,
      quit: state.quit,
      onCloseNotice: (listener: () => void) => {
        state.notice = listener
        return () => {
          state.notice = null
        }
      }
    }
  }
  return state
})

import { CloseNotice } from '../../../src/renderer/features/background/CloseNotice'
import { Preferencias } from '../../../src/renderer/features/settings/Preferencias'
import { queryClient } from '../../../src/renderer/queries'
import { MotionPrefsProvider } from '../../../src/renderer/ui/motion'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

function status(patch: Partial<BackgroundStatus> = {}): BackgroundStatus {
  return { supported: true, keep: true, autostart: 'off', ...patch }
}

function renderAll() {
  return render(
    <QueryClientProvider client={queryClient}><MotionPrefsProvider>
      <ToastProvider>
        <Preferencias />
        <CloseNotice />
      </ToastProvider>
    </MotionPrefsProvider></QueryClientProvider>
  )
}

async function switchOf(name: string) {
  return within(await screen.findByRole('group', { name })).getByRole('switch')
}

beforeEach(() => {
  for (const fn of [background.status, background.setKeep, background.setAutostart, background.hide, background.quit]) fn.mockReset()
  background.status.mockResolvedValue(status())
  background.hide.mockResolvedValue(undefined)
  background.quit.mockResolvedValue(undefined)
  delete (window as unknown as { graoLan?: unknown }).graoLan
})

test('liga "Abrir com o Windows" e mostra o estado que a casca devolve', async () => {
  background.setAutostart.mockResolvedValue(status({ autostart: 'on' }))
  renderAll()
  const toggle = await switchOf('Abrir com o Windows')
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  await userEvent.click(toggle)
  expect(background.setAutostart).toHaveBeenCalledWith(true)
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
})

test('desliga "Continuar em segundo plano ao fechar"', async () => {
  background.setKeep.mockResolvedValue(status({ keep: false }))
  renderAll()
  const toggle = await switchOf('Continuar em segundo plano ao fechar')
  expect(toggle).toHaveAttribute('aria-checked', 'true')
  await userEvent.click(toggle)
  expect(background.setKeep).toHaveBeenCalledWith(false)
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
})

test('uma falha deixa o interruptor como estava e avisa', async () => {
  background.setAutostart.mockRejectedValue(new Error('Algo deu errado.'))
  renderAll()
  const toggle = await switchOf('Abrir com o Windows')
  await userEvent.click(toggle)
  expect(await screen.findByText(/Algo deu errado/)).toBeInTheDocument()
  expect(toggle).toHaveAttribute('aria-checked', 'false')
})

test('desativado no Gerenciador de Tarefas: explica, e o clique só desliga de vez', async () => {
  background.status.mockResolvedValue(status({ autostart: 'blocked' }))
  background.setAutostart.mockResolvedValue(status())
  renderAll()
  expect(await screen.findByText(/Desativado no Gerenciador de Tarefas/)).toBeInTheDocument()
  await userEvent.click(await switchOf('Abrir com o Windows'))
  expect(background.setAutostart).toHaveBeenCalledWith(false)
})

test('sem suporte ou no celular, nada aparece', async () => {
  background.status.mockResolvedValue(status({ supported: false }))
  const first = renderAll()
  await act(async () => {})
  expect(screen.queryByText('Segundo plano')).not.toBeInTheDocument()
  first.unmount()
  background.status.mockClear()
  ;(window as unknown as { graoLan: unknown }).graoLan = { state: 'conectado', subscribe: () => () => {} }
  renderAll()
  await act(async () => {})
  expect(background.status).not.toHaveBeenCalled()
})

test('o aviso da primeira vez: "Entendi" esconde a janela, "Sair agora" encerra', async () => {
  renderAll()
  await screen.findByText('Segundo plano')
  expect(screen.queryByText('O Grão continua aberto')).not.toBeInTheDocument()
  act(() => background.notice?.())
  await userEvent.click(await screen.findByRole('button', { name: 'Entendi' }))
  expect(background.hide).toHaveBeenCalledTimes(1)
  expect(background.quit).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Entendi' })).not.toBeInTheDocument())
  act(() => background.notice?.())
  await userEvent.click(await screen.findByRole('button', { name: 'Sair agora' }))
  expect(background.quit).toHaveBeenCalledTimes(1)
})
