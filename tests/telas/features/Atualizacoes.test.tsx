import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, expect, test, vi } from 'vitest'
import type { UpdateStatus } from '@shared/api'

// A atualização automática na tela: Configurações › Preferências › Atualizações e o aviso no canto. O `window.grao`
// de mentira tem o grupo `update` (como a ponte do PC); o aviso da casca é o `onChange` guardado aqui.
const update = vi.hoisted(() => {
  const state = {
    listener: null as ((status: unknown) => void) | null,
    status: vi.fn(),
    check: vi.fn(),
    install: vi.fn(),
    setAuto: vi.fn(),
    openPage: vi.fn()
  }
  ;(window as unknown as { grao: unknown }).grao = {
    settings: { get: () => Promise.resolve(null), set: () => Promise.resolve() },
    update: {
      status: state.status,
      check: state.check,
      install: state.install,
      setAuto: state.setAuto,
      openPage: state.openPage,
      onChange: (listener: (status: unknown) => void) => {
        state.listener = listener
        return () => {}
      }
    }
  }
  return state
})

import { Preferencias } from '../../../src/renderer/features/settings/Preferencias'
import { UpdateBanner } from '../../../src/renderer/features/update/UpdateBanner'
import { resetUpdateStore } from '../../../src/renderer/features/update/updateStore'
import { bannerFor, updateText } from '../../../src/renderer/features/update/updateText'
import { queryClient } from '../../../src/renderer/queries'
import { MotionPrefsProvider } from '../../../src/renderer/ui/motion'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

function status(patch: Partial<UpdateStatus> = {}): UpdateStatus {
  return { current: '0.5.0', mode: 'install', auto: true, state: 'idle', version: null, checkedAt: null, ...patch }
}

function renderAll() {
  return render(
    <QueryClientProvider client={queryClient}><MotionPrefsProvider>
      <ToastProvider>
        <Preferencias />
        <UpdateBanner />
      </ToastProvider>
    </MotionPrefsProvider></QueryClientProvider>
  )
}

/** A casca avisa que o estado mudou. */
function notify(next: UpdateStatus) {
  act(() => update.listener?.(next))
}

beforeEach(() => {
  resetUpdateStore()
  update.listener = null
  for (const fn of [update.status, update.check, update.install, update.setAuto, update.openPage]) fn.mockReset()
  update.status.mockResolvedValue(status())
  delete (window as unknown as { graoLan?: unknown }).graoLan
})

test('Preferências mostra a versão, o estado e o interruptor ligado', async () => {
  renderAll()
  expect(await screen.findByText('Grão 0.5.0')).toBeInTheDocument()
  expect(screen.getByText('Procura sozinho ao abrir o app e a cada 6 horas.')).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: 'Ligado' })).toHaveAttribute('aria-checked', 'true')
  // Sem versão nova, nada no canto.
  expect(screen.queryByRole('status', { name: 'Atualização do Grão' })).not.toBeInTheDocument()
})

test('o interruptor desliga a procura sozinha', async () => {
  update.setAuto.mockResolvedValue(status({ auto: false }))
  renderAll()
  await userEvent.click(await screen.findByRole('switch', { name: 'Ligado' }))
  expect(update.setAuto).toHaveBeenCalledWith(false)
  expect(await screen.findByRole('switch', { name: 'Desligado' })).toHaveAttribute('aria-checked', 'false')
  expect(screen.getByText('A procura automática está desligada.')).toBeInTheDocument()
})

test('"Procurar atualizações agora" procura e o resultado chega pelo aviso', async () => {
  update.check.mockResolvedValue(status({ state: 'checking' }))
  renderAll()
  await userEvent.click(await screen.findByRole('button', { name: 'Procurar atualizações agora' }))
  expect(update.check).toHaveBeenCalledTimes(1)
  expect(await screen.findByText('Procurando uma versão nova…')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Procurar atualizações agora' })).toBeDisabled()
  notify(status({ state: 'up-to-date', checkedAt: 1 }))
  expect(screen.getByText('Você está com a versão mais nova.')).toBeInTheDocument()
  notify(status({ state: 'error', checkedAt: 2 }))
  expect(screen.getByText(/Não deu para procurar agora/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Procurar atualizações agora' })).toBeEnabled()
})

test('baixada: o aviso no canto oferece reiniciar agora', async () => {
  update.install.mockReturnValue(new Promise(() => {})) // o app fecha antes de responder
  renderAll()
  await screen.findByText('Grão 0.5.0')
  notify(status({ state: 'downloading', version: '0.6.0' }))
  expect(screen.getByText('Baixando o Grão 0.6.0…')).toBeInTheDocument()
  expect(screen.queryByRole('status', { name: 'Atualização do Grão' })).not.toBeInTheDocument()
  notify(status({ state: 'ready', version: '0.6.0' }))
  const banner = screen.getByRole('status', { name: 'Atualização do Grão' })
  expect(banner).toHaveTextContent('Grão 0.6.0 pronto para instalar')
  await userEvent.click(within(banner).getByRole('button', { name: 'Reiniciar agora' }))
  expect(update.install).toHaveBeenCalledTimes(1)
  expect(within(banner).getByRole('button', { name: 'Reiniciando…' })).toBeDisabled()
})

test('"Depois" tira o aviso e conta que instala ao sair', async () => {
  renderAll()
  await screen.findByText('Grão 0.5.0')
  notify(status({ state: 'ready', version: '0.6.0' }))
  const banner = screen.getByRole('status', { name: 'Atualização do Grão' })
  await userEvent.click(within(banner).getByRole('button', { name: 'Depois' }))
  expect(screen.queryByRole('status', { name: 'Atualização do Grão' })).not.toBeInTheDocument()
  expect(await screen.findByText('O Grão 0.6.0 vai ser instalado quando você sair do Grão.')).toBeInTheDocument()
  // Em Configurações continua dando para reiniciar.
  expect(screen.getByText(/O Grão 0.6.0 está pronto/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Reiniciar agora' })).toBeInTheDocument()
  // Uma versão mais nova avisa de novo.
  notify(status({ state: 'ready', version: '0.6.1' }))
  expect(screen.getByRole('status', { name: 'Atualização do Grão' })).toHaveTextContent('Grão 0.6.1 pronto para instalar')
})

test('reiniciar que falha avisa com a frase genérica', async () => {
  update.install.mockRejectedValue(new Error('Algo deu errado.'))
  renderAll()
  await screen.findByText('Grão 0.5.0')
  notify(status({ state: 'ready', version: '0.6.0' }))
  const banner = screen.getByRole('status', { name: 'Atualização do Grão' })
  await userEvent.click(within(banner).getByRole('button', { name: 'Reiniciar agora' }))
  await waitFor(() => expect(within(banner).getByRole('button', { name: 'Reiniciar agora' })).toBeEnabled())
})

test('o portátil só avisa e abre a página para baixar', async () => {
  update.status.mockResolvedValue(status({ mode: 'notify' }))
  update.openPage.mockResolvedValue(undefined)
  renderAll()
  expect(await screen.findByText(/A versão portátil não se atualiza sozinha/)).toBeInTheDocument()
  notify(status({ mode: 'notify', state: 'available', version: '0.6.0' }))
  const banner = screen.getByRole('status', { name: 'Atualização do Grão' })
  expect(banner).toHaveTextContent('Grão 0.6.0 disponível')
  expect(within(banner).queryByRole('button', { name: 'Reiniciar agora' })).not.toBeInTheDocument()
  await userEvent.click(within(banner).getByRole('button', { name: 'Baixar' }))
  expect(update.openPage).toHaveBeenCalledTimes(1)
  expect(update.install).not.toHaveBeenCalled()
  expect(screen.getByText(/O Grão 0.6.0 está disponível. Esta é a versão portátil/)).toBeInTheDocument()
})

test('o app de desenvolvimento não procura: sem botão ativo e sem interruptor', async () => {
  update.status.mockResolvedValue(status({ mode: 'off' }))
  renderAll()
  expect(await screen.findByText('Esta é uma versão de desenvolvimento: ela não procura atualizações.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Procurar atualizações agora' })).toBeDisabled()
  expect(screen.queryByText('Atualizar automaticamente')).not.toBeInTheDocument()
})

test('no celular não há nada de atualização, mesmo com o grupo na ponte', async () => {
  ;(window as unknown as { graoLan: unknown }).graoLan = { state: 'conectado', subscribe: () => () => {} }
  renderAll()
  expect(await screen.findByText('Aparência')).toBeInTheDocument()
  await act(async () => {})
  expect(screen.queryByText('Atualizações')).not.toBeInTheDocument()
  expect(update.status).not.toHaveBeenCalled()
  notify(status({ state: 'ready', version: '0.6.0' }))
  expect(screen.queryByRole('status', { name: 'Atualização do Grão' })).not.toBeInTheDocument()
})

test('as frases e o aviso de cada estado', () => {
  expect(bannerFor(null)).toBeNull()
  expect(bannerFor(status({ state: 'ready', version: '0.6.0' }))).toEqual({ kind: 'ready', version: '0.6.0' })
  expect(bannerFor(status({ mode: 'notify', state: 'available', version: '0.6.0' }))).toEqual({ kind: 'available', version: '0.6.0' })
  // O instalado nunca mostra "disponível" (ele baixa); o portátil nunca mostra "pronto".
  expect(bannerFor(status({ state: 'available', version: '0.6.0' }))).toBeNull()
  expect(bannerFor(status({ mode: 'notify', state: 'ready', version: '0.6.0' }))).toBeNull()
  expect(bannerFor(status({ state: 'downloading', version: '0.6.0' }))).toBeNull()
  expect(updateText(status({ state: 'ready', version: '0.6.0' }))).toBe(
    'O Grão 0.6.0 está pronto. Ele é instalado quando você reiniciar ou sair do Grão.'
  )
})
