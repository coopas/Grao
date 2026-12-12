import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { GraoApi, RepairFinding } from '../../../src/shared/api'

// Configurações › Preferências › "Verificar dados": verifica, lista o que achou, corrige os itens marcados e
// oferece "Desfazer" quando apagou lançamentos.
vi.setConfig({ testTimeout: 30_000 })

const api = vi.hoisted(() => ({ check: vi.fn(), apply: vi.fn(), undo: vi.fn() }))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {
    settings: { get: () => Promise.resolve(null), set: () => Promise.resolve() }
  }
})

import { queryClient } from '../../../src/renderer/queries'
import { VerificarDados } from '../../../src/renderer/features/settings/VerificarDados'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

;(window as unknown as { grao: Partial<GraoApi> }).grao.repair = api as unknown as GraoApi['repair']

const sobras: RepairFinding = {
  key: 'sobras-de-contas-fixas',
  items: [
    { id: 11, label: 'Academia', kind: 'despesa', date: '2026-11-05', amountCents: 9_990 },
    { id: 12, label: 'Academia', kind: 'despesa', date: '2026-10-05', amountCents: 9_990 }
  ]
}
const removed = [{ id: 11, description: 'Academia' }]

function renderIt() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <VerificarDados />
      </ToastProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  api.check.mockReset()
  api.apply.mockReset()
  api.undo.mockReset().mockResolvedValue({ ok: true, value: removed })
})

test('sem nada a corrigir, diz que está tudo certo', async () => {
  api.check.mockResolvedValue({ ok: true, value: [] })
  renderIt()
  await userEvent.click(screen.getByRole('button', { name: 'Verificar agora' }))
  expect(await screen.findByText('Tudo certo: nada a corrigir.')).toBeInTheDocument()
  expect(api.apply).not.toHaveBeenCalled()
})

test('corrige só os itens marcados e o Desfazer põe de volta o que apagou', async () => {
  api.check.mockResolvedValue({ ok: true, value: [sobras] })
  api.apply.mockResolvedValue({ ok: true, value: { fixed: [{ key: 'sobras-de-contas-fixas', count: 1 }], removed } })
  renderIt()
  await userEvent.click(screen.getByRole('button', { name: 'Verificar agora' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('Lançamentos de contas fixas excluídas')).toBeInTheDocument()
  const boxes = within(dialog).getAllByRole('checkbox')
  expect(boxes).toHaveLength(2)
  await userEvent.click(boxes[1])
  await userEvent.click(within(dialog).getByRole('button', { name: 'Corrigir 1 item' }))
  expect(api.apply).toHaveBeenCalledWith([{ key: 'sobras-de-contas-fixas', ids: [11] }])
  expect(await screen.findByText('1 correção aplicada')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.undo).toHaveBeenCalledWith(removed))
})
