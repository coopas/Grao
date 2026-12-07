import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { GraoApi } from '../../src/shared/api'
import { todayLocal } from '../../src/shared/dates'

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn(), create: vi.fn(), update: vi.fn() },
  categories: { list: vi.fn() },
  transactions: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  tags: { list: vi.fn() },
  settings: { get: vi.fn(), set: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = api
})

import { invalidateAll, queryClient } from '../../src/renderer/queries'
import { TransactionForm } from '../../src/renderer/features/transaction-form/TransactionForm'
import { QuickEntry, openQuickEntry } from '../../src/renderer/features/transaction-form/QuickEntry'
import { Lancamentos } from '../../src/renderer/screens/Lancamentos'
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
})

async function pick(field: RegExp, option: string) {
  await userEvent.click(await screen.findByRole('button', { name: field }))
  await userEvent.click(await screen.findByRole('option', { name: new RegExp(option) }))
}

test('transferência esconde categoria e pede conta de destino', async () => {
  wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
  expect(await screen.findByText('Categoria')).toBeInTheDocument()
  expect(screen.queryByText('Para a conta')).not.toBeInTheDocument()

  await userEvent.click(screen.getByRole('radio', { name: 'Transferência' }))
  expect(screen.queryByText('Categoria')).not.toBeInTheDocument()
  expect(screen.getByText('Para a conta')).toBeInTheDocument()
})

test('salvar sem valor mostra o erro no campo e não chama a api', async () => {
  wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
  const amount = await screen.findByLabelText('Valor')
  await waitFor(() => expect(amount).toHaveFocus())
  await userEvent.keyboard('{Enter}')
  expect(await screen.findByText('Informe um valor')).toBeInTheDocument()
  expect(api.transactions.create).not.toHaveBeenCalled()
})

test('salvar despesa válida chama create com centavos e data de hoje', async () => {
  const onSaved = vi.fn()
  wrap(<TransactionForm onSaved={onSaved} onCancel={noop} />)
  await userEvent.type(await screen.findByLabelText('Valor'), '86,40')
  await pick(/^Conta/, 'Nubank')
  await pick(/^Categoria/, 'Mercado')
  await userEvent.click(screen.getByLabelText('Valor'))
  await userEvent.keyboard('{Enter}')

  await waitFor(() =>
    expect(api.transactions.create).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'despesa', amountCents: 8640, status: 'pago', date: todayLocal(), accountId: 1, categoryId: 11 })
    )
  )
  expect(onSaved).toHaveBeenCalledWith('close', expect.objectContaining({ accountId: 1 }))
  expect(api.settings.set).toHaveBeenCalledWith('ultimaConta', '1')
})

test('erros mapeados: conta de destino igual e categoria ausente', async () => {
  wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
  await userEvent.type(await screen.findByLabelText('Valor'), '10')
  await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
  expect(await screen.findByText('Escolha uma categoria')).toBeInTheDocument()

  await userEvent.click(screen.getByRole('radio', { name: 'Transferência' }))
  await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
  expect(await screen.findByText('Escolha a conta de destino (diferente da origem)')).toBeInTheDocument()
  expect(api.transactions.create).not.toHaveBeenCalled()
})

test('categorias do tipo escolhido, subcategoria recuada e arquivada escondida', async () => {
  wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
  await userEvent.click(await screen.findByRole('button', { name: /^Categoria/ }))
  const options = screen.getAllByRole('option')
  expect(options.map((o) => o.textContent)).toEqual(['Alimentação', 'Mercado'])
  expect(options[1]).toHaveAttribute('data-depth', '1')

  // Busca por digitação, sem acento.
  await userEvent.type(screen.getByRole('combobox', { name: 'Buscar categoria' }), 'alimentacao')
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Alimentação'])
  await userEvent.keyboard('{Enter}')
  expect(screen.getByRole('button', { name: /^Categoria/ })).toHaveTextContent('Alimentação')

  await userEvent.click(screen.getByRole('radio', { name: 'Receita' }))
  await userEvent.click(screen.getByRole('button', { name: /^Categoria/ }))
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Salário'])
})

test('edição mantém a conta e a categoria arquivadas que já tinha', async () => {
  const stored = tx({ accountId: 3, categoryId: 12 })
  wrap(<TransactionForm stored={stored as never} onSaved={noop} onCancel={noop} />)
  await waitFor(() => expect(screen.getByRole('button', { name: /^Conta/ })).toHaveTextContent('Conta antiga'))
  await userEvent.click(screen.getByRole('button', { name: /^Categoria/ }))
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toContain('Velhariaarquivada')
  await userEvent.keyboard('{Escape}')
  await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.transactions.update).toHaveBeenCalledWith(7, expect.objectContaining({ accountId: 3, categoryId: 12 })))
})

test('etiquetas: Enter e vírgula viram fichas e a grafia existente é reaproveitada', async () => {
  wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
  const input = await screen.findByLabelText('Etiquetas')
  await userEvent.type(input, 'VIAGEM{Enter}praia,')
  expect(screen.getByText('viagem')).toBeInTheDocument()
  expect(screen.getByText('praia')).toBeInTheDocument()
  expect(input).toHaveValue('')
  await userEvent.type(input, '{Backspace}')
  expect(screen.queryByText('praia')).not.toBeInTheDocument()
})

test('a última conta usada vem escolhida', async () => {
  api.settings.get.mockResolvedValue('2')
  wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
  await waitFor(() => expect(screen.getByRole('button', { name: /^Conta/ })).toHaveTextContent('Carteira'))
})

test('sem nenhuma conta o formulário pede para criar uma', async () => {
  api.accounts.list.mockResolvedValue([])
  wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
  expect(await screen.findByText('Crie uma conta primeiro')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Ir para Contas' })).toBeInTheDocument()
})

test('Ctrl+N abre o lançamento rápido; Ctrl+Enter salva e abre outro mantendo conta e data', async () => {
  wrap(<QuickEntry />)
  await userEvent.keyboard('{Control>}n{/Control}')
  const drawer = await screen.findByRole('dialog', { name: 'Novo lançamento' })
  await userEvent.type(await within(drawer).findByLabelText('Valor'), '12')
  await pick(/^Conta/, 'Carteira')
  await pick(/^Categoria/, 'Mercado')
  fireDate(within(drawer).getByLabelText('Data'), '2026-11-30')
  await userEvent.click(within(drawer).getByLabelText('Valor'))
  await userEvent.keyboard('{Control>}{Enter}{/Control}')

  await waitFor(() => expect(api.transactions.create).toHaveBeenCalledTimes(1))
  const again = await screen.findByRole('dialog', { name: 'Novo lançamento' })
  await waitFor(() => expect(within(again).getByLabelText('Valor')).toHaveValue(''))
  expect(within(again).getByRole('button', { name: /^Conta/ })).toHaveTextContent('Carteira')
  expect(within(again).getByLabelText('Data')).toHaveValue('2026-11-30')
  // Com a gaveta aberta, Ctrl+N não abre outra.
  await userEvent.keyboard('{Control>}n{/Control}')
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
})

test('Esc com algo digitado pergunta antes de descartar', async () => {
  wrap(<QuickEntry />)
  act(() => openQuickEntry())
  const drawer = await screen.findByRole('dialog', { name: 'Novo lançamento' })
  await userEvent.type(await within(drawer).findByLabelText('Valor'), '5')
  await userEvent.keyboard('{Escape}')
  const confirm = await screen.findByRole('dialog', { name: 'Descartar lançamento?' })
  await userEvent.click(within(confirm).getByRole('button', { name: 'Continuar editando' }))
  expect(screen.getByRole('dialog', { name: 'Novo lançamento' })).toBeInTheDocument()

  await userEvent.keyboard('{Escape}')
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Descartar lançamento?' })).getByRole('button', { name: 'Descartar' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

function fireDate(input: HTMLElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

// Lista

function listWith(rows: ReturnType<typeof tx>[]) {
  api.transactions.list.mockImplementation(async (f: { limit?: number }) =>
    f?.limit === 1 ? { rows: rows.slice(0, 1), total: rows.length } : { rows, total: rows.length }
  )
}

test('excluir mostra "Desfazer", que recria o lançamento devolvido', async () => {
  const row = tx()
  listWith([row])
  api.transactions.remove.mockResolvedValue({ ok: true, value: row })
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Feira' }))
  expect(api.transactions.remove).toHaveBeenCalledWith(7)
  expect(await screen.findByText('“Feira” foi excluído')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  const { id: _id, ...input } = row
  await waitFor(() => expect(api.transactions.create).toHaveBeenCalledWith(input))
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

test('salvar a edição de um lançamento que sumiu avisa e fecha', async () => {
  const onGone = vi.fn()
  api.transactions.update.mockResolvedValue(GONE)
  wrap(<TransactionForm stored={tx() as never} onSaved={noop} onCancel={noop} onGone={onGone} />)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Salvar' })).toBeEnabled())
  await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
  expect(await screen.findByText('Esse lançamento já não existe.')).toBeInTheDocument()
  expect(onGone).toHaveBeenCalled()
})

test('"Marcar como pago" grava pago mantendo a data, com Desfazer', async () => {
  const row = tx({ status: 'pendente', date: '2026-11-20' })
  listWith([row])
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: /Marcar como pago/ }))
  const { id: _id, ...input } = row
  expect(api.transactions.update).toHaveBeenCalledWith(7, { ...input, status: 'pago' })
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.transactions.update).toHaveBeenLastCalledWith(7, { ...input, status: 'pendente' }))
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

// Rodada de correções da revisão

test('duplicar com conta e categoria arquivadas deixa os campos vazios para escolher ativas', async () => {
  wrap(<TransactionForm preset={tx({ accountId: 3, categoryId: 12 }) as never} onSaved={noop} onCancel={noop} />)
  // A conta arquivada sai; entra a padrão (primeira ativa). A categoria arquivada fica vazia.
  await waitFor(() => expect(screen.getByRole('button', { name: /^Conta/ })).toHaveTextContent('Nubank'))
  expect(screen.getByRole('button', { name: /^Categoria/ })).toHaveTextContent('Escolha a categoria')
})

test('o botão de salvar espera contas e categorias carregarem', async () => {
  let release: (v: unknown) => void = noop
  api.categories.list.mockReturnValue(new Promise((r) => (release = r)))
  wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
  expect(await screen.findByRole('button', { name: 'Lançar' })).toBeDisabled()
  await act(async () => release(categories))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Lançar' })).toBeEnabled())
})

test('colar "viagem,casa,praia" nas etiquetas cria três fichas', async () => {
  wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
  const input = await screen.findByLabelText('Etiquetas')
  await userEvent.click(input)
  await userEvent.paste('viagem,casa,praia')
  for (const tag of ['viagem', 'casa', 'praia']) expect(screen.getByText(tag)).toBeInTheDocument()
  expect(input).toHaveValue('')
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

test('dois "Excluir" seguidos: cada aviso tem o seu Desfazer', async () => {
  const a = tx({ id: 7, description: 'Feira' })
  const b = tx({ id: 8, description: 'Padaria' })
  listWith([a, b])
  api.transactions.remove.mockImplementation(async (id: number) => ({ ok: true, value: id === 7 ? a : b }))
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Feira' }))
  await screen.findByText('“Feira” foi excluído')
  await userEvent.click(screen.getByRole('button', { name: 'Excluir Padaria' }))
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Desfazer' })).toHaveLength(2))
  await userEvent.click(screen.getAllByRole('button', { name: 'Desfazer' })[0])
  const { id: _id, ...input } = a
  await waitFor(() => expect(api.transactions.create).toHaveBeenCalledWith(input))
})

test('desfazer "Marcar como pago" de um lançamento que sumiu avisa', async () => {
  const row = tx({ status: 'pendente' })
  listWith([row])
  wrap(<Lancamentos />)
  await userEvent.click(await screen.findByRole('button', { name: 'Marcar como pago' }))
  const undo = await screen.findByRole('button', { name: 'Desfazer' })
  listWith([])
  api.transactions.update.mockResolvedValue(GONE)
  await userEvent.click(undo)
  expect(await screen.findByText('Esse lançamento já não existe.')).toBeInTheDocument()
})

test('falha ao carregar contas e categorias mostra o aviso e "Tentar de novo"', async () => {
  queryClient.setQueryDefaults(['categories'], { retry: false })
  api.categories.list.mockRejectedValueOnce(new Error('ponte caiu'))
  wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
  expect(await screen.findByText('Não foi possível carregar as contas e categorias.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Lançar' })).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Lançar' })).toBeEnabled())
  expect(screen.queryByText('Não foi possível carregar as contas e categorias.')).not.toBeInTheDocument()
  queryClient.setQueryDefaults(['categories'], {})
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
