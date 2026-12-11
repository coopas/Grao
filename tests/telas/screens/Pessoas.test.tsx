import { beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'

vi.setConfig({ testTimeout: 30_000 })

const api = vi.hoisted(() => ({
  people: { list: vi.fn(), summary: vi.fn(), create: vi.fn(), rename: vi.fn(), usage: vi.fn(), remove: vi.fn() },
  accounts: { list: vi.fn(async () => []) },
  categories: { list: vi.fn(async () => []) },
  cards: { list: vi.fn(async () => []) },
  transactions: { list: vi.fn(), remove: vi.fn(), restore: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = api
})

import { queryClient } from '../../../src/renderer/queries'
import { owedWords, Pessoas, refundCategory } from '../../../src/renderer/screens/Pessoas'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

const ana = { personId: 1, name: 'Ana', monthCents: 12000, owedCents: 15000, laterCents: 20000, totalCents: 35000, paidMonthCents: 0 }
const bia = { personId: 2, name: 'Bia', monthCents: 0, owedCents: -500, laterCents: 0, totalCents: -500, paidMonthCents: 3000 }

function renderPessoas() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Pessoas />
      </ToastProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 8, 12))
  queryClient.clear()
  api.people.summary.mockReset().mockResolvedValue([])
  api.people.list.mockReset().mockResolvedValue([])
  api.people.create.mockReset()
  api.people.usage.mockReset()
  api.people.remove.mockReset()
  api.transactions.list.mockReset().mockResolvedValue({ rows: [], total: 0 })
})

test('sem ninguém, o vazio convida a cadastrar; o nome vai aparado', async () => {
  api.people.create.mockResolvedValue({ ok: true, value: { id: 1, name: 'Ana' } })
  renderPessoas()
  expect(await screen.findByText('Ninguém cadastrado')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Nova pessoa' }))
  const modal = await screen.findByRole('dialog', { name: 'Nova pessoa' })
  await userEvent.type(within(modal).getByLabelText('Nome'), '  Ana  ')
  await userEvent.click(within(modal).getByRole('button', { name: 'Cadastrar' }))
  expect(api.people.create).toHaveBeenCalledWith('Ana')
})

test('nome repetido mostra a frase do backend e a janela fica', async () => {
  api.people.create.mockResolvedValue({ ok: false, error: 'Já existe uma pessoa chamada “Ana”.', codes: ['existe'] })
  renderPessoas()
  await userEvent.click(await screen.findByRole('button', { name: 'Nova pessoa' }))
  const modal = await screen.findByRole('dialog', { name: 'Nova pessoa' })
  await userEvent.type(within(modal).getByLabelText('Nome'), 'ana')
  await userEvent.click(within(modal).getByRole('button', { name: 'Cadastrar' }))
  expect(await within(modal).findByText('Já existe uma pessoa chamada “Ana”.')).toBeInTheDocument()
})

test('cada pessoa com o mês, o que falta, o que vem e o total; crédito e "em dia"', async () => {
  api.people.summary.mockResolvedValue([ana, bia])
  renderPessoas()
  const card = (await screen.findByRole('heading', { name: 'Ana' })).closest('li')!
  expect(within(card).getByText('Neste mês').nextSibling).toHaveTextContent('R$ 120,00')
  expect(within(card).getByText('Falta pagar').nextSibling).toHaveTextContent('R$ 150,00')
  expect(within(card).getByText('A vir').nextSibling).toHaveTextContent('R$ 200,00')
  const other = screen.getByRole('heading', { name: 'Bia' }).closest('li')!
  expect(within(other).getByText('Falta pagar').nextSibling).toHaveTextContent('Crédito de R$ 5,00')
  expect(within(other).getByText('Pagou R$ 30,00 neste mês')).toBeInTheDocument()
  expect(api.people.summary).toHaveBeenCalledWith('2026-12')
  // O mês anda.
  await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
  await waitFor(() => expect(api.people.summary).toHaveBeenCalledWith('2027-01'))
})

test('os itens do mês vêm só da pessoa, do primeiro ao último dia', async () => {
  api.people.summary.mockResolvedValue([ana])
  renderPessoas()
  await userEvent.click(await screen.findByRole('button', { name: 'Ver os itens do mês' }))
  await waitFor(() =>
    expect(api.transactions.list).toHaveBeenCalledWith(expect.objectContaining({ personId: 1, from: '2026-12-01', to: '2026-12-31' }))
  )
  expect(await screen.findByText('Nada neste mês.')).toBeInTheDocument()
})

test('apagar pergunta dos pagamentos; escolher apagar manda true', async () => {
  api.people.summary.mockResolvedValue([ana])
  api.people.usage.mockResolvedValue({ ok: true, value: { charges: 3, payments: 2, paymentsCents: 4000, recurrences: 1 } })
  api.people.remove.mockResolvedValue({ ok: true, value: { removedPayments: 2 } })
  renderPessoas()
  await userEvent.click(await screen.findByRole('button', { name: 'Apagar Ana' }))
  const modal = await screen.findByRole('dialog', { name: 'Apagar Ana?' })
  expect(within(modal).getByText(/3 gastos e 1 conta fixa de Ana voltam a ser seus/)).toBeInTheDocument()
  await userEvent.click(within(modal).getByRole('radio', { name: /Apagar também/ }))
  await userEvent.click(within(modal).getByRole('button', { name: 'Apagar Ana' }))
  expect(api.people.remove).toHaveBeenCalledWith(1, true)
})

test('apagar sem pagamentos não pergunta deles e manda false', async () => {
  api.people.summary.mockResolvedValue([ana])
  api.people.usage.mockResolvedValue({ ok: true, value: { charges: 1, payments: 0, paymentsCents: 0, recurrences: 0 } })
  api.people.remove.mockResolvedValue({ ok: true, value: { removedPayments: 0 } })
  renderPessoas()
  await userEvent.click(await screen.findByRole('button', { name: 'Apagar Ana' }))
  const modal = await screen.findByRole('dialog', { name: 'Apagar Ana?' })
  expect(within(modal).queryByRole('radio')).not.toBeInTheDocument()
  await userEvent.click(within(modal).getByRole('button', { name: 'Apagar Ana' }))
  expect(api.people.remove).toHaveBeenCalledWith(1, false)
})

test('as frases do que falta e a categoria do pagamento', () => {
  expect(owedWords(100)).toEqual({ text: 'R$ 1,00', tone: 'due' })
  expect(owedWords(0)).toEqual({ text: 'Em dia', tone: 'ok' })
  expect(owedWords(-250).text).toBe('Crédito de R$ 2,50')
  const cats = [
    { id: 1, name: 'Mercado', kind: 'despesa' as const, parentId: null, artKey: null, archived: false },
    { id: 2, name: 'reembolso', kind: 'receita' as const, parentId: null, artKey: null, archived: false },
    { id: 3, name: 'Devoluções', kind: 'receita' as const, parentId: null, artKey: 'categorias/reembolso', archived: false }
  ]
  expect(refundCategory(cats)).toBe(3)
  expect(refundCategory(cats.slice(0, 2))).toBe(2)
  expect(refundCategory([cats[0]])).toBeNull()
})
