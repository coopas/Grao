import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { GraoApi } from '../../../src/shared/api'

const api = vi.hoisted(() => ({
  categories: { list: vi.fn(async () => []) },
  tags: { list: vi.fn(), listWithUsage: vi.fn(), rename: vi.fn(), remove: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { queryClient } from '../../../src/renderer/queries'
import { Configuracoes } from '../../../src/renderer/screens/Configuracoes'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

Object.assign((window as unknown as { grao: Partial<GraoApi> }).grao, api)

function renderTab() {
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Configuracoes />
      </ToastProvider>
    </QueryClientProvider>
  )
  return userEvent.click(screen.getByRole('radio', { name: 'Etiquetas' }))
}

beforeEach(() => {
  queryClient.clear()
  api.tags.listWithUsage.mockReset().mockResolvedValue([
    { name: 'casa', count: 3 },
    { name: 'viagem', count: 1 }
  ])
  api.tags.rename.mockReset().mockResolvedValue({ ok: true, value: { merged: false } })
  api.tags.remove.mockReset().mockResolvedValue({ ok: true, value: { count: 3 } })
})

test('a aba Etiquetas lista cada etiqueta com quantos lançamentos tem', async () => {
  await renderTab()
  expect(await screen.findByText('casa')).toBeInTheDocument()
  expect(screen.getByText('3 lançamentos')).toBeInTheDocument()
  expect(screen.getByText('1 lançamento')).toBeInTheDocument()
})

test('sem etiquetas, explica de onde elas vêm', async () => {
  api.tags.listWithUsage.mockResolvedValue([])
  await renderTab()
  expect(await screen.findByText(/Nenhuma etiqueta em uso/)).toBeInTheDocument()
})

test('renomear grava o novo nome', async () => {
  await renderTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Renomear casa' }))
  const modal = await screen.findByRole('dialog', { name: 'Renomear etiqueta' })
  const input = within(modal).getByLabelText('Nome')
  await userEvent.clear(input)
  await userEvent.type(input, 'Lar{Enter}')
  await waitFor(() => expect(api.tags.rename).toHaveBeenCalledWith('casa', 'Lar'))
  expect(await screen.findByText('Etiqueta renomeada')).toBeInTheDocument()
})

test('renomear para o nome de outra etiqueta pede confirmação e então junta', async () => {
  api.tags.rename.mockResolvedValue({ ok: true, value: { merged: true } })
  await renderTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Renomear casa' }))
  const modal = await screen.findByRole('dialog', { name: 'Renomear etiqueta' })
  const input = within(modal).getByLabelText('Nome')
  await userEvent.clear(input)
  await userEvent.type(input, 'VIAGEM{Enter}')
  expect(api.tags.rename).not.toHaveBeenCalled()
  const merge = await screen.findByRole('dialog', { name: 'Juntar etiquetas?' })
  expect(merge).toHaveTextContent('“casa” (3 lançamentos) passa a ser “viagem” (1 lançamento)')
  await userEvent.click(within(merge).getByRole('button', { name: 'Juntar' }))
  await waitFor(() => expect(api.tags.rename).toHaveBeenCalledWith('casa', 'VIAGEM', true))
  expect(await screen.findByText('Etiquetas juntadas')).toBeInTheDocument()
})

test('nome vazio ou longo demais mostra o erro no campo', async () => {
  await renderTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Renomear casa' }))
  const modal = await screen.findByRole('dialog', { name: 'Renomear etiqueta' })
  await userEvent.clear(within(modal).getByLabelText('Nome'))
  await userEvent.click(within(modal).getByRole('button', { name: 'Salvar' }))
  expect(await within(modal).findByText('Dê um nome à etiqueta (até 40 caracteres)')).toBeInTheDocument()
  expect(api.tags.rename).not.toHaveBeenCalled()
})

test('excluir confirma dizendo quantos lançamentos perdem a etiqueta', async () => {
  await renderTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir casa' }))
  const modal = await screen.findByRole('dialog', { name: 'Excluir etiqueta?' })
  expect(modal).toHaveTextContent('“casa” sai de 3 lançamentos')
  expect(api.tags.remove).not.toHaveBeenCalled()
  await userEvent.click(within(modal).getByRole('button', { name: 'Excluir' }))
  await waitFor(() => expect(api.tags.remove).toHaveBeenCalledWith('casa'))
  expect(await screen.findByText('“casa” foi excluída')).toBeInTheDocument()
})
