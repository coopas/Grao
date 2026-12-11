import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { GraoApi } from '../../../src/shared/api'
import { addDays, addMonths, todayLocal } from '../../../src/shared/dates'
import { formatBRL } from '../../../src/shared/money'

// Tela inteira com userEvent: sozinha cabe nos 5 s padrão, mas com a máquina carregada alguns testes passaram
// deles; o limite deste arquivo é 30 s (o padrão global continua 5 s).
vi.setConfig({ testTimeout: 30_000 })

const api = vi.hoisted(() => ({
  people: { list: vi.fn(async () => []) },
  accounts: { list: vi.fn(), create: vi.fn(), update: vi.fn() },
  categories: { list: vi.fn() },
  transactions: {
    list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), restore: vi.fn(), removeGroup: vi.fn(), restoreMany: vi.fn(),
    move: vi.fn(), daySums: vi.fn()
  },
  cards: { list: vi.fn(), invoices: vi.fn(), choices: vi.fn() },
  tags: { list: vi.fn() },
  settings: { get: vi.fn(), set: vi.fn() },
  // As linhas leem as contas fixas (o "2 de 3" de uma cobrança de conta com fim).
  recurrences: { list: vi.fn(async (): Promise<unknown[]> => []) }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = api
})

import { invalidateAll, queryClient } from '../../../src/renderer/queries'
import { Lancamentos } from '../../../src/renderer/screens/Lancamentos'
import { QuickEntry } from '../../../src/renderer/features/transaction-form/QuickEntry'
import { openLancamentosWith } from '../../../src/renderer/features/transaction-list/preset'
import { rangeLabel } from '../../../src/renderer/features/transaction-list/days'
import { ToastProvider } from '../../../src/renderer/ui/Toast'
import { dayLabel, groupByDay } from '../../../src/renderer/features/transaction-list/days'

void (window.grao as GraoApi)

const nubank = { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 0, archived: false, balanceCents: 0 }
const carteira = { id: 2, name: 'Carteira', type: 'dinheiro', initialBalanceCents: 0, archived: false, balanceCents: 0 }
const antiga = { id: 3, name: 'Conta antiga', type: 'corrente', initialBalanceCents: 0, archived: true, balanceCents: 0 }
const categories = [
  { id: 10, name: 'Alimentação', kind: 'despesa', parentId: null, artKey: 'categorias/mercado', archived: false },
  { id: 11, name: 'Mercado', kind: 'despesa', parentId: 10, artKey: null, archived: false },
  { id: 12, name: 'Velharia', kind: 'despesa', parentId: null, artKey: null, archived: true },
  { id: 20, name: 'Salário', kind: 'receita', parentId: null, artKey: 'categorias/salario', archived: false }
]

const tx = (over: Partial<Record<string, unknown>> = {}) => ({
  id: 7, kind: 'despesa', status: 'pago', date: todayLocal(), amountCents: 8640,
  accountId: 1, destAccountId: null, categoryId: 11, description: 'Feira', notes: '', tags: [], ...over
})

function wrap(ui: React.ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>
  )
}

const noop = () => {}
/** O que o backend devolve quando o lançamento já não está no banco. */
const GONE = { ok: false, error: 'Esse item já não existe.', codes: ['nao-encontrado'] }

beforeEach(() => {
  queryClient.clear()
  api.accounts.list.mockReset().mockResolvedValue([nubank, carteira, antiga])
  api.categories.list.mockReset().mockResolvedValue(categories)
  api.tags.list.mockReset().mockResolvedValue(['viagem', 'casa'])
  api.settings.get.mockReset().mockResolvedValue(null)
  api.settings.set.mockReset().mockResolvedValue(undefined)
  api.transactions.list.mockReset().mockResolvedValue({ rows: [], total: 0 })
  api.transactions.daySums.mockReset().mockResolvedValue([])
  api.transactions.create.mockReset().mockImplementation(async (i) => ({ ok: true, value: { id: 99, ...i } }))
  api.transactions.update.mockReset().mockImplementation(async (id, i) => ({ ok: true, value: { id, ...i } }))
  api.transactions.remove.mockReset()
  api.transactions.restore.mockReset().mockImplementation(async (row) => ({ ok: true, value: row }))
  api.transactions.removeGroup.mockReset()
  api.transactions.restoreMany.mockReset().mockImplementation(async (rows) => ({ ok: true, value: rows }))
  api.transactions.move.mockReset()
  api.cards.list.mockReset().mockResolvedValue([roxinho])
  api.cards.invoices.mockReset().mockResolvedValue({ ok: true, value: [janeiro] })
  api.cards.choices.mockReset().mockImplementation(async () => ({
    ok: true,
    value: { rule: '2027-01', options: [{ closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-15' }] }
  }))
})

/** Cartão que fecha dia 10 e vence dia 15; a fatura aberta é a de janeiro (id 31). */
const roxinho = {
  id: 5, name: 'Roxinho', limitCents: 500_000, closingDay: 10, dueDay: 15, payAccountId: 1, artKey: null, archived: false,
  position: { owedCents: 0, committedCents: 0, availableCents: 500_000, openMonth: '2027-01' }, current: null, due: null
}
const janeiro = {
  id: 31, cardId: 5, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-15', state: 'aberta',
  purchasesCents: 0, creditsCents: 0, paymentsCents: 0, previousCents: 0, totalCents: 0, remainingCents: 0,
  ownRemainingCents: 0, dueCents: 0, rolledOver: false, rolledToMonth: null,
  countedPurchasesCents: 0, laterPurchasesCents: 0, allocations: [], settledOn: null, unallocatedCents: 0, laterCreditsCents: 0
}
const novembro = { ...janeiro, id: 29, closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-11-15', state: 'paga' }
const cardTx = (over: Partial<Record<string, unknown>> = {}) =>
  tx({ accountId: null, cardId: 5, destCardId: null, invoiceId: 31, invoiceMoved: false, installment: null, recurrence: null, ...over })

function listWith(rows: ReturnType<typeof tx>[]) {
  api.transactions.list.mockImplementation(async (f: { limit?: number }) =>
    f?.limit === 1 ? { rows: rows.slice(0, 1), total: rows.length } : { rows, total: rows.length }
  )
}

test('excluir mostra "Desfazer", que restaura o lançamento devolvido', async () => {
  const row = tx()
  listWith([row])
  api.transactions.remove.mockResolvedValue({ ok: true, value: row })
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Feira' }))
  expect(api.transactions.remove).toHaveBeenCalledWith(7)
  expect(await screen.findByText('“Feira” foi excluído')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.transactions.restore).toHaveBeenCalledWith(row))
  expect(api.transactions.create).not.toHaveBeenCalled()
})

test('desfazer a exclusão que falha mostra a mensagem do erro', async () => {
  const row = tx({ accountId: 3 })
  listWith([row])
  api.transactions.remove.mockResolvedValue({ ok: true, value: row })
  api.transactions.restore.mockResolvedValue({ ok: false, error: 'Confira os dados: a conta é inválida.', codes: ['conta'] })
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Feira' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  expect(await screen.findByText('Confira os dados: a conta é inválida.')).toBeInTheDocument()
})

test('excluir um lançamento que já sumiu avisa e atualiza a lista', async () => {
  const row = tx()
  listWith([row])
  api.transactions.remove.mockResolvedValue(GONE)
  wrap(<Lancamentos />)
  const button = await screen.findByRole('button', { name: 'Excluir Feira' })
  listWith([])
  const listCalls = api.transactions.list.mock.calls.length
  await userEvent.click(button)
  expect(await screen.findByText('Esse lançamento já não existe.')).toBeInTheDocument()
  // A lista é relida (a linha some), sem consulta extra só para descobrir que ela sumiu.
  await waitFor(() => expect(api.transactions.list.mock.calls.length).toBeGreaterThan(listCalls))
})

test('outra falha ao excluir mostra a mensagem do erro', async () => {
  listWith([tx()])
  api.transactions.remove.mockResolvedValue({ ok: false, error: 'Algo deu errado. Nada foi alterado.' })
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Feira' }))
  expect(await screen.findByText('Algo deu errado. Nada foi alterado.')).toBeInTheDocument()
  expect(screen.queryByText('Esse lançamento já não existe.')).not.toBeInTheDocument()
})

test('"Marcar como pago" pede data e conta: data futura vira hoje, Enter confirma, Desfazer volta tudo', async () => {
  const future = addMonths(todayLocal(), 1)
  const row = tx({ status: 'pendente', date: future })
  listWith([row])
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Marcar como pago' }))
  expect(api.transactions.update).not.toHaveBeenCalled()
  const modal = await screen.findByRole('dialog', { name: 'Marcar como pago' })
  expect(within(modal).getByLabelText('Data do pagamento')).toHaveValue(todayLocal())
  expect(within(modal).getByRole('button', { name: /^Conta/ })).toHaveTextContent('Nubank')
  await waitFor(() => expect(within(modal).getByRole('button', { name: 'Confirmar' })).toHaveFocus())
  await userEvent.keyboard('{Enter}')

  const { id: _id, ...input } = row
  await waitFor(() => expect(api.transactions.update).toHaveBeenCalledWith(7, { ...input, status: 'pago', date: todayLocal(), accountId: 1 }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Marcar como pago' })).not.toBeInTheDocument())
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.transactions.update).toHaveBeenLastCalledWith(7, { ...input, status: 'pendente', date: future, accountId: 1 }))
})

test('"Marcar como pago" de conta vencida mantém a data e aceita outra conta', async () => {
  const row = tx({ status: 'pendente', date: '2026-11-20', accountId: 3 })
  listWith([row])
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Marcar como pago' }))
  const modal = await screen.findByRole('dialog', { name: 'Marcar como pago' })
  expect(within(modal).getByLabelText('Data do pagamento')).toHaveValue('2026-11-20')
  // A arquivada que o lançamento já usa aparece; as outras arquivadas, não.
  await userEvent.click(within(modal).getByRole('button', { name: /^Conta/ }))
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Nubank', 'Carteira', 'Conta antigaarquivada'])
  await userEvent.click(screen.getByRole('option', { name: /Carteira/ }))
  await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar' }))
  const { id: _id, ...input } = row
  await waitFor(() => expect(api.transactions.update).toHaveBeenCalledWith(7, { ...input, status: 'pago', date: '2026-11-20', accountId: 2 }))
})

test('"Marcar como pago" cancelado não grava nada', async () => {
  listWith([tx({ status: 'pendente' })])
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Marcar como pago' }))
  const modal = await screen.findByRole('dialog', { name: 'Marcar como pago' })
  await userEvent.click(within(modal).getByRole('button', { name: 'Cancelar' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(api.transactions.update).not.toHaveBeenCalled()
})

test('vindo de uma barra de Dia ou Semana: mostra só o período, como pílula que volta ao mês', async () => {
  listWith([tx({ date: '2026-12-08' })])
  openLancamentosWith({ month: '2026-12-08', range: { from: '2026-12-06', to: '2026-12-12' }, filters: { categoryId: 11 } })
  wrap(<Lancamentos />)
  await waitFor(() =>
    expect(api.transactions.list).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-12-06', to: '2026-12-12', categoryId: 11 }))
  )
  const pill = await screen.findByRole('button', { name: 'Remover filtro Período: 6 a 12 de dezembro' })
  await userEvent.click(pill)
  await waitFor(() =>
    expect(api.transactions.list).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-12-01', to: '2026-12-31', categoryId: 11 }))
  )
  expect(screen.queryByRole('button', { name: /Período:/ })).not.toBeInTheDocument()
})

test('já na tela, uma conta clicada no menu troca o mês e os filtros', async () => {
  listWith([tx({ date: '2026-12-08' })])
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Filtrar por tipo' }))
  await userEvent.click(screen.getByRole('option', { name: 'Receitas' }))
  await waitFor(() => expect(api.transactions.list).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'receita' })))

  act(() => openLancamentosWith({ month: '2026-11-15', filters: { accountId: 2 } }))
  await waitFor(() =>
    expect(api.transactions.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ from: '2026-11-01', to: '2026-11-30', accountId: 2 })
    )
  )
  expect(api.transactions.list).toHaveBeenLastCalledWith(expect.not.objectContaining({ kind: 'receita' }))
})

test('rótulo do período', () => {
  expect(rangeLabel({ from: '2026-12-08', to: '2026-12-08' })).toBe('8 de dezembro')
  expect(rangeLabel({ from: '2026-12-06', to: '2026-12-12' })).toBe('6 a 12 de dezembro')
  expect(rangeLabel({ from: '2026-11-29', to: '2026-12-05' })).toBe('29 de novembro a 5 de dezembro')
  expect(rangeLabel({ from: '2026-12-27', to: '2027-01-02' })).toBe('27 de dezembro de 2026 a 2 de janeiro de 2027')
})

test('filtro vira pílula removível e a busca espera antes de consultar', async () => {
  listWith([tx()])
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Filtrar por tipo' }))
  await userEvent.click(screen.getByRole('option', { name: 'Receitas' }))
  await waitFor(() => expect(api.transactions.list).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'receita' })))
  const pill = screen.getByRole('button', { name: 'Remover filtro Tipo: Receitas' })

  await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar lançamentos' }), 'feira')
  await waitFor(() => expect(api.transactions.list).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'feira' })))
  expect(api.transactions.list).not.toHaveBeenCalledWith(expect.objectContaining({ search: 'f' }))
  expect(screen.getByRole('button', { name: 'Remover filtro Busca: “feira”' })).toBeInTheDocument()

  await userEvent.click(pill)
  await waitFor(() => expect(api.transactions.list).toHaveBeenLastCalledWith(expect.not.objectContaining({ kind: 'receita' })))
})

test('grupos por dia: rótulos e total líquido do dia sem transferências nem pendentes', () => {
  const now = new Date(2026, 11, 7, 10)
  expect(dayLabel('2026-12-07', now)).toBe('Hoje')
  expect(dayLabel('2026-12-06', now)).toBe('Ontem')
  expect(dayLabel('2026-12-04', now)).toBe('sex., 4 de dezembro')
  expect(dayLabel('2025-12-04', now)).toBe('qui., 4 de dezembro de 2025')

  const groups = groupByDay([
    tx({ id: 1, date: '2026-12-07', kind: 'receita', amountCents: 10000 }),
    tx({ id: 2, date: '2026-12-07', kind: 'despesa', amountCents: 2500 }),
    tx({ id: 3, date: '2026-12-07', kind: 'transferencia', amountCents: 999 }),
    tx({ id: 4, date: '2026-12-07', kind: 'despesa', amountCents: 700, status: 'pendente' }),
    tx({ id: 5, date: '2026-12-06', kind: 'despesa', amountCents: 100 })
  ] as never)
  expect(groups.map((g) => [g.date, g.netCents])).toEqual([
    ['2026-12-07', 7500],
    ['2026-12-06', -100]
  ])
  // Dia só com pendentes e transferências: nenhum total (um "R$ 0,00" no título não diz nada).
  const quiet = groupByDay([
    tx({ id: 6, date: '2026-12-05', kind: 'despesa', amountCents: 700, status: 'pendente' }),
    tx({ id: 7, date: '2026-12-05', kind: 'transferencia', amountCents: 999 })
  ] as never)
  expect(quiet.map((g) => [g.netCents, g.counted])).toEqual([[0, false]])
  expect(groups.map((g) => g.counted)).toEqual([true, true])
})

test('filtro de categoria lista as arquivadas num grupo "Arquivadas" no fim', async () => {
  listWith([tx()])
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Filtrar por categoria' }))
  const list = screen.getByRole('listbox')
  expect(list.lastElementChild).toHaveTextContent('Velharia')
  const group = within(list).getByRole('group', { name: 'Arquivadas' })
  expect(within(group).getByRole('option', { name: /Velharia/ })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('option', { name: /Velharia/ }))
  await waitFor(() => expect(api.transactions.list).toHaveBeenLastCalledWith(expect.objectContaining({ categoryId: 12 })))
})

test('dois "Excluir" seguidos: só o último "Desfazer" fica valendo', async () => {
  // Com ids que o banco reaproveita, dois "Desfazer" vivos não são seguros: o último vence.
  const a = tx({ id: 7, description: 'Feira' })
  const b = tx({ id: 8, description: 'Padaria' })
  listWith([a, b])
  api.transactions.remove.mockImplementation(async (id: number) => ({ ok: true, value: id === 7 ? a : b }))
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Feira' }))
  await screen.findByText('“Feira” foi excluído')
  await userEvent.click(screen.getByRole('button', { name: 'Excluir Padaria' }))
  await screen.findByText('“Padaria” foi excluído')
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Desfazer' })).toHaveLength(1))
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.transactions.restore).toHaveBeenCalledWith(b))
  expect(api.transactions.restore).toHaveBeenCalledTimes(1)
})

test('cobrança de conta fixa com fim: o selo "2 de 3" ao lado, como o da parcela; sem fim, nenhum', async () => {
  // A data da cobrança não precisa ser a de hoje: a lista mostra o que a api manda.
  const d = '2026-12-10'
  const prestacao = tx({ id: 50, description: 'Empréstimo', date: d, recurrence: { id: 5, date: d } })
  const internet = tx({ id: 51, description: 'Internet', date: d, recurrence: { id: 6, date: d } })
  listWith([prestacao, internet])
  const schedule = (id: number, startDate: string, endDate: string | null) => ({ id, unit: 'mes', every: 1, startDate, endDate })
  // O empréstimo vai de 10/11 a 10/01: a de 10/12 é a 2 de 3.
  api.recurrences.list.mockResolvedValueOnce([schedule(5, '2026-11-10', '2027-01-10'), schedule(6, '2026-11-10', null)])
  wrap(<Lancamentos />)
  const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement
  await screen.findByText('Empréstimo')
  expect(await within(row('Empréstimo')).findByTitle('Cobrança 2 de 3 da conta fixa')).toHaveTextContent('2 de 3')
  expect(row('Internet')).not.toHaveTextContent(' de ')
})

test('linha de cartão: cartão, fatura curta, "2/6" e "movida"; estorno positivo; pagamento sem editar', async () => {
  const parcela = cardTx({ id: 30, description: 'Geladeira', installment: { group: 9, number: 2, count: 6 }, invoiceMoved: true })
  const avista = cardTx({ id: 33, description: 'Pizza' })
  const estorno = cardTx({ id: 34, kind: 'receita', description: 'Estorno da loja', amountCents: 3000, categoryId: 20 })
  const pagamento = tx({ id: 31, kind: 'transferencia', description: 'Pagamento da fatura', destCardId: 5, invoiceId: 31, categoryId: null })
  const conta = tx({ id: 32, description: 'Feira' })
  listWith([parcela, avista, estorno, pagamento, conta])
  api.transactions.daySums.mockResolvedValue([{ date: conta.date, spentCents: 22_920, receivedCents: 0, count: 4 }])
  wrap(<Lancamentos />)
  const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement

  await screen.findByText('Geladeira')
  await waitFor(() => expect(row('Geladeira')).toHaveTextContent('fatura de jan'))
  expect(row('Geladeira')).toHaveTextContent('Roxinho')
  expect(within(row('Geladeira')).getByText('2/6')).toBeInTheDocument()
  expect(within(row('Geladeira')).getByText('movida')).toBeInTheDocument()
  expect(row('Geladeira')).not.toHaveTextContent('Nubank')
  // Parcela e compra à vista se editam e se duplicam (a parcela vira uma compra à vista nova).
  expect(screen.getByRole('button', { name: 'Editar Geladeira' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Duplicar Geladeira' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Editar Pizza' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Duplicar Pizza' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Mover Pizza para a fatura seguinte' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Mover Feira para a fatura seguinte' })).toBeNull()
  // Estorno no cartão abate: positivo.
  expect(within(row('Estorno da loja')).getByText('+ R$ 30,00')).toBeInTheDocument()
  // Pagamento: conta → cartão, sem editar nem duplicar (exclui e paga de novo).
  expect(row('Pagamento da fatura')).toHaveTextContent('Nubank → Roxinho')
  expect(screen.queryByRole('button', { name: 'Editar Pagamento da fatura' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Duplicar Pagamento da fatura' })).toBeNull()
  expect(screen.getByText('Pagamento da fatura').closest('button')).toBeNull()
  expect(screen.getByRole('button', { name: 'Excluir Pagamento da fatura' })).toBeInTheDocument()
  // O total do dia, sem filtro, é o da API (o estorno já abate o gasto do dia lá): −229,20.
  expect(api.transactions.daySums).toHaveBeenCalled()
  expect(await screen.findByText('− R$ 229,20')).toBeInTheDocument()
})

describe('duplicar', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 8, 12))
  })
  afterEach(() => vi.useRealTimers())

  async function duplicate(name: string) {
    wrap(
      <>
        <Lancamentos />
        <QuickEntry />
      </>
    )
    await userEvent.click(await screen.findByRole('button', { name: `Duplicar ${name}` }))
    return screen.findByRole('dialog', { name: 'Novo lançamento' })
  }

  test('compra à vista no cartão abre no mesmo cartão com a data de hoje e a fatura refeita', async () => {
    listWith([cardTx({ id: 33, description: 'Pizza', date: '2026-11-20', invoiceMoved: true })])
    const drawer = await duplicate('Pizza')
    await waitFor(() => expect(within(drawer).getByRole('button', { name: /^Onde/ })).toHaveTextContent('Roxinho'))
    expect(within(drawer).getByLabelText('Data')).toHaveValue('2026-12-08')
    expect(within(drawer).getByLabelText(/^Valor/)).toHaveValue('86,40')
    await waitFor(() => expect(api.cards.choices).toHaveBeenCalledWith(5, '2026-12-08'))
    await userEvent.click(within(drawer).getByRole('button', { name: 'Lançar' }))
    await waitFor(() => expect(api.transactions.create).toHaveBeenCalledTimes(1))
    const sent = api.transactions.create.mock.calls[0][0]
    expect(sent).toMatchObject({ cardId: 5, accountId: null, date: '2026-12-08', amountCents: 8640 })
    expect(sent.invoiceMonth ?? null).toBeNull()
  })

  test('parcela vira uma compra à vista nova com o valor da parcela, sem copiar o grupo', async () => {
    listWith([cardTx({ id: 30, description: 'Geladeira', amountCents: 5000, installment: { group: 9, number: 2, count: 6 } })])
    const drawer = await duplicate('Geladeira')
    await waitFor(() => expect(within(drawer).getByRole('button', { name: /^Onde/ })).toHaveTextContent('Roxinho'))
    expect(within(drawer).getByLabelText(/^Valor/)).toHaveValue('50,00')
    expect(within(drawer).getByLabelText('Parcelas')).toHaveValue('1')
    await userEvent.click(within(drawer).getByRole('button', { name: 'Lançar' }))
    await waitFor(() => expect(api.transactions.create).toHaveBeenCalledTimes(1))
    const sent = api.transactions.create.mock.calls[0][0]
    expect(sent).toMatchObject({ cardId: 5, amountCents: 5000, date: '2026-12-08' })
    expect(sent.installments ?? 1).toBe(1)
    expect(sent).not.toHaveProperty('installment')
  })
})

test('filtro "Onde" com um cartão lista só as linhas dele', async () => {
  listWith([cardTx({ id: 30, description: 'Pizza' }), tx({ id: 32, description: 'Feira' })])
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Filtrar por conta ou cartão' }))
  const list = screen.getByRole('listbox')
  expect(within(within(list).getByRole('group', { name: 'Contas' })).getAllByRole('option').map((o) => o.textContent)).toEqual([
    'Nubank', 'Carteira'
  ])
  expect(within(list).getByRole('group', { name: 'Arquivadas' })).toHaveTextContent('Conta antiga')
  await userEvent.click(within(within(list).getByRole('group', { name: 'Cartões' })).getByRole('option', { name: /Roxinho/ }))
  await waitFor(() => expect(api.transactions.list).toHaveBeenLastCalledWith(expect.objectContaining({ cardId: 5 })))
  expect(api.transactions.list).toHaveBeenLastCalledWith(expect.not.objectContaining({ accountId: expect.anything() }))
  expect(screen.getByRole('button', { name: 'Remover filtro Cartão: Roxinho' })).toBeInTheDocument()

  // Trocar para uma conta tira o cartão do filtro (nada de conta e cartão ao mesmo tempo).
  await userEvent.click(screen.getByRole('button', { name: 'Filtrar por conta ou cartão' }))
  await userEvent.click(screen.getByRole('option', { name: /Carteira/ }))
  await waitFor(() => expect(api.transactions.list).toHaveBeenLastCalledWith(expect.objectContaining({ accountId: 2 })))
  expect(api.transactions.list).toHaveBeenLastCalledWith(expect.not.objectContaining({ cardId: expect.anything() }))
})

describe('excluir uma parcela', () => {
  const p2 = cardTx({ id: 41, description: 'Fone', amountCents: 3333, installment: { group: 9, number: 2, count: 3 } })
  const p3 = cardTx({ id: 42, description: 'Fone', amountCents: 3333, date: '2027-01-08', installment: { group: 9, number: 3, count: 3 } })

  beforeEach(() => {
    api.transactions.list.mockImplementation(async (f: { cardId?: number }) =>
      f?.cardId === 5 ? { rows: [p3, p2], total: 2 } : { rows: [p2], total: 1 }
    )
  })

  test('pergunta o escopo com o valor; "Esta e as próximas" chama removeGroup e o Desfazer, restoreMany', async () => {
    api.transactions.removeGroup.mockResolvedValue({ ok: true, value: [p2, p3] })
    wrap(<Lancamentos />)
    await userEvent.click(await screen.findByRole('button', { name: 'Excluir Fone' }))
    const ask = await screen.findByRole('dialog', { name: 'Excluir a parcela 2/3?' })
    expect(api.transactions.remove).not.toHaveBeenCalled()
    await waitFor(() => expect(ask).toHaveTextContent('as 2 parcelas restantes · R$ 66,66'))
    await userEvent.click(within(ask).getByRole('button', { name: /^Esta e as próximas/ }))
    await waitFor(() => expect(api.transactions.removeGroup).toHaveBeenCalledWith(41))
    expect(await screen.findByText('2 parcelas de “Fone” excluídas')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
    await waitFor(() => expect(api.transactions.restoreMany).toHaveBeenCalledWith([p2, p3]))
    expect(api.transactions.restore).not.toHaveBeenCalled()
  })

  test('"Só esta" chama remove e o Desfazer, restore', async () => {
    api.transactions.remove.mockResolvedValue({ ok: true, value: p2 })
    wrap(<Lancamentos />)
    await userEvent.click(await screen.findByRole('button', { name: 'Excluir Fone' }))
    const ask = await screen.findByRole('dialog', { name: 'Excluir a parcela 2/3?' })
    await userEvent.click(within(ask).getByRole('button', { name: /^Só esta/ }))
    await waitFor(() => expect(api.transactions.remove).toHaveBeenCalledWith(41))
    await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
    await waitFor(() => expect(api.transactions.restore).toHaveBeenCalledWith(p2))
    expect(api.transactions.removeGroup).not.toHaveBeenCalled()
  })
})

test('excluir uma parcela num cartão com 250 linhas: lê até o fim e diz quantas e quanto', async () => {
  const p2 = cardTx({ id: 41, description: 'Fone', amountCents: 3333, installment: { group: 9, number: 2, count: 3 } })
  const p3 = cardTx({ id: 42, description: 'Fone', amountCents: 3333, date: '2027-01-08', installment: { group: 9, number: 3, count: 3 } })
  const others = Array.from({ length: 250 }, (_, i) => cardTx({ id: 1000 + i, description: `Outra ${i}`, date: '2027-02-01' }))
  const card = [...others, p3, p2]
  api.transactions.list.mockImplementation(async (f: { cardId?: number; limit?: number; offset?: number }) => {
    if (f?.cardId !== 5) return { rows: [p2], total: 1 }
    const offset = f.offset ?? 0
    return { rows: card.slice(offset, offset + (f.limit ?? 100)), total: card.length }
  })
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Fone' }))
  const ask = await screen.findByRole('dialog', { name: 'Excluir a parcela 2/3?' })
  await waitFor(() => expect(ask).toHaveTextContent('as 2 parcelas restantes · R$ 66,66'))
  expect(api.transactions.list).toHaveBeenCalledWith(expect.objectContaining({ cardId: 5, offset: 200 }))
})

test('excluir a 2/6 conta pelo número, não pela data: a 3/6 redatada antes dela entra na conta', async () => {
  const group = [1, 2, 3, 4, 5, 6].map((n) =>
    cardTx({ id: 60 + n, description: 'Sofá', amountCents: 10_000, date: `2027-0${n}-08`, installment: { group: 12, number: n, count: 6 } })
  )
  group[2] = { ...group[2], date: '2026-12-01' } // 3/6 editada em "só esta" para antes da 2/6
  const p2 = group[1]
  api.transactions.list.mockImplementation(async (f: { cardId?: number }) =>
    f?.cardId === 5 ? { rows: group, total: group.length } : { rows: [p2], total: 1 }
  )
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Sofá' }))
  const ask = await screen.findByRole('dialog', { name: 'Excluir a parcela 2/6?' })
  await waitFor(() => expect(ask).toHaveTextContent('as 5 parcelas restantes · R$ 500,00'))
  expect(api.transactions.list).not.toHaveBeenCalledWith(expect.objectContaining({ from: expect.anything(), cardId: 5 }))
})

test('excluir parcela: "Esta e as próximas" espera enquanto conta as parcelas', async () => {
  const p2 = cardTx({ id: 41, description: 'Fone', amountCents: 3333, installment: { group: 9, number: 2, count: 3 } })
  api.transactions.list.mockImplementation((f: { cardId?: number }) =>
    f?.cardId === 5 ? new Promise(() => {}) : Promise.resolve({ rows: [p2], total: 1 })
  )
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Fone' }))
  const ask = await screen.findByRole('dialog', { name: 'Excluir a parcela 2/3?' })
  expect(within(ask).getByRole('button', { name: /^Esta e as próximas/ })).toBeDisabled()
  expect(ask).toHaveTextContent('contando as parcelas…')
})

test('excluir uma compra à vista no cartão (fatura aberta) não pergunta e o Desfazer restaura', async () => {
  const pizza = cardTx({ id: 33, description: 'Pizza' })
  listWith([pizza])
  api.transactions.remove.mockResolvedValue({ ok: true, value: pizza })
  wrap(<Lancamentos />)
  await screen.findByText('Pizza')
  await waitFor(() => expect(screen.getByText('Pizza').closest('li')).toHaveTextContent('fatura de jan'))
  await userEvent.click(screen.getByRole('button', { name: 'Excluir Pizza' }))
  await waitFor(() => expect(api.transactions.remove).toHaveBeenCalledWith(33))
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.transactions.restore).toHaveBeenCalledWith(pizza))
})

test('compra numa fatura já fechada pede confirmação antes de excluir', async () => {
  api.cards.invoices.mockResolvedValue({ ok: true, value: [novembro, janeiro] })
  const velha = cardTx({ id: 50, description: 'Livro', invoiceId: 29, date: '2026-11-03' })
  listWith([velha])
  api.transactions.remove.mockResolvedValue({ ok: true, value: velha })
  wrap(<Lancamentos />)
  await screen.findByText('Livro')
  await waitFor(() => expect(screen.getByText('Livro').closest('li')).toHaveTextContent('fatura de nov'))
  await userEvent.click(screen.getByRole('button', { name: 'Excluir Livro' }))
  const ask = await screen.findByRole('dialog', { name: 'Excluir compra?' })
  expect(ask).toHaveTextContent('fatura já fechada')
  await userEvent.click(within(ask).getByRole('button', { name: 'Excluir' }))
  await waitFor(() => expect(api.transactions.remove).toHaveBeenCalledWith(50))
})

test('mover uma compra para a fatura seguinte oferece Desfazer, que move de volta', async () => {
  const pizza = cardTx({ id: 33, description: 'Pizza' })
  listWith([pizza])
  api.transactions.move.mockResolvedValue({ ok: true, value: [{ ...pizza, invoiceId: 32, invoiceMoved: true }] })
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Mover Pizza para a fatura seguinte' }))
  await waitFor(() => expect(api.transactions.move).toHaveBeenCalledWith(33, 1))
  expect(await screen.findByText('“Pizza” foi para a fatura seguinte')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.transactions.move).toHaveBeenLastCalledWith(33, -1))
})

test('desfazer "Marcar como pago" de um lançamento que sumiu avisa', async () => {
  const row = tx({ status: 'pendente' })
  listWith([row])
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Marcar como pago' }))
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Marcar como pago' })).getByRole('button', { name: 'Confirmar' }))
  const undo = await screen.findByRole('button', { name: 'Desfazer' })
  listWith([])
  api.transactions.update.mockResolvedValue(GONE)
  await userEvent.click(undo)
  expect(await screen.findByText('Esse lançamento já não existe.')).toBeInTheDocument()
})

test('aviso de exclusão encurta descrição longa numa linha', async () => {
  const long = 'Compra parcelada da geladeira nova na loja do centro, terceira parcela'
  const row = tx({ description: long })
  listWith([row])
  api.transactions.remove.mockResolvedValue({ ok: true, value: row })
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: `Excluir ${long}` }))
  expect(await screen.findByText('“Compra parcelada da geladeira nova na l…” foi excluído')).toBeInTheDocument()
})

// Páginas: um banco em memória com paginação por deslocamento e um observador manual:
// `seeEnd()` faz de conta que a pessoa rolou até perto do fim.
describe('páginas da lista depois de gravar', () => {
  let rows: ReturnType<typeof tx>[] = []
  const errors = vi.spyOn(console, 'error')
  const observers = new Set<ManualObserver>()

  class ManualObserver {
    constructor(private cb: IntersectionObserverCallback) {}
    observe() {
      observers.add(this)
    }
    disconnect() {
      observers.delete(this)
    }
    fire() {
      this.cb([{ isIntersecting: true } as IntersectionObserverEntry], this as never)
    }
  }
  const seeEnd = () => act(() => [...observers].forEach((o) => o.fire()))

  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', ManualObserver)
    observers.clear()
    errors.mockClear()
    rows = Array.from({ length: 250 }, (_, i) => tx({ id: 1000 - i, description: `L${i}` }))
    api.transactions.list.mockImplementation(async (f: { limit?: number; offset?: number }) => {
      const snapshot = rows
      await new Promise((r) => setTimeout(r, 30))
      const offset = f?.offset ?? 0
      const limit = f?.limit ?? 100
      return { rows: snapshot.slice(offset, offset + limit), total: snapshot.length }
    })
    api.transactions.remove.mockImplementation(async (id: number) => {
      const gone = rows.find((r) => r.id === id)!
      rows = rows.filter((r) => r.id !== id)
      return { ok: true, value: gone }
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  const titles = () =>
    Array.from(document.querySelectorAll('li[data-kind]')).map((li) => li.querySelector('button > span:first-child')!.textContent)

  /** Rola até o fim repetidamente até não haver mais páginas. */
  async function scrollToEnd(expected: number) {
    await waitFor(
      async () => {
        await seeEnd()
        expect(titles()).toHaveLength(expected)
      },
      { timeout: 3000 }
    )
  }

  test('excluir e rolar enquanto a lista recarrega: nada pula, nada repete, o excluído some', async () => {
    wrap(<Lancamentos />)
    await waitFor(() => expect(titles()).toHaveLength(100))
    await seeEnd()
    await waitFor(() => expect(titles()).toHaveLength(200))

    await userEvent.click(screen.getByRole('button', { name: 'Excluir L5' }))
    await seeEnd() // fim à vista durante a recarga
    await scrollToEnd(249)

    const shown = titles()
    expect(new Set(shown).size).toBe(249)
    expect(shown).not.toContain('L5')
    expect(shown).toContain('L200')
    expect(shown).toContain('L249')
  })

  test('criar um mais novo e rolar durante a recarga não repete a linha da divisa', async () => {
    wrap(<Lancamentos />)
    await waitFor(() => expect(titles()).toHaveLength(100))
    await seeEnd()
    await waitFor(() => expect(titles()).toHaveLength(200))

    rows = [tx({ id: 2000, description: 'Novo' }), ...rows]
    let done: Promise<void> = Promise.resolve()
    act(() => {
      done = invalidateAll()
    })
    await seeEnd()
    await act(() => done)
    await scrollToEnd(251)
    expect(new Set(titles()).size).toBe(251)
    expect(titles()[0]).toBe('Novo')
    expect(errors).not.toHaveBeenCalledWith(expect.stringContaining('same key'), expect.anything(), expect.anything())
  })

  test('depois de excluir lá embaixo, a lista é relida inteira em blocos de 500 sem encolher', async () => {
    rows = Array.from({ length: 700 }, (_, i) => tx({ id: 5000 - i, description: `L${i}` }))
    // Sem espera artificial: o que se prova aqui é o retrato em blocos, não a corrida com a rolagem.
    api.transactions.list.mockImplementation(async (f: { limit?: number; offset?: number }) => {
      const offset = f?.offset ?? 0
      return { rows: rows.slice(offset, offset + (f?.limit ?? 100)), total: rows.length }
    })
    wrap(<Lancamentos />)
    await waitFor(() => expect(titles()).toHaveLength(100))
    for (let n = 200; n <= 600; n += 100) {
      await seeEnd()
      await waitFor(() => expect(titles()).toHaveLength(n))
    }

    let fewest = Infinity
    const watch = new MutationObserver(() => (fewest = Math.min(fewest, titles().length)))
    watch.observe(document.body, { childList: true, subtree: true })
    api.transactions.list.mockClear()
    await userEvent.click(screen.getByRole('button', { name: 'Excluir L550' }))
    await waitFor(() => expect(titles()).not.toContain('L550'))
    watch.disconnect()

    // Mesmas 600 linhas (a 601ª sobe para o lugar da excluída), num retrato só.
    expect(titles()).toHaveLength(600)
    expect(new Set(titles()).size).toBe(600)
    expect(titles()).toContain('L600')
    expect(fewest).toBeGreaterThanOrEqual(599)
    expect(api.transactions.list).toHaveBeenCalledWith(expect.objectContaining({ limit: 500, offset: 0 }))
    expect(api.transactions.list).toHaveBeenCalledWith(expect.objectContaining({ limit: 100, offset: 500 }))
    // Nada de reler página por página.
    expect(api.transactions.list).not.toHaveBeenCalledWith(expect.objectContaining({ limit: 100, offset: 100 }))
  }, 20_000) // mais de 500 linhas na tela: levou 2 s no executor Windows do GitHub

  describe('total de um dia que passa da página 1 para a 2', () => {
    const dayA = todayLocal()
    const dayB = addDays(todayLocal(), -1)
    const sectionOf = (date: string) => screen.getByRole('region', { name: dayLabel(date, new Date()) })
    const dayTotal = (date: string) => sectionOf(date).querySelector('header [data-sign]')?.textContent ?? null

    beforeEach(() => {
      // 60 em A e 70 em B (de R$ 10,00 cada): a página 1 traz 60 de A e só 40 de B.
      rows = [
        ...Array.from({ length: 60 }, (_, i) => tx({ id: 5000 - i, date: dayA, amountCents: 1_000, description: `A${i}` })),
        ...Array.from({ length: 70 }, (_, i) => tx({ id: 4000 - i, date: dayB, amountCents: 1_000, description: `B${i}` }))
      ]
      api.transactions.daySums.mockReset().mockResolvedValue([
        { date: dayB, spentCents: 70_000, receivedCents: 0, count: 70 },
        { date: dayA, spentCents: 60_000, receivedCents: 0, count: 60 }
      ])
    })

    test('sem filtro: o dia leva o total da API desde a página 1', async () => {
      wrap(<Lancamentos />)
      await waitFor(() => expect(titles()).toHaveLength(100))
      await waitFor(() => expect(dayTotal(dayB)).toBe(formatBRL(-70_000, { sign: true })))
      expect(dayTotal(dayA)).toBe(formatBRL(-60_000, { sign: true }))
      expect(api.transactions.daySums).toHaveBeenCalledWith(expect.any(String), expect.any(String))
    })

    test('com um filtro que a API não soma: o dia cortado fica sem total até chegar inteiro', async () => {
      openLancamentosWith({ month: todayLocal(), filters: { accountId: 1 } })
      wrap(<Lancamentos />)
      await waitFor(() => expect(titles()).toHaveLength(100))
      expect(dayTotal(dayA)).toBe(formatBRL(-60_000, { sign: true }))
      expect(dayTotal(dayB)).toBeNull()
      await seeEnd()
      await waitFor(() => expect(titles()).toHaveLength(130))
      expect(dayTotal(dayB)).toBe(formatBRL(-70_000, { sign: true }))
      expect(api.transactions.daySums).not.toHaveBeenCalled()
    })
  })
})

test('receita pendente: "Marcar como recebido" no botão, no título do modal e no aviso', async () => {
  const row = tx({ id: 8, kind: 'receita', status: 'pendente', categoryId: 20, description: 'Freela' })
  listWith([row])
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Marcar como recebido' }))
  const modal = await screen.findByRole('dialog', { name: 'Marcar como recebido' })
  await userEvent.click(within(modal).getByRole('button', { name: 'Confirmar' }))
  expect(await screen.findByText('Marcado como recebido')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Marcar como pago' })).toBeNull()
})

test('cabeçalho do dia: o total só aparece com receita ou despesa paga (pendentes e transferências não somam)', async () => {
  const d1 = todayLocal()
  const d2 = addMonths(d1, -1)
  listWith([
    tx({ id: 1, date: d1, status: 'pendente', amountCents: 5000, description: 'Luz' }),
    tx({ id: 2, date: d1, kind: 'transferencia', destAccountId: 2, categoryId: null, amountCents: 10_000, description: 'Guardar' }),
    tx({ id: 3, date: d2, amountCents: 8640, description: 'Feira' })
  ])
  // Sem filtro, o total vem da API, que só soma os pagos sem transferências (o dia d1 não tem nenhum).
  api.transactions.daySums.mockResolvedValue([{ date: d2, spentCents: 8640, receivedCents: 0, count: 1 }])
  wrap(<Lancamentos />)
  const days = await screen.findAllByRole('region')
  const [only, paid] = [days.find((s) => within(s).queryByText('Luz'))!, days.find((s) => within(s).queryByText('Feira'))!]
  expect(within(only).getByRole('heading').parentElement).not.toHaveTextContent('R$')
  await waitFor(() => expect(within(paid).getByRole('heading').parentElement).toHaveTextContent('− R$ 86,40'))
})

describe('estado vazio com um botão principal só', () => {
  test('nenhum lançamento: só o "Lançar" do convite (o do topo some)', async () => {
    wrap(<Lancamentos />)
    expect(await screen.findByText('Nenhum lançamento ainda')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Lançar' })).toHaveLength(1)
  })

  test('sem nenhuma conta: o convite aponta primeiro para "Nova conta"', async () => {
    api.accounts.list.mockResolvedValue([])
    wrap(<Lancamentos />)
    expect(await screen.findByRole('button', { name: 'Nova conta' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nova conta' }).className).toMatch(/primary/)
    expect(screen.getByRole('button', { name: 'Lançar' }).className).not.toMatch(/primary/)
  })
})
