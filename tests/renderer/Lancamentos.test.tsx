import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { GraoApi } from '../../src/shared/api'
import { addMonths, todayLocal } from '../../src/shared/dates'

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn(), create: vi.fn(), update: vi.fn() },
  categories: { list: vi.fn() },
  transactions: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), restore: vi.fn() },
  tags: { list: vi.fn() },
  settings: { get: vi.fn(), set: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = api
})

import { invalidateAll, queryClient } from '../../src/renderer/queries'
import { Lancamentos } from '../../src/renderer/screens/Lancamentos'
import { openLancamentosWith } from '../../src/renderer/features/transaction-list/preset'
import { rangeLabel } from '../../src/renderer/features/transaction-list/days'
import { ToastProvider } from '../../src/renderer/ui/Toast'
import { dayLabel, groupByDay } from '../../src/renderer/features/transaction-list/days'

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
/** O que o processo principal devolve quando o lançamento já não está no banco. */
const GONE = { ok: false, error: 'Esse item já não existe.', codes: ['nao-encontrado'] }

beforeEach(() => {
  queryClient.clear()
  api.accounts.list.mockReset().mockResolvedValue([nubank, carteira, antiga])
  api.categories.list.mockReset().mockResolvedValue(categories)
  api.tags.list.mockReset().mockResolvedValue(['viagem', 'casa'])
  api.settings.get.mockReset().mockResolvedValue(null)
  api.settings.set.mockReset().mockResolvedValue(undefined)
  api.transactions.list.mockReset().mockResolvedValue({ rows: [], total: 0 })
  api.transactions.create.mockReset().mockImplementation(async (i) => ({ ok: true, value: { id: 99, ...i } }))
  api.transactions.update.mockReset().mockImplementation(async (id, i) => ({ ok: true, value: { id, ...i } }))
  api.transactions.remove.mockReset()
  api.transactions.restore.mockReset().mockImplementation(async (row) => ({ ok: true, value: row }))
})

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

test('linhas do cartão (compra e pagamento de fatura) não oferecem editar nem duplicar', async () => {
  const compra = tx({ id: 30, description: 'Pizza', accountId: null, cardId: 1, invoiceId: 12 })
  const pagamento = tx({ id: 31, kind: 'transferencia', description: 'Pagamento da fatura', destCardId: 1, invoiceId: 11 })
  const conta = tx({ id: 32, description: 'Feira' })
  listWith([compra, pagamento, conta])
  wrap(<Lancamentos />)
  await screen.findByText('Pizza')
  for (const name of ['Pizza', 'Pagamento da fatura']) {
    expect(screen.queryByRole('button', { name: `Editar ${name}` })).toBeNull()
    expect(screen.queryByRole('button', { name: `Duplicar ${name}` })).toBeNull()
    expect(screen.getByRole('button', { name: `Excluir ${name}` })).toBeInTheDocument()
    expect(screen.getByText(name).closest('button')).toBeNull()
  }
  expect(screen.getByRole('button', { name: 'Editar Feira' })).toBeInTheDocument()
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
  })
})
