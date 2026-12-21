import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({
  banks: {
    available: vi.fn(async (): Promise<string[]> => []),
    logo: vi.fn(async () => null),
    download: vi.fn(),
    remove: vi.fn(async () => undefined)
  }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = api
})

import { Bancos } from '../../../src/renderer/features/settings/Bancos'
import { queryClient } from '../../../src/renderer/queries'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

function wrap() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Bancos />
      </ToastProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  queryClient.clear()
  vi.clearAllMocks()
  api.banks.available.mockResolvedValue([])
})

test('sem logos: explica de onde vêm e oferece baixar', async () => {
  wrap()
  expect(await screen.findByText(/Bancos-em-SVG/)).toBeInTheDocument()
  expect(screen.getByText(/não vão para o backup/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Baixar logos' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Apagar logos' })).toBeNull()
})

test('baixar: "Baixando…" desabilitado e, no fim, quantos vieram e quantos falharam', async () => {
  let finish: (v: unknown) => void = () => {}
  api.banks.download.mockImplementation(() => new Promise((r) => (finish = r)))
  wrap()
  await userEvent.click(await screen.findByRole('button', { name: 'Baixar logos' }))
  expect(screen.getByRole('button', { name: 'Baixando…' })).toBeDisabled()
  api.banks.available.mockResolvedValue(['nubank'])
  finish({ saved: 81, failed: ['a', 'b', 'c', 'd'] })
  expect(await screen.findByText('81 de 85 baixados. 4 falharam; tente de novo.')).toBeInTheDocument()
  expect(api.banks.available).toHaveBeenCalledTimes(2)
})

test('tudo baixado: diz quantos e, com logos, oferece baixar de novo e apagar (com confirmação)', async () => {
  api.banks.download.mockResolvedValue({ saved: 85, failed: [] })
  api.banks.available.mockResolvedValue(['nubank', 'inter'])
  wrap()
  expect(await screen.findByText(/2 de 85 bancos com logo neste computador/)).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Baixar de novo' }))
  expect(await screen.findByText('Os 85 logos foram baixados.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Apagar logos' }))
  expect(api.banks.remove).not.toHaveBeenCalled()
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Apagar' }))
  await waitFor(() => expect(api.banks.remove).toHaveBeenCalledTimes(1))
})

test('falha ao baixar: aviso genérico, nada muda', async () => {
  api.banks.download.mockRejectedValue(new Error('x'))
  wrap()
  await userEvent.click(await screen.findByRole('button', { name: 'Baixar logos' }))
  expect(await screen.findByText(/Não deu para baixar os logos/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Baixar logos' })).toBeEnabled()
})
