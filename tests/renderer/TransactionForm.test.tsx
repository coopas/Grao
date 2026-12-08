import { beforeEach, expect, test, vi } from 'vitest'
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

import { queryClient } from '../../src/renderer/queries'
import { TransactionForm } from '../../src/renderer/features/transaction-form/TransactionForm'
import { QuickEntry, openQuickEntry, openTransactionEditor } from '../../src/renderer/features/transaction-form/QuickEntry'
import { ToastProvider } from '../../src/renderer/ui/Toast'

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

test('no lançamento rápido, atalhos e botões ficam no rodapé fixo e "Lançar" envia o formulário', async () => {
  wrap(<QuickEntry />)
  act(() => openQuickEntry())
  const drawer = await screen.findByRole('dialog', { name: 'Novo lançamento' })
  const submit = await within(drawer).findByRole('button', { name: 'Lançar' })
  const footer = submit.closest('[data-dialog-footer]') as HTMLElement
  expect(footer).not.toBeNull()
  expect(submit.closest('[data-dialog-body]')).toBeNull()
  expect(footer).toHaveTextContent('Enter salva')
  await waitFor(() => expect(submit).toBeEnabled())
  await userEvent.click(submit)
  expect(await within(drawer).findByText('Informe um valor')).toBeInTheDocument()
})

function fireDate(input: HTMLElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

test('salvar a edição de um lançamento que sumiu avisa e fecha', async () => {
  const onGone = vi.fn()
  api.transactions.update.mockResolvedValue(GONE)
  wrap(<TransactionForm stored={tx() as never} onSaved={noop} onCancel={noop} onGone={onGone} />)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Salvar' })).toBeEnabled())
  await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
  expect(await screen.findByText('Esse lançamento já não existe.')).toBeInTheDocument()
  expect(onGone).toHaveBeenCalled()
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

test('valor ilegível diz "Valor inválido"; vazio diz "Informe um valor"', async () => {
  wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
  const amount = await screen.findByLabelText('Valor')
  await userEvent.type(amount, '1.23,45')
  await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
  expect(await screen.findByText('Valor inválido')).toBeInTheDocument()
  expect(screen.queryByText('Informe um valor')).not.toBeInTheDocument()

  await userEvent.clear(amount)
  await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
  expect(await screen.findByText('Informe um valor')).toBeInTheDocument()
  expect(api.transactions.create).not.toHaveBeenCalled()
})

test('linha do cartão não abre no formulário: aviso e nada de gaveta', async () => {
  wrap(<QuickEntry />)
  act(() => openTransactionEditor(tx({ accountId: null, cardId: 1, invoiceId: 12 }) as never))
  expect(await screen.findByText('Editar compras do cartão chega em breve')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByRole('button', { name: 'Salvar' })).toBeNull()
  act(() => openTransactionEditor(tx({ kind: 'transferencia', destCardId: 1, invoiceId: 12 }) as never))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('o formulário recusa editar uma linha do cartão (último recurso)', async () => {
  wrap(<TransactionForm stored={tx({ accountId: null, cardId: 1 }) as never} onSaved={noop} onCancel={noop} />)
  expect(await screen.findByText('Editar compras do cartão chega em breve')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Salvar' })).toBeNull()
  expect(api.transactions.update).not.toHaveBeenCalled()
})
