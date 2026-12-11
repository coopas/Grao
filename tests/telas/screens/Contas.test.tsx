import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { GraoApi } from '../../../src/shared/api'

// Tela inteira com userEvent: sozinha cabe nos 5 s padrão, mas com a máquina carregada alguns testes passaram
// deles; o limite deste arquivo é 30 s (o padrão global continua 5 s).
vi.setConfig({ testTimeout: 30_000 })

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn(), create: vi.fn(), update: vi.fn() },
  goals: { list: vi.fn(), set: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { queryClient } from '../../../src/renderer/queries'
import { Contas } from '../../../src/renderer/screens/Contas'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

;(window as unknown as { grao: Partial<GraoApi> }).grao.accounts = api.accounts as unknown as GraoApi['accounts']
;(window as unknown as { grao: Partial<GraoApi> }).grao.goals = api.goals as unknown as GraoApi['goals']

const nubank = { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 100000, archived: false, balanceCents: 100000 }
const carteira = { id: 2, name: 'Carteira', type: 'dinheiro', initialBalanceCents: 5000, archived: true, balanceCents: 5000 }

function renderContas() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Contas />
      </ToastProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  queryClient.clear()
  api.accounts.list.mockReset().mockResolvedValue([])
  api.accounts.create.mockReset()
  api.accounts.update.mockReset()
  api.goals.list.mockReset().mockResolvedValue([])
  api.goals.set.mockReset()
})

test('sem contas mostra o estado vazio com o botão de criar', async () => {
  renderContas()
  expect(await screen.findByText('Nenhuma conta cadastrada')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Nova conta' })).toBeInTheDocument()
})

test('criar conta envia os centavos e o sinal escolhidos', async () => {
  api.accounts.create.mockResolvedValue({ ok: true, value: { ...nubank } })
  renderContas()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova conta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Nova conta' })

  await userEvent.type(within(drawer).getByLabelText('Nome'), '  Nubank ')
  await userEvent.click(within(drawer).getByRole('radio', { name: /Conta corrente/ }))
  await userEvent.type(within(drawer).getByLabelText('Saldo inicial'), '1.000,00')
  await userEvent.click(within(drawer).getByRole('switch', { name: 'Saldo negativo' }))
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta' }))

  expect(api.accounts.create).toHaveBeenCalledWith({ name: 'Nubank', type: 'corrente', initialBalanceCents: -100000 })
})

test('saldo vazio vira R$ 0,00 positivo', async () => {
  api.accounts.create.mockResolvedValue({ ok: true, value: { ...nubank } })
  renderContas()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova conta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Nova conta' })
  await userEvent.type(within(drawer).getByLabelText('Nome'), 'Caixa')
  await userEvent.click(within(drawer).getByRole('radio', { name: /Dinheiro/ }))
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta' }))
  expect(api.accounts.create).toHaveBeenCalledWith({ name: 'Caixa', type: 'dinheiro', initialBalanceCents: 0 })
})

test('falha de validação mostra a mensagem no campo e mantém a gaveta aberta', async () => {
  api.accounts.create.mockResolvedValue({ ok: false, error: 'Dados inválidos', codes: ['nome', 'tipo'] })
  renderContas()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova conta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Nova conta' })
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta' }))

  expect(await within(drawer).findByText('Dê um nome à conta (até 60 caracteres)')).toBeInTheDocument()
  expect(within(drawer).getByText('Escolha um tipo')).toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: 'Nova conta' })).toBeInTheDocument()
})

test('contas arquivadas ficam na seção recolhida "Arquivadas"', async () => {
  api.accounts.list.mockResolvedValue([nubank, carteira])
  renderContas()
  expect(await screen.findByText('Nubank')).toBeInTheDocument()
  expect(screen.queryByText('Carteira')).not.toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: /Arquivadas \(1\)/ }))
  expect(await screen.findByText('Carteira')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Desarquivar/ })).toBeInTheDocument()
})

test('arquivar pede confirmação antes de gravar', async () => {
  api.accounts.list.mockResolvedValue([nubank])
  api.accounts.update.mockResolvedValue({ ok: true, value: { ...nubank, archived: true } })
  renderContas()
  await userEvent.click(await screen.findByRole('button', { name: 'Arquivar Nubank' }))
  expect(api.accounts.update).not.toHaveBeenCalled()
  const modal = await screen.findByRole('dialog', { name: 'Arquivar conta?' })
  await userEvent.click(within(modal).getByRole('button', { name: 'Arquivar' }))
  expect(api.accounts.update).toHaveBeenCalledWith(1, { archived: true })
})

test('falha da ponte ao criar mostra o aviso e mantém a gaveta aberta', async () => {
  api.accounts.create.mockRejectedValue(new Error('ponte caiu'))
  renderContas()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova conta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Nova conta' })
  await userEvent.type(within(drawer).getByLabelText('Nome'), 'Caixa')
  await userEvent.click(within(drawer).getByRole('radio', { name: /Dinheiro/ }))
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta' }))

  expect(await screen.findByText('Algo deu errado. Nada foi alterado.')).toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: 'Nova conta' })).toBeInTheDocument()
  expect(within(drawer).getByRole('button', { name: 'Criar conta' })).toBeEnabled()
})

test('falha da ponte ao arquivar mostra o aviso', async () => {
  api.accounts.list.mockResolvedValue([nubank])
  api.accounts.update.mockRejectedValue(new Error('ponte caiu'))
  renderContas()
  await userEvent.click(await screen.findByRole('button', { name: 'Arquivar Nubank' }))
  const modal = await screen.findByRole('dialog', { name: 'Arquivar conta?' })
  await userEvent.click(within(modal).getByRole('button', { name: 'Arquivar' }))
  expect(await screen.findByText('Algo deu errado. Nada foi alterado.')).toBeInTheDocument()
})

test.each(['-500', '1.000,5a', '12,345'])('saldo inicial ilegível (%s) mostra "Valor inválido" e não grava', async (typed) => {
  api.accounts.create.mockResolvedValue({ ok: true, value: { ...nubank } })
  renderContas()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova conta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Nova conta' })
  await userEvent.type(within(drawer).getByLabelText('Nome'), 'Caixa')
  await userEvent.click(within(drawer).getByRole('radio', { name: /Dinheiro/ }))
  await userEvent.type(within(drawer).getByLabelText('Saldo inicial'), typed)
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta' }))

  expect(await within(drawer).findByText('Valor inválido')).toBeInTheDocument()
  expect(api.accounts.create).not.toHaveBeenCalled()
})

test('editar conta com saldo ilegível não zera o saldo inicial', async () => {
  api.accounts.list.mockResolvedValue([nubank])
  renderContas()
  await userEvent.click(await screen.findByRole('button', { name: 'Editar Nubank' }))
  const drawer = await screen.findByRole('dialog', { name: 'Editar conta' })
  const field = within(drawer).getByLabelText('Saldo inicial')
  await userEvent.clear(field)
  await userEvent.type(field, '1.23,45')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Salvar' }))

  expect(await within(drawer).findByText('Valor inválido')).toBeInTheDocument()
  expect(api.accounts.update).not.toHaveBeenCalled()
})

test('sem tipo escolhido o erro aparece no campo, sem chamar a ponte', async () => {
  renderContas()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova conta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Nova conta' })
  await userEvent.type(within(drawer).getByLabelText('Nome'), 'Caixa')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta' }))

  expect(await within(drawer).findByText('Escolha um tipo')).toBeInTheDocument()
  expect(screen.queryByText(/Dados inválidos/)).not.toBeInTheDocument()
  expect(api.accounts.create).not.toHaveBeenCalled()
})

test('com todas as contas arquivadas, "Nova conta" continua no cabeçalho', async () => {
  api.accounts.list.mockResolvedValue([carteira])
  renderContas()
  expect(await screen.findByText('Todas as contas estão arquivadas.')).toBeInTheDocument()
  const header = screen.getByRole('heading', { name: 'Contas' }).closest('header') as HTMLElement
  await userEvent.click(within(header).getByRole('button', { name: 'Nova conta' }))
  expect(await screen.findByRole('dialog', { name: 'Nova conta' })).toBeInTheDocument()
})

test('as ações da gaveta ficam no rodapé fixo, fora do corpo que rola', async () => {
  renderContas()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova conta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Nova conta' })
  const submit = within(drawer).getByRole('button', { name: 'Criar conta' })
  expect(submit.closest('[data-dialog-footer]')).not.toBeNull()
  expect(submit.closest('[data-dialog-body]')).toBeNull()
})

test('falha no envio leva o foco ao primeiro campo inválido', async () => {
  renderContas()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova conta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Nova conta' })
  await userEvent.type(within(drawer).getByLabelText('Nome'), 'Caixa')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta' }))
  await waitFor(() => expect(within(drawer).getAllByRole('radio')[0]).toHaveFocus())
})

test('dinheiro guardado: ligar ao criar grava a marca no plano da conta nova', async () => {
  api.accounts.create.mockResolvedValue({ ok: true, value: { ...nubank, id: 7, name: 'Caixinha', type: 'poupanca' } })
  api.goals.set.mockResolvedValue({ ok: true, value: { accountId: 7, goalCents: null, goalDate: null, goalArt: null, yieldBp: null, reserve: null, saved: true } })
  renderContas()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova conta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Nova conta' })
  await userEvent.type(within(drawer).getByLabelText('Nome'), 'Caixinha')
  await userEvent.click(within(drawer).getByRole('radio', { name: /Poupança/ }))
  const toggle = within(drawer).getByRole('switch', { name: 'Dinheiro guardado (caixinha)' })
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  await userEvent.click(toggle)
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta' }))
  await waitFor(() => expect(api.goals.set).toHaveBeenCalledWith(7, { saved: true }))
})

test('dinheiro guardado: a conta marcada diz que fica fora do saldo total; sem mexer, criar não grava plano', async () => {
  api.accounts.list.mockResolvedValue([{ ...nubank }])
  api.goals.list.mockResolvedValue([{ accountId: 1, goalCents: null, goalDate: null, goalArt: null, yieldBp: null, reserve: null, saved: true }])
  renderContas()
  expect(await screen.findByText(/guardado, fora do saldo total/)).toBeInTheDocument()
  api.accounts.create.mockResolvedValue({ ok: true, value: { ...nubank, id: 8, name: 'Caixa' } })
  await userEvent.click(screen.getByRole('button', { name: 'Nova conta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Nova conta' })
  await userEvent.type(within(drawer).getByLabelText('Nome'), 'Caixa')
  await userEvent.click(within(drawer).getByRole('radio', { name: /Dinheiro/ }))
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta' }))
  await waitFor(() => expect(api.accounts.create).toHaveBeenCalled())
  expect(api.goals.set).not.toHaveBeenCalled()
})
