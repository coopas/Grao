import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'

vi.setConfig({ testTimeout: 30_000 })

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn() },
  goals: { list: vi.fn(), set: vi.fn(), yields: vi.fn(async () => []), launchYield: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = api
})

import { queryClient } from '../../../src/renderer/queries'
import { Metas } from '../../../src/renderer/screens/Metas'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

const conta = { id: 1, name: 'Conta', type: 'corrente', initialBalanceCents: 0, archived: false, balanceCents: 300_000 }
const caixinha = { id: 2, name: 'Viagem', type: 'poupanca', initialBalanceCents: 0, archived: false, balanceCents: 250_000 }
const plan = { accountId: 2, goalCents: 1_000_000, goalDate: '2027-06-30', goalArt: 'metas/viagem', yieldBp: 100, reserve: null }

function renderMetas() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Metas />
      </ToastProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 11, 12))
  queryClient.clear()
  api.accounts.list.mockReset().mockResolvedValue([conta, caixinha])
  api.goals.list.mockReset().mockResolvedValue([])
  api.goals.set.mockReset().mockResolvedValue({ ok: true, value: plan })
  api.goals.launchYield.mockReset()
})

test('sem metas: o vazio com a arte e "Nova meta"', async () => {
  renderMetas()
  expect(await screen.findByText('Nenhuma meta ainda')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Nova meta' })).toBeInTheDocument()
})

test('a meta: saldo, o que falta, quanto guardar por mês até a data e o rendimento estimado', async () => {
  api.goals.list.mockResolvedValue([plan])
  renderMetas()
  const card = (await screen.findByRole('heading', { name: 'Viagem' })).closest('section')!
  expect(within(card).getByText('Faltam R$ 7.500,00')).toBeInTheDocument()
  expect(within(card).getByText('de R$ 10.000,00 · 25%')).toBeInTheDocument()
  expect(within(card).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25')
  expect(within(card).getByText(/guarde R\$ 1\.250,00 por mês \(6 meses\)/)).toBeInTheDocument()
  expect(within(card).getByText(/Rende 1% ao mês: cerca de R\$ 25,00/)).toBeInTheDocument()
  expect(screen.getByText('Guardado nas metas: R$ 2.500,00')).toBeInTheDocument()
})

test('criar a meta manda o valor, a data, a ilustração e o rendimento em centésimos de ponto', async () => {
  renderMetas()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova meta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Nova meta' })
  await userEvent.click(within(drawer).getByRole('button', { name: /Conta \(ou caixinha\)/ }))
  await userEvent.click(await screen.findByRole('option', { name: /Viagem/ }))
  await userEvent.type(within(drawer).getByLabelText('Quanto quer juntar'), '10.000,00')
  await userEvent.click(within(drawer).getByRole('radio', { name: 'Casa' }))
  await userEvent.type(within(drawer).getByLabelText(/Rende ao mês/), '0,85')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar meta' }))
  expect(api.goals.set).toHaveBeenCalledWith(2, { goalCents: 1_000_000, goalDate: null, goalArt: 'metas/casa', yieldBp: 85 })
})

test('rendimento inválido fica no campo e não grava', async () => {
  renderMetas()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova meta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Nova meta' })
  await userEvent.click(within(drawer).getByRole('button', { name: /Conta \(ou caixinha\)/ }))
  await userEvent.click(await screen.findByRole('option', { name: /Viagem/ }))
  await userEvent.type(within(drawer).getByLabelText(/Rende ao mês/), '12')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar meta' }))
  expect(await within(drawer).findByText('De 0,01% a 10% ao mês, até duas casas')).toBeInTheDocument()
  expect(api.goals.set).not.toHaveBeenCalled()
})

test('lançar o rendimento do mês de hoje; já lançado, a frase do backend', async () => {
  api.goals.list.mockResolvedValue([plan])
  api.goals.launchYield.mockResolvedValueOnce({ ok: true, value: { id: 9, amountCents: 2_500 } })
  api.goals.launchYield.mockResolvedValueOnce({ ok: false, error: 'O rendimento de dezembro desta conta já foi lançado (R$ 25,00 em 11/12). Para lançar de novo, apague esse lançamento.', codes: ['rendimento-lancado'] })
  renderMetas()
  await userEvent.click(await screen.findByRole('button', { name: 'Lançar rendimento do mês' }))
  expect(api.goals.launchYield).toHaveBeenCalledWith(2, '2026-12')
  expect(await screen.findByText('Rendimento de dezembro lançado em Viagem: R$ 25,00')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Lançar rendimento do mês' }))
  expect(await screen.findByText(/já foi lançado/)).toBeInTheDocument()
})

test('tirar a meta pergunta antes e limpa só a meta e o rendimento', async () => {
  api.goals.list.mockResolvedValue([plan])
  renderMetas()
  await userEvent.click(await screen.findByRole('button', { name: 'Tirar a meta de Viagem' }))
  const modal = await screen.findByRole('dialog', { name: 'Tirar a meta?' })
  await userEvent.click(within(modal).getByRole('button', { name: 'Tirar a meta' }))
  expect(api.goals.set).toHaveBeenCalledWith(2, { goalCents: null, goalDate: null, goalArt: null, yieldBp: null })
})
