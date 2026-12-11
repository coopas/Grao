import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { GraoApi } from '../../../src/shared/api'
import { todayLocal } from '../../../src/shared/dates'

const api = vi.hoisted(() => ({
  people: { list: vi.fn(async () => []) },
  accounts: { list: vi.fn(), create: vi.fn(), update: vi.fn() },
  categories: { list: vi.fn() },
  transactions: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), updateGroup: vi.fn() },
  cards: { list: vi.fn(), choices: vi.fn(), invoices: vi.fn() },
  recurrences: { fromTransaction: vi.fn() },
  tags: { list: vi.fn() },
  settings: { get: vi.fn(), set: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = api
})

import { queryClient } from '../../../src/renderer/queries'
import { TransactionForm } from '../../../src/renderer/features/transaction-form/TransactionForm'
import { QuickEntry, openQuickEntry, openTransactionEditor } from '../../../src/renderer/features/transaction-form/QuickEntry'
import { ToastProvider } from '../../../src/renderer/ui/Toast'
import { installmentsPreview } from '../../../src/renderer/features/transaction-form/InstallmentsField'
import { go, useNav } from '../../../src/renderer/nav'

/** O valor em dinheiro como `formatBRL` escreve (espaços que não quebram dentro do valor). */
const brl = (s: string): string => s.replace(/([−+]) R\$\s/g, '$1\u00a0R$\u00a0').replace(/R\$\s/g, 'R$\u00a0')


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

/** Cartões: fecha dia 10, vence dia 15. */
const cardBase = {
  limitCents: 500_000, closingDay: 10, dueDay: 15, payAccountId: 1, artKey: null, archived: false,
  position: { owedCents: 0, committedCents: 0, availableCents: 500_000, openMonth: '2026-12' }, current: null, due: null
}
const roxinho = { ...cardBase, id: 5, name: 'Roxinho' }
const velho = { ...cardBase, id: 6, name: 'Cartão velho', archived: true }

const shiftMonth = (m: string, n: number) => {
  const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
/** O que `cards.choices` devolve para uma data: compra antes do dia 10 cai na fatura do mês; no dia 10 ou depois, na seguinte. */
function choicesFor(date: string) {
  const rule = Number(date.slice(8, 10)) < 10 ? date.slice(0, 7) : shiftMonth(date.slice(0, 7), 1)
  const options = [-1, 0, 1].map((n) => {
    const m = shiftMonth(rule, n)
    return { closeMonth: m, closingDate: `${m}-10`, dueDate: `${m}-15` }
  })
  return { rule, options }
}

/** Compra no cartão gravada (à vista ou parcela). */
const cardTx = (over: Partial<Record<string, unknown>> = {}) =>
  tx({
    accountId: null, cardId: 5, destCardId: null, invoiceId: 31, invoiceMoved: false, installment: null, recurrence: null,
    date: '2026-12-20', ...over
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
  // Hoje é 08/12/2026 (só a data é falsa; os relógios de espera continuam de verdade).
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 8, 12))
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
  api.transactions.updateGroup.mockReset().mockImplementation(async (id, i) => ({ ok: true, value: [{ id, ...i }] }))
  api.cards.list.mockReset().mockResolvedValue([roxinho, velho])
  api.cards.choices.mockReset().mockImplementation(async (_id: number, date: string) => ({ ok: true, value: choicesFor(date) }))
  api.cards.invoices.mockReset().mockResolvedValue({ ok: true, value: [] })
  api.recurrences.fromTransaction.mockReset().mockResolvedValue({ ok: true, value: { id: 70 } })
})

afterEach(() => {
  vi.useRealTimers()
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
  await pick(/^Onde/, 'Nubank')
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
  await waitFor(() => expect(screen.getByRole('button', { name: /^Onde/ })).toHaveTextContent('Conta antiga'))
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
  await waitFor(() => expect(screen.getByRole('button', { name: /^Onde/ })).toHaveTextContent('Carteira'))
})

test('sem nenhuma conta o formulário pede para criar uma', async () => {
  api.accounts.list.mockResolvedValue([])
  api.cards.list.mockResolvedValue([velho])
  wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
  expect(await screen.findByText('Crie uma conta primeiro')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Ir para Contas' })).toBeInTheDocument()
})

test('Ctrl+N abre o lançamento rápido; Ctrl+Enter salva e abre outro mantendo conta e data', async () => {
  wrap(<QuickEntry />)
  await userEvent.keyboard('{Control>}n{/Control}')
  const drawer = await screen.findByRole('dialog', { name: 'Novo lançamento' })
  await userEvent.type(await within(drawer).findByLabelText('Valor'), '12')
  await pick(/^Onde/, 'Carteira')
  await pick(/^Categoria/, 'Mercado')
  fireDate(within(drawer).getByLabelText('Data'), '2026-11-30')
  await userEvent.click(within(drawer).getByLabelText('Valor'))
  await userEvent.keyboard('{Control>}{Enter}{/Control}')

  await waitFor(() => expect(api.transactions.create).toHaveBeenCalledTimes(1))
  const again = await screen.findByRole('dialog', { name: 'Novo lançamento' })
  await waitFor(() => expect(within(again).getByLabelText('Valor')).toHaveValue(''))
  expect(within(again).getByRole('button', { name: /^Onde/ })).toHaveTextContent('Carteira')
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
  await waitFor(() => expect(screen.getByRole('button', { name: /^Onde/ })).toHaveTextContent('Nubank'))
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

test('pagamento de fatura não abre no formulário: aviso e nada de gaveta', async () => {
  wrap(<QuickEntry />)
  act(() => openTransactionEditor(tx({ kind: 'transferencia', destCardId: 5, invoiceId: 12 }) as never))
  expect(await screen.findByText('Para mudar um pagamento de fatura, exclua e pague de novo.')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByRole('button', { name: 'Salvar' })).toBeNull()
})

test('o formulário recusa editar um pagamento de fatura (último recurso)', async () => {
  wrap(<TransactionForm stored={tx({ kind: 'transferencia', destCardId: 5, invoiceId: 12 }) as never} onSaved={noop} onCancel={noop} />)
  expect(await screen.findByText('Para mudar um pagamento de fatura, exclua e pague de novo.')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Salvar' })).toBeNull()
})

// Compra no cartão

/** Preenche valor, categoria e data de uma despesa nova. */
async function fillPurchase(value: string, date = '2026-12-20') {
  await userEvent.type(await screen.findByLabelText(/^Valor/), value)
  await pick(/^Categoria/, 'Mercado')
  fireDate(screen.getByLabelText('Data'), date)
}

const ondeButton = () => screen.getByRole('button', { name: /^Onde/ })
/** A prévia das parcelas, como se lê (os pedaços ficam em spans que não quebram). */
const preview = () => document.querySelector('[id$="-parcelas-previa"]')?.textContent ?? null

/** `scrollIntoView` do jsdom (que não tem um), devolvido ao fim do teste. */
const realScroll = Element.prototype.scrollIntoView
afterEach(() => {
  Element.prototype.scrollIntoView = realScroll
})
function stubScroll() {
  const fn = vi.fn()
  Element.prototype.scrollIntoView = fn
  return fn
}

describe('compra no cartão', () => {
  test('"Onde" tem contas e cartões em grupos; o cartão arquivado fica de fora e o cartão mostra o fechamento', async () => {
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await waitFor(() => expect(ondeButton()).toHaveTextContent('Nubank'))
    await userEvent.click(ondeButton())
    const list = screen.getByRole('listbox')
    expect(within(within(list).getByRole('group', { name: 'Contas' })).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Nubank', 'Carteira'
    ])
    const cards = within(list).getByRole('group', { name: 'Cartões' })
    expect(within(cards).getAllByRole('option').map((o) => o.textContent)).toEqual(['Roxinhofecha dia 10'])
  })

  test('com cartão, a situação some e aparece a fatura de cards.choices; trocar a data relê a fatura', async () => {
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    fireDate(await screen.findByLabelText('Data'), '2026-12-20')
    expect(screen.getByText('Situação')).toBeInTheDocument()
    await pick(/^Onde/, 'Roxinho')
    expect(screen.queryByText('Situação')).toBeNull()
    expect(screen.queryByRole('radio', { name: 'Pendente' })).toBeNull()
    expect(await screen.findByText(/Entra na fatura de janeiro de 2027 · vence em 15 de janeiro/)).toBeInTheDocument()
    expect(api.cards.choices).toHaveBeenLastCalledWith(5, '2026-12-20')

    fireDate(screen.getByLabelText('Data'), '2026-12-05')
    expect(await screen.findByText(/Entra na fatura de dezembro · vence em 15 de dezembro/)).toBeInTheDocument()
    expect(api.cards.choices).toHaveBeenLastCalledWith(5, '2026-12-05')
  })

  test('fatura que já fechou ou já foi paga é dita com todas as letras (e é aceita)', async () => {
    api.cards.invoices.mockResolvedValue({
      ok: true,
      value: [{ id: 30, cardId: 5, closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-11-15', state: 'paga' }]
    })
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    fireDate(await screen.findByLabelText('Data'), '2026-11-20')
    await pick(/^Onde/, 'Roxinho')
    expect(await screen.findByText(/Entra na fatura de dezembro/)).toBeInTheDocument()
    expect(screen.queryByText(/já fechou/)).toBeNull()
    fireDate(screen.getByLabelText('Data'), '2026-11-05')
    expect(await screen.findByText(/Entra na fatura de novembro/)).toBeInTheDocument()
    expect(await screen.findByText(/Essa fatura já foi paga/)).toBeInTheDocument()
  })

  test('"mudar" oferece a anterior e a seguinte e envia invoiceMonth', async () => {
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await pick(/^Onde/, 'Roxinho')
    await fillPurchase('42,90')
    await screen.findByText(/Entra na fatura de janeiro de 2027/)
    await userEvent.click(screen.getByRole('button', { name: /^mudar/ }))
    const choices = screen.getByRole('radiogroup', { name: 'Fatura da compra' })
    expect(within(choices).getAllByRole('radio').map((r) => r.textContent)).toEqual([
      'Dezembro', 'Janeiro', 'Fevereiro'
    ])
    await userEvent.click(within(choices).getByRole('radio', { name: /Fevereiro/ }))
    expect(await screen.findByText(/Entra na fatura de fevereiro de 2027/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    await waitFor(() =>
      expect(api.transactions.create).toHaveBeenCalledWith(expect.objectContaining({ cardId: 5, invoiceMonth: '2027-02' }))
    )
  })

  test('compra à vista no cartão: cardId, sem conta, sempre paga, centavos inteiros e sem invoiceMonth', async () => {
    const onSaved = vi.fn()
    wrap(<TransactionForm onSaved={onSaved} onCancel={noop} />)
    await pick(/^Onde/, 'Roxinho')
    await fillPurchase('86,40')
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    await waitFor(() => expect(api.transactions.create).toHaveBeenCalledTimes(1))
    const sent = api.transactions.create.mock.calls[0][0]
    expect(sent).toMatchObject({ kind: 'despesa', status: 'pago', amountCents: 8640, accountId: null, cardId: 5, date: '2026-12-20' })
    expect(sent.invoiceMonth ?? null).toBeNull()
    expect(sent.installments ?? 1).toBe(1)
    expect(onSaved).toHaveBeenCalledWith('close', expect.objectContaining({ cardId: 5, accountId: null }))
    // O último "Onde" fica em `ultimoOnde`; `ultimaConta` só guarda contas.
    expect(api.settings.set).toHaveBeenCalledWith('ultimoOnde', 'cartao:5')
    expect(api.settings.set).not.toHaveBeenCalledWith('ultimaConta', expect.anything())
  })

  test('parcelas: prévia com o resto na primeira, "Valor total" e envio de installments', async () => {
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await pick(/^Onde/, 'Roxinho')
    await fillPurchase('100,01')
    const count = screen.getByLabelText('Parcelas')
    await userEvent.clear(count)
    await userEvent.type(count, '3')
    expect(screen.getByLabelText('Valor total')).toBeInTheDocument()
    // Compra em 20/12 (fecha dia 10): a 1ª na fatura de janeiro, a 3ª na de março (faturas seguidas).
    await waitFor(() => expect(preview()).toBe(brl('3× · 1ª de R$ 33,35, depois R$ 33,33 · última na fatura de março de 2027')))
    await userEvent.click(screen.getByRole('button', { name: 'Mais uma parcela' }))
    expect(preview()).toBe(brl('4× · 1ª de R$ 25,01, depois R$ 25,00 · última na fatura de abril de 2027'))
    expect(installmentsPreview(10_000, 4, 'fatura de abril de 2027')).toEqual({ split: brl('4× de R$ 25,00'), last: 'última na fatura de abril de 2027' })
    expect(installmentsPreview(3, 4, 'fatura de abril de 2027')).toEqual({ split: 'O valor não dá 4 parcelas de pelo menos R$ 0,01', last: null })
    await userEvent.click(screen.getByRole('button', { name: 'Menos uma parcela' }))
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    await waitFor(() =>
      expect(api.transactions.create).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'despesa', status: 'pago', amountCents: 10_001, accountId: null, cardId: 5, installments: 3 })
      )
    )
  })

  test('sem "Parcelas" em receita, transferência, conta e edição', async () => {
    const { unmount } = wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await waitFor(() => expect(ondeButton()).toHaveTextContent('Nubank'))
    expect(screen.queryByLabelText('Parcelas')).toBeNull()
    await pick(/^Onde/, 'Roxinho')
    expect(screen.getByLabelText('Parcelas')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: 'Receita' }))
    expect(screen.queryByLabelText('Parcelas')).toBeNull()
    expect(await screen.findByText(/Estorno ou crédito/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: 'Transferência' }))
    expect(screen.queryByLabelText('Parcelas')).toBeNull()
    unmount()

    wrap(<TransactionForm stored={cardTx() as never} onSaved={noop} onCancel={noop} />)
    await waitFor(() => expect(ondeButton()).toHaveTextContent('Roxinho'))
    expect(screen.queryByLabelText('Parcelas')).toBeNull()
  })

  test('transferência: só contas em "De" e "Para a conta", com o caminho para pagar a fatura', async () => {
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await userEvent.click(await screen.findByRole('radio', { name: 'Transferência' }))
    await userEvent.click(screen.getByRole('button', { name: /^De qual conta/ }))
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Nubank', 'Carteira'])
    await userEvent.keyboard('{Escape}')
    expect(screen.getByText(/Pagar a fatura de um cartão/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cartões' })).toBeInTheDocument()
  })

  test('editar compra à vista no cartão mantém cartão e fatura', async () => {
    api.cards.invoices.mockResolvedValue({
      ok: true,
      value: [{ id: 31, cardId: 5, closeMonth: '2027-02', closingDate: '2027-02-10', dueDate: '2027-02-15', state: 'aberta' }]
    })
    wrap(<TransactionForm stored={cardTx({ invoiceMoved: true }) as never} onSaved={noop} onCancel={noop} />)
    await waitFor(() => expect(ondeButton()).toHaveTextContent('Roxinho'))
    // A fatura em que a compra está (movida à mão para fevereiro), não a da regra.
    expect(await screen.findByText(/Está na fatura de fevereiro de 2027/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(api.transactions.update).toHaveBeenCalledTimes(1))
    const [id, sent] = api.transactions.update.mock.calls[0]
    expect(id).toBe(7)
    expect(sent).toMatchObject({ cardId: 5, accountId: null, status: 'pago' })
    expect(sent.invoiceMonth ?? null).toBeNull()
  })

  test('o último "Onde" é lembrado entre aberturas (e cai para a última conta)', async () => {
    api.settings.get.mockImplementation(async (key: string) => (key === 'ultimoOnde' ? 'cartao:5' : '2'))
    const first = wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await waitFor(() => expect(ondeButton()).toHaveTextContent('Roxinho'))
    // Transferência não sai de cartão: vale a última conta.
    await userEvent.click(screen.getByRole('radio', { name: 'Transferência' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^De qual conta/ })).toHaveTextContent('Carteira'))
    first.unmount()

    queryClient.clear()
    api.settings.get.mockImplementation(async (key: string) => (key === 'ultimoOnde' ? 'cartao:6' : '2'))
    const second = wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    // Cartão arquivado: vale a última conta.
    await waitFor(() => expect(ondeButton()).toHaveTextContent('Carteira'))
    second.unmount()

    // Sem `ultimoOnde`, vale o `ultimaConta` antigo, inclusive o formato 'cartao:<id>;<conta>' de antes.
    queryClient.clear()
    api.settings.get.mockImplementation(async (key: string) => (key === 'ultimoOnde' ? null : 'cartao:5;2'))
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await waitFor(() => expect(ondeButton()).toHaveTextContent('Roxinho'))
  })

  test('Ctrl+Enter no cartão salva e abre outro mantendo o cartão e a data', async () => {
    wrap(<QuickEntry />)
    act(() => openQuickEntry())
    const drawer = await screen.findByRole('dialog', { name: 'Novo lançamento' })
    await pick(/^Onde/, 'Roxinho')
    await fillPurchase('12')
    await userEvent.click(within(drawer).getByLabelText(/^Valor/))
    await userEvent.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(api.transactions.create).toHaveBeenCalledTimes(1))
    const again = await screen.findByRole('dialog', { name: 'Novo lançamento' })
    await waitFor(() => expect(within(again).getByLabelText(/^Valor/)).toHaveValue(''))
    expect(within(again).getByRole('button', { name: /^Onde/ })).toHaveTextContent('Roxinho')
    expect(within(again).getByLabelText('Data')).toHaveValue('2026-12-20')
  })

  test('códigos parcelas, fatura e cartao da api aparecem ao lado dos campos certos', async () => {
    api.transactions.create.mockResolvedValue({ ok: false, error: 'Dados inválidos', codes: ['parcelas', 'fatura', 'cartao'] })
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await pick(/^Onde/, 'Roxinho')
    await fillPurchase('100,00')
    await screen.findByText(/Entra na fatura/)
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    await waitFor(() => expect(ondeButton()).toHaveAccessibleDescription('Escolha um cartão ativo'))
    expect(screen.getByLabelText('Parcelas')).toHaveAccessibleDescription(/Parcelas de 1 a 24/)
    expect(screen.getByRole('button', { name: /^mudar/ })).toHaveAccessibleDescription(/Escolha a fatura/)
    expect(screen.queryByText('Dados inválidos')).toBeNull()
  })

  test('falha no envio rola até o primeiro campo inválido e o foca', async () => {
    const scrolled = stubScroll()
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await userEvent.type(await screen.findByLabelText(/^Valor/), '10')
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    const category = screen.getByRole('button', { name: /^Categoria/ })
    await waitFor(() => expect(category).toHaveFocus())
    expect(scrolled).toHaveBeenCalled()
  })
})

describe('editar uma parcela', () => {
  const group = [1, 2, 3, 4, 5, 6].map((n) =>
    cardTx({ id: 40 + n, description: 'Geladeira', amountCents: 5000, installment: { group: 9, number: n, count: 6 }, invoiceId: 30 + n })
  )
  const p2 = group[1]

  beforeEach(() => {
    api.transactions.list.mockImplementation(async () => ({ rows: group, total: group.length }))
  })

  test('mostra "Parcela 2 de 6" sem cartão nem parcelas para mudar', async () => {
    wrap(<TransactionForm stored={p2 as never} onSaved={noop} onCancel={noop} />)
    expect(await screen.findByText(/Parcela 2 de 6/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Onde/ })).toBeNull()
    expect(screen.queryByLabelText('Parcelas')).toBeNull()
    expect(screen.queryByRole('radio', { name: 'Receita' })).toBeNull()
  })

  test('mudar o valor pergunta o escopo, com o valor de cada parcela; "Esta e as próximas" chama updateGroup', async () => {
    wrap(<TransactionForm stored={p2 as never} onSaved={noop} onCancel={noop} />)
    const amount = await screen.findByLabelText(/^Valor/)
    await userEvent.clear(amount)
    await userEvent.type(amount, '60,00')
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    const ask = await screen.findByRole('dialog', { name: 'Salvar a parcela 2/6' })
    expect(ask).toHaveTextContent('cada uma das 5 parcelas passa de R$ 50,00 para R$ 60,00')
    expect(ask).toHaveTextContent('descrição, categoria, observação e etiquetas também vão para as seguintes')
    expect(api.transactions.update).not.toHaveBeenCalled()
    await userEvent.click(within(ask).getByRole('button', { name: /^Esta e as próximas/ }))
    await waitFor(() => expect(api.transactions.updateGroup).toHaveBeenCalledWith(42, expect.objectContaining({ amountCents: 6000, cardId: 5 })))
    expect(api.transactions.update).not.toHaveBeenCalled()
  })

  test('"Só esta parcela" chama update', async () => {
    wrap(<TransactionForm stored={p2 as never} onSaved={noop} onCancel={noop} />)
    const description = await screen.findByLabelText('Descrição')
    await userEvent.type(description, ' nova')
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    const ask = await screen.findByRole('dialog', { name: 'Salvar a parcela 2/6' })
    await userEvent.click(within(ask).getByRole('button', { name: /^Só esta parcela/ }))
    await waitFor(() => expect(api.transactions.update).toHaveBeenCalledWith(42, expect.objectContaining({ description: 'Geladeira nova' })))
    expect(api.transactions.updateGroup).not.toHaveBeenCalled()
  })

  test('mudar só a observação, ou nada, salva esta parcela sem perguntar', async () => {
    wrap(<TransactionForm stored={p2 as never} onSaved={noop} onCancel={noop} />)
    await userEvent.type(await screen.findByLabelText('Observação'), 'garantia')
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(api.transactions.update).toHaveBeenCalledWith(42, expect.objectContaining({ notes: 'garantia' })))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('com a data mudada, "Esta e as próximas" não vale (a data só muda nesta parcela)', async () => {
    wrap(<TransactionForm stored={p2 as never} onSaved={noop} onCancel={noop} />)
    const amount = await screen.findByLabelText(/^Valor/)
    await userEvent.clear(amount)
    await userEvent.type(amount, '60,00')
    fireDate(screen.getByLabelText('Data'), '2027-01-22')
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    const ask = await screen.findByRole('dialog', { name: 'Salvar a parcela 2/6' })
    expect(within(ask).getByRole('button', { name: /^Esta e as próximas/ })).toBeDisabled()
    expect(ask).toHaveTextContent('A data só muda nesta parcela')
  })
})

describe('Repetir todo mês', () => {
  test('ligado numa compra no cartão: cria o lançamento e depois a recorrência a partir dele', async () => {
    api.transactions.create.mockImplementation(async (i) => ({ ok: true, value: { id: 55, ...i } }))
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await pick(/^Onde/, 'Roxinho')
    await fillPurchase('39,90')
    await userEvent.click(screen.getByRole('switch', { name: 'Repetir todo mês' }))
    expect(screen.getByText(/entra sozinha na fatura todo mês/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    await waitFor(() => expect(api.recurrences.fromTransaction).toHaveBeenCalledWith(55, true))
    expect(api.transactions.create.mock.invocationCallOrder[0]).toBeLessThan(api.recurrences.fromTransaction.mock.invocationCallOrder[0])
    expect(await screen.findByText('Lançamento salvo e repetido todo mês')).toBeInTheDocument()
  })

  test('na conta: pendente para confirmar, ou paga com "Lançar automaticamente"', async () => {
    api.transactions.create.mockImplementation(async (i) => ({ ok: true, value: { id: 56, ...i } }))
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await waitFor(() => expect(ondeButton()).toHaveTextContent('Nubank'))
    await fillPurchase('120,00', '2026-12-08')
    await userEvent.click(screen.getByRole('switch', { name: 'Repetir todo mês' }))
    expect(screen.getByText(/lança como pendente no dia 8 para você confirmar/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('switch', { name: 'Lançar automaticamente' }))
    expect(screen.getByText(/lança como paga no dia 8/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    await waitFor(() => expect(api.recurrences.fromTransaction).toHaveBeenCalledWith(56, true))
  })

  test('se a recorrência falha, o lançamento fica e o aviso oferece tentar de novo', async () => {
    api.transactions.create.mockImplementation(async (i) => ({ ok: true, value: { id: 57, ...i } }))
    api.recurrences.fromTransaction.mockResolvedValueOnce({ ok: false, error: 'Algo deu errado. Nada foi alterado.' })
    const onSaved = vi.fn()
    wrap(<TransactionForm onSaved={onSaved} onCancel={noop} />)
    await waitFor(() => expect(ondeButton()).toHaveTextContent('Nubank'))
    await fillPurchase('120,00')
    await userEvent.click(screen.getByRole('switch', { name: 'Repetir todo mês' }))
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    expect(await screen.findByText('Lançamento salvo, mas não deu para repetir todo mês')).toBeInTheDocument()
    expect(onSaved).toHaveBeenCalled()
    expect(api.transactions.remove).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(api.recurrences.fromTransaction).toHaveBeenCalledTimes(2))
    expect(api.recurrences.fromTransaction).toHaveBeenLastCalledWith(57, false)
    expect(await screen.findByText('Agora repete todo mês')).toBeInTheDocument()
    expect(api.transactions.create).toHaveBeenCalledTimes(1)
  })

  test('numa transferência nova: repete todo mês, de uma conta para a outra', async () => {
    api.transactions.create.mockImplementation(async (i) => ({ ok: true, value: { id: 58, ...i } }))
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await userEvent.type(await screen.findByLabelText('Valor'), '500,00')
    await userEvent.click(screen.getByRole('radio', { name: 'Transferência' }))
    await pick(/^Para a conta/, 'Carteira')
    await userEvent.click(screen.getByRole('switch', { name: 'Repetir todo mês' }))
    await userEvent.click(screen.getByRole('switch', { name: 'Lançar automaticamente' }))
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    await waitFor(() => expect(api.recurrences.fromTransaction).toHaveBeenCalledWith(58, true))
    expect(api.transactions.create).toHaveBeenCalledWith(expect.objectContaining({ kind: 'transferencia', accountId: 1, destAccountId: 2 }))
  })

  test('não aparece em compra parcelada nem na edição', async () => {
    const { unmount } = wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    expect(await screen.findByRole('switch', { name: 'Repetir todo mês' })).toBeInTheDocument()
    await pick(/^Onde/, 'Roxinho')
    const count = screen.getByLabelText('Parcelas')
    await userEvent.clear(count)
    await userEvent.type(count, '2')
    expect(screen.queryByRole('switch', { name: 'Repetir todo mês' })).toBeNull()
    await userEvent.click(screen.getByRole('radio', { name: 'Transferência' }))
    expect(screen.getByRole('switch', { name: 'Repetir todo mês' })).toBeInTheDocument()
    unmount()
    wrap(<TransactionForm stored={tx() as never} onSaved={noop} onCancel={noop} />)
    await screen.findByRole('button', { name: 'Salvar' })
    expect(screen.queryByRole('switch', { name: 'Repetir todo mês' })).toBeNull()
  })
})

// Rodada 1 de correções

/** Um cartão com 250 linhas antes do grupo: o diálogo de escopo tem de ler até o fim. */
function bigCard(groupRows: ReturnType<typeof cardTx>[]) {
  const others = Array.from({ length: 250 }, (_, i) => cardTx({ id: 1000 + i, description: `Outra ${i}`, date: '2027-03-01' }))
  const all = [...others, ...groupRows]
  api.transactions.list.mockImplementation(async (f: { limit?: number; offset?: number }) => {
    const offset = f?.offset ?? 0
    return { rows: all.slice(offset, offset + (f?.limit ?? 100)), total: all.length }
  })
}

describe('rodada 1', () => {
  test('a última parcela é dita pela fatura, também com a primeira escolhida em "mudar"', async () => {
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await pick(/^Onde/, 'Roxinho')
    await fillPurchase('450,01', '2026-12-08')
    const count = screen.getByLabelText('Parcelas')
    await userEvent.clear(count)
    await userEvent.type(count, '3')
    // 08/12, antes do dia 10: a 1ª na fatura de dezembro, a 3ª na de fevereiro.
    await waitFor(() => expect(preview()).toBe(brl('3× · 1ª de R$ 150,01, depois R$ 150,00 · última na fatura de fevereiro de 2027')))
    await userEvent.click(screen.getByRole('button', { name: /^mudar/ }))
    await userEvent.click(screen.getByRole('radio', { name: /Janeiro/ }))
    // A api põe as parcelas em faturas seguidas a partir da escolhida: a última vai junto.
    expect(preview()).toBe(brl('3× · 1ª de R$ 150,01, depois R$ 150,00 · última na fatura de março de 2027'))
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    await waitFor(() =>
      expect(api.transactions.create).toHaveBeenCalledWith(expect.objectContaining({ installments: 3, invoiceMonth: '2027-01' }))
    )
  })

  test('nada velho vai junto: depois de "mudar", trocar data, "Onde" ou tipo volta para a regra', async () => {
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await pick(/^Onde/, 'Roxinho')
    await fillPurchase('10,00')
    const choose = async () => {
      await userEvent.click(await screen.findByRole('button', { name: /^mudar/ }))
      await userEvent.click(screen.getByRole('radio', { name: /Fevereiro/ }))
    }
    await choose()
    fireDate(screen.getByLabelText('Data'), '2026-12-21')
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    await waitFor(() => expect(api.transactions.create).toHaveBeenCalledTimes(1))
    expect(api.transactions.create.mock.calls[0][0].invoiceMonth ?? null).toBeNull()
  })

  test('nada velho vai junto: "mudar" e depois uma conta, ou transferência, não leva invoiceMonth nem cartão', async () => {
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await pick(/^Onde/, 'Roxinho')
    await fillPurchase('10,00')
    await userEvent.click(await screen.findByRole('button', { name: /^mudar/ }))
    await userEvent.click(screen.getByRole('radio', { name: /Fevereiro/ }))
    await pick(/^Onde/, 'Carteira')
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    await waitFor(() => expect(api.transactions.create).toHaveBeenCalledTimes(1))
    const sent = api.transactions.create.mock.calls[0][0]
    expect(sent).toMatchObject({ accountId: 2, cardId: null })
    expect(sent.invoiceMonth ?? null).toBeNull()
  })

  test('editar compra à vista: do cartão para a conta e da conta para o cartão', async () => {
    const first = wrap(<TransactionForm stored={cardTx() as never} onSaved={noop} onCancel={noop} />)
    await waitFor(() => expect(ondeButton()).toHaveTextContent('Roxinho'))
    await pick(/^Onde/, 'Nubank')
    expect(screen.getByText('Situação')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(api.transactions.update).toHaveBeenCalledTimes(1))
    expect(api.transactions.update.mock.calls[0][1]).toMatchObject({ accountId: 1, cardId: null })
    expect(api.transactions.update.mock.calls[0][1].invoiceMonth ?? null).toBeNull()
    first.unmount()

    wrap(<TransactionForm stored={tx({ status: 'pendente' }) as never} onSaved={noop} onCancel={noop} />)
    await waitFor(() => expect(ondeButton()).toHaveTextContent('Nubank'))
    await pick(/^Onde/, 'Roxinho')
    expect(await screen.findByText(/Entra na fatura de dezembro/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(api.transactions.update).toHaveBeenCalledTimes(2))
    expect(api.transactions.update.mock.calls[1][1]).toMatchObject({ accountId: null, cardId: 5, status: 'pago' })
  })

  test('editar a data de uma compra à vista mostra a fatura da regra para a data nova', async () => {
    api.cards.invoices.mockResolvedValue({
      ok: true,
      value: [{ id: 31, cardId: 5, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-15', state: 'aberta' }]
    })
    wrap(<TransactionForm stored={cardTx() as never} onSaved={noop} onCancel={noop} />)
    expect(await screen.findByText(/Está na fatura de janeiro de 2027/)).toBeInTheDocument()
    fireDate(screen.getByLabelText('Data'), '2027-01-12')
    expect(await screen.findByText(/Entra na fatura de fevereiro de 2027/)).toBeInTheDocument()
  })

  test('"já fechou": compra numa fatura fechada avisa; o estorno diz que abate; sem mudança na edição, nada', async () => {
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await pick(/^Onde/, 'Roxinho')
    fireDate(screen.getByLabelText('Data'), '2026-11-05')
    expect(await screen.findByText('Essa fatura já fechou: o total dela muda.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: 'Receita' }))
    expect(await screen.findByText('Essa fatura já fechou: este estorno abate a fatura assim mesmo.')).toBeInTheDocument()
  })

  test('editar uma compra numa fatura paga só avisa depois de mudar o valor', async () => {
    api.cards.invoices.mockResolvedValue({
      ok: true,
      value: [{ id: 30, cardId: 5, closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-11-15', state: 'paga' }]
    })
    wrap(<TransactionForm stored={cardTx({ invoiceId: 30, date: '2026-11-05' }) as never} onSaved={noop} onCancel={noop} />)
    expect(await screen.findByText(/Está na fatura de novembro/)).toBeInTheDocument()
    expect(screen.queryByText(/Essa fatura já foi paga/)).toBeNull()
    const amount = screen.getByLabelText(/^Valor/)
    await userEvent.clear(amount)
    await userEvent.type(amount, '99,00')
    expect(await screen.findByText('Essa fatura já foi paga: com esta compra, ela volta a ter o que pagar.')).toBeInTheDocument()
  })

  test('estorno no cartão escolhe uma categoria de despesa (abate o gasto dela); receita em conta, de receita', async () => {
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await pick(/^Onde/, 'Roxinho')
    await userEvent.click(screen.getByRole('radio', { name: 'Receita' }))
    expect(screen.getByText('O estorno abate o gasto da categoria escolhida.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /^Categoria/ }))
    let names = screen.getAllByRole('option').map((o) => o.textContent)
    expect(names.join('|')).toContain('Mercado')
    expect(names.join('|')).not.toContain('Salário')
    await userEvent.keyboard('{Escape}')
    await pick(/^Onde/, 'Nubank')
    await userEvent.click(screen.getByRole('button', { name: /^Categoria/ }))
    names = screen.getAllByRole('option').map((o) => o.textContent)
    expect(names.join('|')).toContain('Salário')
    expect(names.join('|')).not.toContain('Mercado')
  })

  test('estorno no cartão não oferece "Repetir todo mês"', async () => {
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await pick(/^Onde/, 'Roxinho')
    expect(screen.getByRole('switch', { name: 'Repetir todo mês' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: 'Receita' }))
    expect(screen.queryByRole('switch', { name: 'Repetir todo mês' })).toBeNull()
  })

  test('Ctrl+Enter com "Repetir todo mês": uma recorrência só, e o formulário seguinte volta com a chave desligada', async () => {
    api.transactions.create.mockImplementation(async (i) => ({ ok: true, value: { id: 58, ...i } }))
    wrap(<QuickEntry />)
    act(() => openQuickEntry())
    const drawer = await screen.findByRole('dialog', { name: 'Novo lançamento' })
    await waitFor(() => expect(within(drawer).getByRole('button', { name: /^Onde/ })).toHaveTextContent('Nubank'))
    await fillPurchase('120,00')
    await userEvent.click(screen.getByRole('switch', { name: 'Repetir todo mês' }))
    await userEvent.click(within(drawer).getByLabelText(/^Valor/))
    await userEvent.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(api.recurrences.fromTransaction).toHaveBeenCalledTimes(1))
    const again = await screen.findByRole('dialog', { name: 'Novo lançamento' })
    await waitFor(() => expect(within(again).getByLabelText(/^Valor/)).toHaveValue(''))
    expect(within(again).getByRole('switch', { name: 'Repetir todo mês' })).toHaveAttribute('aria-checked', 'false')
    expect(api.recurrences.fromTransaction).toHaveBeenCalledWith(58, false)
  })

  test('o link "Cartões" da transferência fecha o formulário e abre a tela', async () => {
    function Tela() {
      return <span data-testid="tela">{useNav().screen}</span>
    }
    act(() => go('lancamentos'))
    const onCancel = vi.fn()
    wrap(
      <>
        <Tela />
        <TransactionForm onSaved={noop} onCancel={onCancel} />
      </>
    )
    await userEvent.click(await screen.findByRole('radio', { name: 'Transferência' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cartões' }))
    expect(onCancel).toHaveBeenCalled()
    expect(screen.getByTestId('tela')).toHaveTextContent('cartoes')
  })

  test('cartões que não carregam: "Onde" fica na conta e o formulário oferece tentar de novo', async () => {
    queryClient.setQueryDefaults(['cards'], { retry: false })
    api.cards.list.mockRejectedValueOnce(new Error('ponte caiu'))
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await waitFor(() => expect(ondeButton()).toHaveTextContent('Nubank'))
    expect(await screen.findByText('Não foi possível carregar os cartões.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Lançar' })).toBeEnabled()
    await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(screen.queryByText('Não foi possível carregar os cartões.')).toBeNull())
    await userEvent.click(ondeButton())
    expect(screen.getByRole('option', { name: /Roxinho/ })).toBeInTheDocument()
    queryClient.setQueryDefaults(['cards'], {})
  })

  test('erro de fatura leva o foco a "mudar"', async () => {
    stubScroll()
    api.transactions.create.mockResolvedValue({ ok: false, error: 'Dados inválidos', codes: ['fatura'] })
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await pick(/^Onde/, 'Roxinho')
    await fillPurchase('10,00')
    await screen.findByRole('button', { name: /^mudar/ })
    await userEvent.click(screen.getByRole('button', { name: 'Lançar' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^mudar/ })).toHaveFocus())
  })

  test('erro no cartão de uma parcela em edição rola até ele e foca a mensagem, que é lida', async () => {
    const scrolled = stubScroll()
    const p2 = cardTx({ id: 42, amountCents: 5000, installment: { group: 9, number: 2, count: 6 } })
    api.transactions.update.mockResolvedValue({ ok: false, error: 'Dados inválidos', codes: ['parcelas'] })
    wrap(<TransactionForm stored={p2 as never} onSaved={noop} onCancel={noop} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Salvar' }))
    const message = await screen.findByText('Parcelas de 1 a 24, cada uma de pelo menos R$ 0,01')
    expect(message).toHaveAttribute('role', 'alert')
    await waitFor(() => expect(message).toHaveFocus())
    expect(scrolled).toHaveBeenCalled()
  })

  test('escopo num cartão com 250 linhas: lê até o fim, a partir da data da parcela, e diz quantas e quanto', async () => {
    const group = [1, 2, 3, 4, 5, 6].map((n) =>
      cardTx({ id: 40 + n, description: 'Geladeira', amountCents: 5000, installment: { group: 9, number: n, count: 6 } })
    )
    bigCard(group)
    wrap(<TransactionForm stored={group[1] as never} onSaved={noop} onCancel={noop} />)
    const amount = await screen.findByLabelText(/^Valor/)
    await userEvent.clear(amount)
    await userEvent.type(amount, '60,00')
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    const ask = await screen.findByRole('dialog', { name: 'Salvar a parcela 2/6' })
    await waitFor(() => expect(ask).toHaveTextContent('cada uma das 5 parcelas passa de R$ 50,00 para R$ 60,00'))
    expect(api.transactions.list).toHaveBeenCalledWith(expect.objectContaining({ cardId: 5, offset: 200 }))
  })

  test('enquanto conta as parcelas, "Esta e as próximas" espera', async () => {
    const group = [1, 2, 3].map((n) => cardTx({ id: 40 + n, amountCents: 5000, installment: { group: 9, number: n, count: 3 } }))
    let release: (v: unknown) => void = noop
    api.transactions.list.mockImplementation(() => new Promise((r) => (release = r)))
    wrap(<TransactionForm stored={group[0] as never} onSaved={noop} onCancel={noop} />)
    const amount = await screen.findByLabelText(/^Valor/)
    await userEvent.clear(amount)
    await userEvent.type(amount, '60,00')
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    const ask = await screen.findByRole('dialog', { name: 'Salvar a parcela 1/3' })
    const later = within(ask).getByRole('button', { name: /^Esta e as próximas/ })
    expect(later).toBeDisabled()
    expect(ask).toHaveTextContent('contando as parcelas…')
    await act(async () => release({ rows: group, total: 3 }))
    await waitFor(() => expect(within(ask).getByRole('button', { name: /^Esta e as próximas/ })).toBeEnabled())
    expect(ask).toHaveTextContent('cada uma das 3 parcelas passa de R$ 50,00 para R$ 60,00')
  })

  test('uma só seguinte: "Esta e a próxima"; nenhuma seguinte (grupo encerrado): salva sem perguntar', async () => {
    const group = [1, 2, 3].map((n) => cardTx({ id: 40 + n, amountCents: 5000, installment: { group: 9, number: n, count: 3 } }))
    api.transactions.list.mockResolvedValue({ rows: group, total: 3 })
    const first = wrap(<TransactionForm stored={group[1] as never} onSaved={noop} onCancel={noop} />)
    const amount = await screen.findByLabelText(/^Valor/)
    await userEvent.clear(amount)
    await userEvent.type(amount, '60,00')
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    const ask = await screen.findByRole('dialog', { name: 'Salvar a parcela 2/3' })
    await waitFor(() => expect(within(ask).getByRole('button', { name: /^Esta e a próxima/ })).toBeEnabled())
    expect(ask).toHaveTextContent('cada uma das 2 parcelas passa de R$ 50,00 para R$ 60,00')
    expect(ask).toHaveTextContent('também vão para a seguinte')
    first.unmount()

    // Grupo de 6 que terminou na 2ª ("esta e as próximas" excluídas antes): nada segue a 2/6.
    queryClient.clear()
    const p2 = cardTx({ id: 52, amountCents: 5000, installment: { group: 11, number: 2, count: 6 } })
    api.transactions.list.mockResolvedValue({ rows: [p2], total: 1 })
    wrap(<TransactionForm stored={p2 as never} onSaved={noop} onCancel={noop} />)
    const again = await screen.findByLabelText(/^Valor/)
    await waitFor(() => expect(api.transactions.list).toHaveBeenCalled())
    await act(async () => {})
    await userEvent.clear(again)
    await userEvent.type(again, '60,00')
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(api.transactions.update).toHaveBeenCalledWith(52, expect.objectContaining({ amountCents: 6000 })))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

test('com a pergunta aberta, se a contagem dá só esta parcela, salva só esta sem escolha', async () => {
  const p2 = cardTx({ id: 52, amountCents: 5000, installment: { group: 11, number: 2, count: 6 } })
  let release: (v: unknown) => void = noop
  api.transactions.list.mockImplementation(() => new Promise((r) => (release = r)))
  wrap(<TransactionForm stored={p2 as never} onSaved={noop} onCancel={noop} />)
  const amount = await screen.findByLabelText(/^Valor/)
  await userEvent.clear(amount)
  await userEvent.type(amount, '60,00')
  await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
  const ask = await screen.findByRole('dialog', { name: 'Salvar a parcela 2/6' })
  expect(ask).toHaveTextContent('contando as parcelas…')
  await act(async () => release({ rows: [p2], total: 1 }))
  await waitFor(() => expect(api.transactions.update).toHaveBeenCalledWith(52, expect.objectContaining({ amountCents: 6000 })))
  expect(api.transactions.updateGroup).not.toHaveBeenCalled()
  expect(document.body).not.toHaveTextContent('as 1 parcelas')
})

describe('De quem é', () => {
  afterEach(() => {
    api.people.list.mockReset().mockImplementation(async () => [])
  })

  test('sem pessoas cadastradas o campo não aparece e o pedido não leva pessoa', async () => {
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    expect(await screen.findByText('Categoria')).toBeInTheDocument()
    expect(screen.queryByText('De quem é')).not.toBeInTheDocument()
  })

  test('despesa de outra pessoa leva o id dela; a receita em conta pergunta "Recebido de"', async () => {
    api.people.list.mockImplementation(async () => [{ id: 4, name: 'Ana' }] as never[])
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    await userEvent.type(await screen.findByLabelText('Valor'), '50,00')
    await pick(/^Onde/, 'Nubank')
    await pick(/^Categoria/, 'Mercado')
    await pick(/^De quem é/, 'Ana')
    expect(screen.getByText('Entra no que essa pessoa deve, em Pessoas.')).toBeInTheDocument()
    await userEvent.click(screen.getByLabelText('Valor'))
    await userEvent.keyboard('{Enter}')
    await waitFor(() =>
      expect(api.transactions.create).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 5000, personId: 4 }))
    )
  })

  test('transferência não tem pessoa', async () => {
    api.people.list.mockImplementation(async () => [{ id: 4, name: 'Ana' }] as never[])
    wrap(<TransactionForm onSaved={noop} onCancel={noop} />)
    expect(await screen.findByText('De quem é')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: 'Receita' }))
    expect(screen.getByText('Recebido de')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('radio', { name: 'Transferência' }))
    expect(screen.queryByText('Recebido de')).not.toBeInTheDocument()
    expect(screen.queryByText('De quem é')).not.toBeInTheDocument()
  })

  test('editar um lançamento de alguém e voltar para "Meu" manda null', async () => {
    api.people.list.mockImplementation(async () => [{ id: 4, name: 'Ana' }] as never[])
    wrap(<TransactionForm stored={tx({ personId: 4 }) as never} onSaved={noop} onCancel={noop} />)
    await pick(/^De quem é/, 'Meu')
    await userEvent.click(screen.getByLabelText('Valor'))
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(api.transactions.update).toHaveBeenCalledWith(7, expect.objectContaining({ personId: null })))
  })
})

test('"Guardar" de uma meta: a transferência já vem para a conta da meta e sai de outra conta', async () => {
  api.settings.get.mockImplementation(async (key: string) => (key === 'ultimaConta' ? '1' : null))
  wrap(<TransactionForm preset={{ kind: 'transferencia', destAccountId: 1, description: 'Guardar em Nubank' }} onSaved={noop} onCancel={noop} />)
  await userEvent.type(await screen.findByLabelText('Valor'), '100,00')
  await userEvent.click(screen.getByLabelText('Valor'))
  await userEvent.keyboard('{Enter}')
  await waitFor(() =>
    expect(api.transactions.create).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'transferencia', accountId: 2, destAccountId: 1, amountCents: 10_000, description: 'Guardar em Nubank' })
    )
  )
})
