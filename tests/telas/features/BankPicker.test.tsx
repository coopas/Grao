import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>'
const api = vi.hoisted(() => ({
  banks: { available: vi.fn(async (): Promise<string[]> => []), logo: vi.fn(async () => SVG) },
  accounts: { list: vi.fn(async () => []), create: vi.fn(), update: vi.fn() },
  goals: { list: vi.fn(async () => []), set: vi.fn() },
  cards: { list: vi.fn(async () => []), create: vi.fn(), update: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = api
})

import { BankPicker } from '../../../src/renderer/features/banks/BankPicker'
import { AccountForm } from '../../../src/renderer/features/account-form/AccountForm'
import { CardForm } from '../../../src/renderer/features/card-form/CardForm'
import { queryClient } from '../../../src/renderer/queries'
import { ToastProvider } from '../../../src/renderer/ui/Toast'
import { takeSettingsTab } from '../../../src/renderer/features/settings/settingsTab'

function wrap(ui: React.ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  queryClient.clear()
  vi.clearAllMocks()
  api.banks.available.mockResolvedValue(['inter', 'nubank', 'banco-do-brasil'])
  api.accounts.create.mockImplementation(async (i: object) => ({ ok: true, value: { id: 9, archived: false, ...i } }))
})

test('busca por nome ou apelido e escolhe o banco', async () => {
  const onChange = vi.fn()
  wrap(<BankPicker value={null} onChange={onChange} labelledBy="x" />)
  await userEvent.click(await screen.findByRole('button', { name: /Nenhum/ }))
  await userEvent.type(screen.getByRole('combobox'), 'BB')
  expect(screen.getByRole('option', { name: /Banco do Brasil/ })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: /Inter/ })).toBeNull()
  await userEvent.click(screen.getByRole('option', { name: /Banco do Brasil/ }))
  expect(onChange).toHaveBeenCalledWith('banco-do-brasil')
})

test('só os bancos com logo baixado, e "Nenhum" tira o banco', async () => {
  const onChange = vi.fn()
  wrap(<BankPicker value="inter" onChange={onChange} labelledBy="x" />)
  await userEvent.click(await screen.findByRole('button', { name: /Inter/ }))
  expect(screen.queryByRole('option', { name: /Itaú/ })).toBeNull()
  await userEvent.click(screen.getByRole('option', { name: /Nenhum/ }))
  expect(onChange).toHaveBeenCalledWith(null)
})

test('sem logos baixados: o aviso com o atalho para Configurações › Bancos', async () => {
  api.banks.available.mockResolvedValue([])
  wrap(<BankPicker value={null} onChange={() => {}} labelledBy="x" />)
  expect(await screen.findByText(/Baixe os logos em Configurações/)).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Abrir Configurações' }))
  expect(takeSettingsTab()).toBe('bancos')
})

test('conta nova: escolher o banco com o nome vazio preenche o nome, e salvar manda o banco', async () => {
  wrap(<AccountForm onClose={() => {}} />)
  await userEvent.click(screen.getByRole('radio', { name: /Conta corrente/ }))
  await userEvent.click(await screen.findByRole('button', { name: /Banco/ }))
  await userEvent.click(await screen.findByRole('option', { name: /Nubank/ }))
  expect(screen.getByLabelText('Nome')).toHaveValue('Nubank')
  await userEvent.click(screen.getByRole('button', { name: 'Criar conta' }))
  await waitFor(() => expect(api.accounts.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Nubank', bank: 'nubank' })))
})

test('com o nome já digitado, escolher o banco não muda o nome', async () => {
  wrap(<AccountForm onClose={() => {}} />)
  await userEvent.type(screen.getByLabelText('Nome'), 'Salário')
  await userEvent.click(await screen.findByRole('button', { name: /Banco/ }))
  await userEvent.click(await screen.findByRole('option', { name: /Inter/ }))
  expect(screen.getByLabelText('Nome')).toHaveValue('Salário')
})

test('editar uma conta com banco mostra o banco escolhido', async () => {
  const account = { id: 3, name: 'Nu', type: 'corrente' as const, initialBalanceCents: 0, archived: false, bank: 'nubank' }
  wrap(<AccountForm account={account} onClose={() => {}} />)
  expect(await screen.findByRole('button', { name: /Nubank/ })).toBeInTheDocument()
})

test('cartão: o logo do banco vira a imagem (bancos/<id>), e as cinco imagens saem de selecionadas', async () => {
  api.cards.create.mockImplementation(async (i: object) => ({ ok: true, value: { id: 5, ...i } }))
  wrap(<CardForm onClose={() => {}} />)
  await userEvent.type(screen.getByLabelText('Nome'), 'Roxinho')
  await userEvent.type(screen.getByRole('textbox', { name: /Fecha no dia/ }), '10')
  await userEvent.type(screen.getByRole('textbox', { name: /Vence no dia/ }), '20')
  await userEvent.click(await screen.findByRole('button', { name: /logo do banco/ }))
  await userEvent.click(await screen.findByRole('option', { name: /Nubank/ }))
  expect(screen.getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true')).toHaveLength(0)
  await userEvent.click(screen.getByRole('button', { name: 'Criar cartão' }))
  await waitFor(() => expect(api.cards.create).toHaveBeenCalledWith(expect.objectContaining({ artKey: 'bancos/nubank' })))
})

test('editar uma conta cujo banco saiu da lista: renomear não reenvia o banco (não trava com "banco")', async () => {
  api.accounts.update.mockImplementation(async (_id: number, p: object) => ({ ok: true, value: { id: 3, ...p } }))
  const account = { id: 3, name: 'Antiga', type: 'corrente' as const, initialBalanceCents: 0, archived: false, bank: 'sumiu' }
  wrap(<AccountForm account={account} onClose={() => {}} />)
  const name = screen.getByLabelText('Nome')
  await userEvent.clear(name)
  await userEvent.type(name, 'Renomeada')
  await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.accounts.update).toHaveBeenCalled())
  expect(api.accounts.update.mock.calls[0][1]).not.toHaveProperty('bank')
})
