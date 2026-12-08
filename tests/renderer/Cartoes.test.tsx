import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { CardSummary, GraoApi } from '../../src/shared/api'
import type { InvoiceView } from '../../src/shared/types'

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn(), create: vi.fn(), update: vi.fn() },
  cards: { list: vi.fn(), create: vi.fn(), update: vi.fn(), invoices: vi.fn(), choices: vi.fn(), pay: vi.fn() },
  categories: { list: vi.fn() },
  transactions: { list: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { closeCard } from '../../src/renderer/nav'
import { queryClient } from '../../src/renderer/queries'
import { Cartoes } from '../../src/renderer/screens/Cartoes'
import { ToastProvider } from '../../src/renderer/ui/Toast'

const grao = (window as unknown as { grao: Partial<GraoApi> }).grao
grao.accounts = api.accounts as unknown as GraoApi['accounts']
grao.cards = api.cards as unknown as GraoApi['cards']
grao.categories = api.categories as unknown as GraoApi['categories']
grao.transactions = api.transactions as unknown as GraoApi['transactions']

const nubankConta = { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 100000, archived: false, balanceCents: 100000 }

function invoice(over: Partial<InvoiceView>): InvoiceView {
  return {
    id: 11, cardId: 1, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20',
    purchasesCents: 0, creditsCents: 0, paymentsCents: 0, previousCents: 0, totalCents: 0, remainingCents: 0, state: 'aberta',
    rolledOver: false, rolledToMonth: null, ownRemainingCents: 0, dueCents: 0,
    ...over
  }
}

function card(over: Partial<CardSummary> = {}): CardSummary {
  return {
    id: 1, name: 'Roxinho', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: 1, artKey: null, archived: false,
    position: { owedCents: 45_000, committedCents: 20_000, availableCents: 435_000, openMonth: '2026-12' },
    current: invoice({ totalCents: 30_000, remainingCents: 30_000, purchasesCents: 30_000 }),
    due: null,
    ...over
  }
}

function renderCartoes() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Cartoes />
      </ToastProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  // Hoje é 08/12/2026 (só a data é falsa; os relógios de espera continuam de verdade).
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 8, 12))
  queryClient.clear()
  closeCard()
  api.accounts.list.mockReset().mockResolvedValue([nubankConta])
  api.cards.list.mockReset().mockResolvedValue([])
  api.cards.create.mockReset()
  api.cards.update.mockReset()
  api.cards.invoices.mockReset().mockResolvedValue({ ok: true, value: [] })
  api.categories.list.mockReset().mockResolvedValue([])
  api.transactions.list.mockReset().mockResolvedValue({ rows: [], total: 0 })
})

afterEach(() => {
  vi.useRealTimers()
})

async function openNewDrawer() {
  await userEvent.click(await screen.findByRole('button', { name: 'Novo cartão' }))
  return screen.findByRole('dialog', { name: 'Novo cartão' })
}

async function fillNew(drawer: HTMLElement) {
  await userEvent.type(within(drawer).getByLabelText('Nome'), 'Nubank')
  await userEvent.type(within(drawer).getByLabelText('Limite'), '5.000,00')
  await userEvent.type(within(drawer).getByLabelText('Fecha no dia'), '10')
  await userEvent.type(within(drawer).getByLabelText('Vence no dia'), '20')
  await userEvent.click(within(drawer).getByRole('button', { name: /Conta que paga a fatura/ }))
  await userEvent.click(within(drawer).getByRole('option', { name: /Nubank/ }))
}

test('sem cartões mostra o vazio com "Novo cartão"', async () => {
  renderCartoes()
  expect(await screen.findByText('Nenhum cartão cadastrado')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Novo cartão' })).toBeInTheDocument()
})

test('criar cartão envia centavos e dias', async () => {
  api.cards.create.mockResolvedValue({ ok: true, value: { ...card(), name: 'Nubank' } })
  renderCartoes()
  const drawer = await openNewDrawer()
  await fillNew(drawer)
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar cartão' }))
  expect(api.cards.create).toHaveBeenCalledWith({
    name: 'Nubank', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: 1, artKey: null
  })
  expect(await screen.findByText('Cartão criado')).toBeInTheDocument()
})

test('cartão mostra devido da posição, comprometido e disponível', async () => {
  // As faturas somadas dariam outro número (o saldo anterior se repete): o devido vem da posição.
  api.cards.list.mockResolvedValue([
    card({ due: invoice({ id: 10, closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-11-20', remainingCents: 15_000, state: 'fechada' }) })
  ])
  renderCartoes()
  const tile = (await screen.findByRole('button', { name: 'Roxinho' })).closest('section') as HTMLElement
  expect(within(tile).getByText('Devido hoje')).toBeInTheDocument()
  expect(tile).toHaveTextContent('R$ 450,00')
  expect(tile).toHaveTextContent('Comprometido')
  expect(tile).toHaveTextContent('R$ 200,00')
  expect(tile).toHaveTextContent('Disponível R$ 4.350,00 de R$ 5.000,00')
  expect(tile).toHaveTextContent('Fatura aberta')
  expect(tile).toHaveTextContent('fecha dia 10 · vence dia 20')
  expect(tile).not.toHaveTextContent('R$ 750,00')
})

test('comprometido negativo ou zero aparece como R$ 0,00; sem limite, "Limite não informado"', async () => {
  api.cards.list.mockResolvedValue([
    card({ limitCents: 0, position: { owedCents: 45_000, committedCents: -3_000, availableCents: null, openMonth: '2026-12' } })
  ])
  renderCartoes()
  const tile = (await screen.findByRole('button', { name: 'Roxinho' })).closest('section') as HTMLElement
  const committed = within(tile).getByText('Comprometido').closest('div') as HTMLElement
  expect(committed).toHaveTextContent('R$ 0,00')
  expect(tile).not.toHaveTextContent('−R$ 30,00')
  expect(tile).toHaveTextContent('Limite não informado')
})

test('fatura vencida aparece em palavras, na cor dos valores negativos', async () => {
  api.cards.list.mockResolvedValue([
    card({
      due: invoice({ id: 9, closeMonth: '2026-12', closingDate: '2026-12-01', dueDate: '2026-12-05', remainingCents: 20_000, dueCents: 20_000, state: 'vencida' })
    })
  ])
  renderCartoes()
  const line = await screen.findByText(/Fatura de dezembro vencida há 3 dias/)
  expect(line.closest('p')).toHaveAttribute('data-overdue')
  expect(line).toHaveTextContent('falta R$ 200,00')
})

test('fatura com o saldo levado adiante nunca aparece como vencida', async () => {
  const rolled = {
    ...invoice({ id: 9, closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-11-20', purchasesCents: 30_000, totalCents: 30_000, paymentsCents: 10_000, remainingCents: 20_000, state: 'vencida' }),
    rolledOver: true, rolledToMonth: '2026-12'
  }
  const current = invoice({ id: 11, previousCents: 20_000, totalCents: 25_000, remainingCents: 25_000 })
  // Mesmo se a posição antiga ainda apontasse a fatura levada em `due`, a tela não a cobra.
  api.cards.list.mockResolvedValue([card({ current, due: rolled })])
  api.cards.invoices.mockResolvedValue({ ok: true, value: [rolled, current] })
  renderCartoes()
  await screen.findByRole('button', { name: 'Roxinho' })
  expect(screen.queryByText(/vencida/)).toBeNull()

  await userEvent.click(screen.getByRole('button', { name: 'Roxinho' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Fatura de novembro, fechada' }))
  const panel = await screen.findByRole('region', { name: 'Fatura de novembro' })
  expect(panel).toHaveTextContent('Saldo de R$ 200,00 levado para a fatura de dezembro')
  expect(within(panel).getByText('Fechada')).toBeInTheDocument()
  expect(within(panel).queryByText('Vencida')).toBeNull()
  expect(within(panel).queryByRole('button', { name: /Pagar/ })).toBeNull()
})

test('erro de código vira mensagem no campo e mantém a gaveta aberta', async () => {
  api.cards.create.mockResolvedValue({ ok: false, error: 'Dados inválidos', codes: ['fechamento', 'nome'] })
  renderCartoes()
  const drawer = await openNewDrawer()
  await fillNew(drawer)
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar cartão' }))

  const closingField = within(drawer).getByLabelText('Fecha no dia').closest('div[class]')?.parentElement as HTMLElement
  expect(await within(closingField).findByText('Escolha um dia de 1 a 31')).toBeInTheDocument()
  expect(within(drawer).getByText('Dê um nome ao cartão (até 60 caracteres)')).toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: 'Novo cartão' })).toBeInTheDocument()
  expect(screen.queryByText('Dados inválidos')).toBeNull()
})

test('dia fora de 1 a 31 e limite ilegível ficam no campo, sem chamar a ponte', async () => {
  renderCartoes()
  const drawer = await openNewDrawer()
  await userEvent.type(within(drawer).getByLabelText('Nome'), 'Nubank')
  await userEvent.type(within(drawer).getByLabelText('Limite'), '5.00a')
  await userEvent.type(within(drawer).getByLabelText('Fecha no dia'), '32')
  await userEvent.type(within(drawer).getByLabelText('Vence no dia'), '20')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar cartão' }))
  expect(await within(drawer).findByText('Valor inválido')).toBeInTheDocument()
  expect(within(drawer).getByText('Escolha um dia de 1 a 31')).toBeInTheDocument()
  expect(api.cards.create).not.toHaveBeenCalled()
})

test('falha da ponte ao criar mostra o aviso e mantém a gaveta aberta', async () => {
  api.cards.create.mockRejectedValue(new Error('ponte caiu'))
  renderCartoes()
  const drawer = await openNewDrawer()
  await fillNew(drawer)
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar cartão' }))
  expect(await screen.findByText('Algo deu errado. Nada foi alterado.')).toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: 'Novo cartão' })).toBeInTheDocument()
})

test('explicação dos dias, ao vivo, com o aviso dos meses curtos', async () => {
  renderCartoes()
  const drawer = await openNewDrawer()
  await userEvent.type(within(drawer).getByLabelText('Fecha no dia'), '10')
  await userEvent.type(within(drawer).getByLabelText('Vence no dia'), '20')
  expect(
    within(drawer).getByText('Compras até o dia 9 entram na fatura que vence no dia 20; a partir do dia 10, na seguinte.')
  ).toBeInTheDocument()
  await userEvent.clear(within(drawer).getByLabelText('Fecha no dia'))
  await userEvent.type(within(drawer).getByLabelText('Fecha no dia'), '30')
  expect(
    within(drawer).getByText('Compras até o dia 29 entram na fatura que vence no dia 20 do mês seguinte; a partir do dia 30, na seguinte.')
  ).toBeInTheDocument()
  expect(within(drawer).getByText('Em meses mais curtos, o fechamento passa para o último dia do mês.')).toBeInTheDocument()
})

test('mudar o fechamento para um dia que ainda vem: a fatura aberta passa a fechar nele', async () => {
  api.cards.list.mockResolvedValue([card()])
  api.cards.update.mockResolvedValue({ ok: true, value: { ...card(), closingDay: 15 } })
  renderCartoes()
  await userEvent.click(await screen.findByRole('button', { name: 'Editar Roxinho' }))
  const drawer = await screen.findByRole('dialog', { name: 'Editar cartão' })
  const closing = within(drawer).getByLabelText('Fecha no dia')
  await userEvent.clear(closing)
  await userEvent.type(closing, '15')
  expect(within(drawer).getByRole('note')).toHaveTextContent(
    'As faturas já fechadas não mudam. A fatura aberta passa a fechar no dia 15 de dezembro.'
  )
  // Fechar no dia 25 empurra o vencimento (sempre depois do fechamento) para janeiro.
  await userEvent.clear(closing)
  await userEvent.type(closing, '25')
  expect(within(drawer).getByRole('note')).toHaveTextContent('A fatura aberta passa a fechar no dia 25 de dezembro e a vencer no dia 20 de janeiro.')
  await userEvent.clear(closing)
  await userEvent.type(closing, '15')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Salvar' }))
  expect(api.cards.update).toHaveBeenCalledWith(1, expect.objectContaining({ closingDay: 15, dueDay: 20 }))
  expect(await screen.findByText('Cartão atualizado. A fatura aberta agora fecha no dia 15 de dezembro.')).toBeInTheDocument()
})

test('mudar o fechamento para um dia que já passou neste mês: vale a partir da próxima fatura', async () => {
  api.cards.list.mockResolvedValue([card()])
  renderCartoes()
  await userEvent.click(await screen.findByRole('button', { name: 'Editar Roxinho' }))
  const drawer = await screen.findByRole('dialog', { name: 'Editar cartão' })
  const closing = within(drawer).getByLabelText('Fecha no dia')
  await userEvent.clear(closing)
  await userEvent.type(closing, '5')
  expect(within(drawer).getByRole('note')).toHaveTextContent(
    'As faturas já fechadas não mudam. O novo dia vale a partir da próxima fatura, porque o dia 5 deste mês já passou.'
  )
})

test('arquivar com devido pede confirmação com o valor e oferece desfazer', async () => {
  api.cards.list.mockResolvedValue([card()])
  api.cards.update.mockResolvedValue({ ok: true, value: { ...card(), archived: true } })
  renderCartoes()
  await userEvent.click(await screen.findByRole('button', { name: 'Arquivar Roxinho' }))
  expect(api.cards.update).not.toHaveBeenCalled()
  const modal = await screen.findByRole('dialog', { name: 'Arquivar cartão?' })
  expect(modal).toHaveTextContent('ainda tem R$ 450,00 em aberto; arquivado, ele sai do saldo total.')
  expect(modal).toHaveTextContent('As compras dele continuam no histórico')
  await userEvent.click(within(modal).getByRole('button', { name: 'Arquivar' }))
  expect(api.cards.update).toHaveBeenCalledWith(1, { archived: true })

  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  expect(api.cards.update).toHaveBeenLastCalledWith(1, { archived: false })
})

test('arquivados ficam na seção recolhida e voltam sem confirmação', async () => {
  const archived = card({
    id: 2, name: 'Antigo', archived: true, current: null, due: null,
    position: { owedCents: 0, committedCents: 0, availableCents: 500_000, openMonth: '2026-12' }
  })
  api.cards.list.mockResolvedValue([card(), archived])
  api.cards.update.mockResolvedValue({ ok: true, value: { ...archived, archived: false } })
  renderCartoes()
  expect(await screen.findByRole('button', { name: 'Roxinho' })).toBeInTheDocument()
  expect(screen.queryByText('Antigo')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: /Arquivados \(1\)/ }))
  expect(await screen.findByText('Antigo')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: /Desarquivar/ }))
  expect(api.cards.update).toHaveBeenCalledWith(2, { archived: false })
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('clicar no cartão abre o detalhe com a faixa das faturas por nome e estado', async () => {
  api.cards.list.mockResolvedValue([card()])
  api.cards.invoices.mockResolvedValue({
    ok: true,
    value: [
      invoice({ id: 10, closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-11-20', totalCents: 12_000, state: 'paga' }),
      invoice({ id: 11, purchasesCents: 30_000, totalCents: 30_000, remainingCents: 30_000, dueCents: 30_000 }),
      invoice({ id: 12, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20', totalCents: 10_000, state: 'aberta' })
    ]
  })
  renderCartoes()
  await userEvent.click(await screen.findByRole('button', { name: 'Roxinho' }))
  expect(await screen.findByRole('heading', { name: 'Roxinho' })).toBeInTheDocument()
  const strip = await screen.findByRole('navigation', { name: 'Faturas do cartão' })
  expect(within(strip).getByRole('button', { name: 'Fatura de novembro, paga' })).toBeInTheDocument()
  expect(within(strip).getByRole('button', { name: 'Fatura de dezembro, aberta' })).toHaveAttribute('aria-current', 'true')
  expect(within(strip).getByRole('button', { name: 'Fatura de janeiro de 2027, prevista' })).toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Fatura de dezembro' })).toHaveTextContent('Falta pagarR$ 300,00')
  await userEvent.click(screen.getByRole('button', { name: 'Cartões' }))
  expect(await screen.findByRole('heading', { name: 'Cartões' })).toBeInTheDocument()
})
