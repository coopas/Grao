import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { CardSummary, GraoApi } from '../../../src/shared/api'
import type { InvoiceView } from '../../../src/shared/types'

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn(), create: vi.fn(), update: vi.fn() },
  cards: { list: vi.fn(), create: vi.fn(), update: vi.fn(), invoices: vi.fn(), choices: vi.fn(), pay: vi.fn(), installments: vi.fn() },
  people: { list: vi.fn(async () => []) },
  categories: { list: vi.fn() },
  transactions: { list: vi.fn() }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { dueDate } from '../../../src/core/cycle'
import { cardBalanceNotes } from '../../../src/renderer/features/card-form/cardBalance'
import { cycleChange, cycleText, shortMonthText } from '../../../src/renderer/features/card-form/cardText'
import { closeCard } from '../../../src/renderer/nav'
import { queryClient } from '../../../src/renderer/queries'
import { Cartoes } from '../../../src/renderer/screens/Cartoes'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

const grao = (window as unknown as { grao: Partial<GraoApi> }).grao
grao.accounts = api.accounts as unknown as GraoApi['accounts']
grao.cards = api.cards as unknown as GraoApi['cards']
grao.categories = api.categories as unknown as GraoApi['categories']
grao.transactions = api.transactions as unknown as GraoApi['transactions']
grao.people = api.people as unknown as GraoApi['people']

const nubankConta = { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 100000, archived: false, balanceCents: 100000 }

function invoice(over: Partial<InvoiceView>): InvoiceView {
  return {
    id: 11, cardId: 1, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20',
    purchasesCents: 0, creditsCents: 0, paymentsCents: 0, previousCents: 0, totalCents: 0, remainingCents: 0, state: 'aberta',
    rolledOver: false, rolledToMonth: null, ownRemainingCents: 0, dueCents: 0,
    countedPurchasesCents: over.purchasesCents ?? 0, laterPurchasesCents: 0, allocations: [], settledOn: null,
    unallocatedCents: 0, laterCreditsCents: 0,
    ...over
  }
}

function card(over: Partial<CardSummary> = {}): CardSummary {
  return {
    id: 1, name: 'Roxinho', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: 1, artKey: null, archived: false,
    position: { owedCents: 45_000, committedCents: 20_000, availableCents: 435_000, openMonth: '2026-12' },
    current: invoice({ totalCents: 30_000, remainingCents: 30_000, purchasesCents: 30_000 }),
    due: null, unallocatedCents: 0, advanceCents: 0,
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
  api.cards.installments.mockReset().mockResolvedValue([])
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

test('sem cartões mostra o vazio com "Novo cartão"; o "Lançar" do topo fica secundário (um só botão principal)', async () => {
  renderCartoes()
  expect(await screen.findByText('Nenhum cartão cadastrado')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Novo cartão' }).className).toMatch(/primary/)
  expect(screen.getByRole('button', { name: 'Lançar' }).className).not.toMatch(/primary/)
})

test('sem nenhuma conta, o vazio dos cartões aponta primeiro para "Nova conta"', async () => {
  api.accounts.list.mockResolvedValue([])
  renderCartoes()
  expect(await screen.findByRole('button', { name: 'Nova conta' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Nova conta' }).className).toMatch(/primary/)
  expect(screen.queryByRole('button', { name: 'Novo cartão' })).toBeNull()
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

/** Os valores das partes do devido mostradas no cartão, em centavos. */
function partsCents(tile: HTMLElement): number[] {
  const parts = within(within(tile).getByLabelText('De onde vem o devido')).getAllByRole('definition')
  return parts.map((dd) => Number((dd.textContent ?? '').replace(/[^\d]/g, '')))
}

test('cartão mostra devido da posição, comprometido e disponível', async () => {
  // Somar os restantes das faturas daria 600,00 (o saldo anterior da aberta repete a fechada): o devido
  // vem da posição, e as partes mostradas são a fechada a pagar e só a parte da aberta (`dueCents`).
  api.cards.list.mockResolvedValue([
    card({
      current: invoice({ previousCents: 15_000, purchasesCents: 30_000, totalCents: 45_000, remainingCents: 45_000, ownRemainingCents: 30_000, dueCents: 30_000 }),
      due: invoice({ id: 10, closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-12-15', purchasesCents: 15_000, totalCents: 15_000, remainingCents: 15_000, dueCents: 15_000, state: 'fechada' })
    })
  ])
  renderCartoes()
  const tile = (await screen.findByRole('button', { name: 'Roxinho' })).closest('section') as HTMLElement
  expect(within(tile).getByText('Devido hoje')).toBeInTheDocument()
  expect(tile).toHaveTextContent('R$ 450,00')
  expect(tile).not.toHaveTextContent('R$ 600,00')
  expect(tile).toHaveTextContent('fechada · vence em 7 dias')
  expect(tile).toHaveTextContent('aberta · fecha dia 10 · vence dia 20')
  expect(tile).not.toHaveTextContent('da fatura anterior')
  // As partes somam à vista o devido: 150,00 + 300,00 = 450,00.
  expect(partsCents(tile)).toEqual([15_000, 30_000])
  expect(tile).toHaveTextContent('Comprometido')
  expect(tile).toHaveTextContent('R$ 200,00')
  expect(tile).toHaveTextContent('Disponível R$ 4.350,00 de R$ 5.000,00')
})

test('a fechada a pagar com o saldo de uma anterior já vencida: "R$ X em atraso" no cartão', async () => {
  const out = invoice({ id: 9, closeMonth: '2026-10', closingDate: '2026-10-10', dueDate: '2026-10-20', purchasesCents: 20_000, ownRemainingCents: 20_000, rolledOver: true, rolledToMonth: '2026-11', state: 'fechada' })
  const due = invoice({ id: 10, closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-12-15', previousCents: 20_000, purchasesCents: 15_000, ownRemainingCents: 15_000, dueCents: 35_000, state: 'fechada' })
  api.cards.list.mockResolvedValue([card({ due })])
  api.cards.invoices.mockResolvedValue({ ok: true, value: [out, due] })
  renderCartoes()
  const tile = (await screen.findByRole('button', { name: 'Roxinho' })).closest('section') as HTMLElement
  await waitFor(() => expect(tile).toHaveTextContent('fechada · vence em 7 dias · R$ 200,00 em atraso'))
})

test('sem fatura fechada a pagar, a parte da aberta é o devido inteiro (sem repetir o saldo anterior)', async () => {
  api.cards.list.mockResolvedValue([
    card({
      position: { owedCents: 30_000, committedCents: 0, availableCents: 470_000, openMonth: '2026-12' },
      // Saldo anterior já quitado por um pagamento lançado na aberta: ele não é devido em lugar nenhum.
      current: invoice({ previousCents: 12_000, purchasesCents: 30_000, paymentsCents: 12_000, totalCents: 42_000, remainingCents: 30_000, ownRemainingCents: 30_000, dueCents: 30_000 }),
      due: null
    })
  ])
  renderCartoes()
  const tile = (await screen.findByRole('button', { name: 'Roxinho' })).closest('section') as HTMLElement
  expect(partsCents(tile)).toEqual([30_000])
  expect(tile).toHaveTextContent('R$ 300,00')
  expect(tile).not.toHaveTextContent('da fatura anterior')
  expect(tile).not.toHaveTextContent('R$ 420,00')
})

test('comprometido negativo ou zero aparece como R$ 0,00; sem limite, "Limite não informado"', async () => {
  api.cards.list.mockResolvedValue([
    card({ limitCents: 0, position: { owedCents: 45_000, committedCents: -3_000, availableCents: null, openMonth: '2026-12' } })
  ])
  renderCartoes()
  const tile = (await screen.findByRole('button', { name: 'Roxinho' })).closest('section') as HTMLElement
  const committed = within(tile).getByText('Comprometido').closest('p') as HTMLElement
  expect(committed).toHaveTextContent('R$ 0,00')
  expect(tile).not.toHaveTextContent('R$ 30,00')
  expect(tile).toHaveTextContent('Limite não informado')
})

test('pago a mais só adiantado: "Devido hoje R$ 0,00" e "Adiantado", nunca "Crédito"', async () => {
  api.cards.list.mockResolvedValue([
    card({
      position: { owedCents: -6_666, committedCents: 0, availableCents: 500_000, openMonth: '2026-12' },
      current: invoice({}), advanceCents: 6_666, unallocatedCents: 0
    })
  ])
  renderCartoes()
  const tile = (await screen.findByRole('button', { name: 'Roxinho' })).closest('section') as HTMLElement
  expect(within(tile).getByText('Devido hoje')).toBeInTheDocument()
  expect(within(tile).getByText('Devido hoje').parentElement).toHaveTextContent('R$ 0,00')
  const advance = within(tile).getByText('Adiantado').closest('p') as HTMLElement
  expect(advance).toHaveTextContent('R$ 66,66')
  expect(advance).toHaveTextContent('já abate as próximas faturas')
  expect(tile).not.toHaveTextContent(/Crédito/)
})

test('crédito no cartão só com sobra que não abateu nada; com adiantado junto, as duas linhas', async () => {
  api.cards.list.mockResolvedValue([
    card({
      position: { owedCents: -11_666, committedCents: 0, availableCents: 500_000, openMonth: '2026-12' },
      current: invoice({}), advanceCents: 6_666, unallocatedCents: 5_000
    })
  ])
  renderCartoes()
  const tile = (await screen.findByRole('button', { name: 'Roxinho' })).closest('section') as HTMLElement
  expect(within(tile).getByText('Devido hoje').parentElement).toHaveTextContent('R$ 0,00')
  expect(within(tile).getByText('Crédito no cartão').closest('p')).toHaveTextContent('R$ 50,00')
  expect(within(tile).getByText('Adiantado').closest('p')).toHaveTextContent('R$ 66,66')
})

test('pago a mais, o disponível passa do limite: dito sem conta feita na tela, e o medidor em 0% usado', async () => {
  api.cards.list.mockResolvedValue([
    card({
      limitCents: 400_000,
      position: { owedCents: -45_000, committedCents: 20_000, availableCents: 425_000, openMonth: '2026-12' },
      current: invoice({}), advanceCents: 20_000, unallocatedCents: 25_000
    })
  ])
  renderCartoes()
  const tile = (await screen.findByRole('button', { name: 'Roxinho' })).closest('section') as HTMLElement
  expect(tile).toHaveTextContent('Disponível R$ 4.250,00 (acima do limite de R$ 4.000,00 pelo que foi pago a mais)')
  expect(within(tile).getByRole('meter', { name: 'Limite usado' })).toHaveAttribute('aria-valuetext', '0% do limite usado')
})

test('textos do saldo do cartão: um só lugar para o Início e o cartão', () => {
  expect(cardBalanceNotes({ advanceCents: 0, unallocatedCents: 0 })).toEqual([])
  expect(cardBalanceNotes({ advanceCents: 6_666, unallocatedCents: 5_000 })).toEqual([
    { key: 'adiantado', label: 'Adiantado', short: 'Adiantado', hint: 'já abate as próximas faturas', cents: 6_666 },
    { key: 'credito', label: 'Crédito no cartão', short: 'Crédito', hint: null, cents: 5_000 }
  ])
})

test('fatura vencida aparece em palavras, na cor dos valores negativos', async () => {
  api.cards.list.mockResolvedValue([
    card({
      due: invoice({ id: 9, closeMonth: '2026-12', closingDate: '2026-12-01', dueDate: '2026-12-05', remainingCents: 20_000, dueCents: 20_000, state: 'vencida' })
    })
  ])
  renderCartoes()
  const words = await screen.findByText('venceu há 3 dias')
  const part = words.closest('[data-overdue]') as HTMLElement
  expect(part).toHaveTextContent('Fatura de dezembro')
  expect(part).toHaveTextContent('R$ 200,00')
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
  // Uma fatura que passou o resto adiante nunca se cobra: sem "Vencida" e sem botão de pagar.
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
  expect(within(drawer).getByText('Em meses sem o dia 30, o fechamento passa para o último dia do mês.')).toBeInTheDocument()
})

test.each([
  [
    29, 30,
    'Compras até o dia 28 entram na fatura que vence no dia 30; a partir do dia 29, na seguinte.',
    'Em meses sem o dia 29 ou o 30, a data que falta passa para o último dia do mês. Em fevereiro, o vencimento cairia no dia do fechamento ou antes, então a fatura que fecha nele vence um mês mais tarde que nos outros.'
  ],
  [
    30, 31,
    'Compras até o dia 29 entram na fatura que vence no dia 31; a partir do dia 30, na seguinte.',
    'Em meses sem o dia 30 ou o 31, a data que falta passa para o último dia do mês. Em fevereiro, abril, junho, setembro e novembro, o vencimento cairia no dia do fechamento ou antes, então a fatura que fecha neles vence um mês mais tarde que nos outros.'
  ],
  [
    28, 29,
    'Compras até o dia 27 entram na fatura que vence no dia 29; a partir do dia 28, na seguinte.',
    'Em meses sem o dia 29, o vencimento passa para o último dia do mês. Em fevereiro (fora dos anos bissextos), o vencimento cairia no dia do fechamento ou antes, então a fatura que fecha nele vence um mês mais tarde que nos outros.'
  ],
  [31, 30, 'Compras até o dia 30 entram na fatura que vence no dia 30 do mês seguinte; a partir do dia 31, na seguinte.',
    'Em meses sem o dia 31 ou o 30, a data que falta passa para o último dia do mês.']
])('fechamento %i e vencimento %i: o texto segue as datas presas ao fim do mês', (closing, due, main, short) => {
  expect(cycleText(closing, due)).toBe(main)
  expect(shortMonthText(closing, due)).toBe(short)
  // Conferência com a regra: a fatura que fecha em fevereiro de 2027 vence em março quando o texto diz
  // que fevereiro é a exceção (ou que todas vencem no mês seguinte).
  const febDue = dueDate('2027-02', { closingDay: closing, dueDay: due }).slice(0, 7)
  expect(febDue).toBe(short.includes('Em fevereiro') || main.includes('do mês seguinte') ? '2027-03' : '2027-02')
})

test('mudança de dias num cartão arquivado ou sem fatura aberta diz o que o repositório faz', () => {
  const archived = cycleChange({ closingDay: 10, dueDay: 20, archived: true }, null, 15, 20, '2026-12-08')
  expect(archived?.note).toBe(
    'As faturas já fechadas não mudam. As que ainda não fecharam (inclusive as de parcelas futuras) passam para os dias novos; a deste mês, só se o novo fechamento ainda não chegou.'
  )
  const noOpen = cycleChange({ closingDay: 10, dueDay: 20, archived: false }, null, 15, 20, '2026-12-08')
  expect(noOpen?.note).toBe('As faturas já fechadas não mudam. Ainda não há fatura aberta: a próxima e as de parcelas futuras já seguem os dias novos.')
  expect(cycleChange({ closingDay: 10, dueDay: 20, archived: true }, null, 10, 20, '2026-12-08')).toBeNull()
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
  expect(screen.getByRole('region', { name: 'Fatura de dezembro' })).toHaveTextContent('Até agoraR$ 300,00')
  await userEvent.click(screen.getByRole('button', { name: 'Cartões' }))
  expect(await screen.findByRole('heading', { name: 'Cartões' })).toBeInTheDocument()
})

test('com todos os cartões arquivados, "Novo cartão" continua no cabeçalho', async () => {
  api.cards.list.mockResolvedValue([
    card({ archived: true, current: null, due: null, position: { owedCents: 0, committedCents: 0, availableCents: 500_000, openMonth: '2026-12' } })
  ])
  renderCartoes()
  expect(await screen.findByText('Todos os cartões estão arquivados.')).toBeInTheDocument()
  const header = screen.getByRole('heading', { name: 'Cartões' }).closest('header') as HTMLElement
  await userEvent.click(within(header).getByRole('button', { name: 'Novo cartão' }))
  expect(await screen.findByRole('dialog', { name: 'Novo cartão' })).toBeInTheDocument()
})

test('recusa sem código de campo vai para o aviso e a gaveta fica aberta', async () => {
  api.cards.list.mockResolvedValue([card()])
  api.cards.update.mockResolvedValue({ ok: false, error: 'Esse item já não existe.', codes: ['nao-encontrado'] })
  renderCartoes()
  await userEvent.click(await screen.findByRole('button', { name: 'Editar Roxinho' }))
  const drawer = await screen.findByRole('dialog', { name: 'Editar cartão' })
  await userEvent.click(within(drawer).getByRole('button', { name: 'Salvar' }))
  expect(await screen.findByText('Esse item já não existe.')).toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: 'Editar cartão' })).toBeInTheDocument()
  expect(within(drawer).queryByRole('alert')).toBeNull()
})

test('as ações da gaveta ficam no rodapé fixo, fora do corpo que rola', async () => {
  renderCartoes()
  const drawer = await openNewDrawer()
  const submit = within(drawer).getByRole('button', { name: 'Criar cartão' })
  expect(submit.closest('[data-dialog-footer]')).not.toBeNull()
  expect(submit.closest('[data-dialog-body]')).toBeNull()
  // E ainda envia o formulário que está no corpo.
  await userEvent.click(submit)
  expect(await within(drawer).findByText('Dê um nome ao cartão (até 60 caracteres)')).toBeInTheDocument()
})

test('falha no envio leva o foco ao primeiro campo inválido', async () => {
  renderCartoes()
  const drawer = await openNewDrawer()
  await userEvent.type(within(drawer).getByLabelText('Nome'), 'Nubank')
  await userEvent.type(within(drawer).getByLabelText('Fecha no dia'), '32')
  await userEvent.type(within(drawer).getByLabelText('Vence no dia'), '20')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar cartão' }))
  await waitFor(() => expect(within(drawer).getByLabelText('Fecha no dia')).toHaveFocus())
})

const plan = (over: Record<string, unknown>) => ({
  group: 1, cardId: 1, firstId: 10, description: 'TV', categoryId: 1, count: 10, current: 4, installmentCents: 10_001,
  remainingCents: 60_006, remainingCount: 6, lastDate: '2027-06-05', lastDueDate: '2027-07-10', ...over
})

test('parcelamentos em andamento: parcela de hoje, o que falta, a última e quanto se libera', async () => {
  api.cards.list.mockResolvedValue([card()])
  api.cards.installments.mockResolvedValue([
    plan({}),
    plan({ group: 2, firstId: 20, description: 'Sofá', count: 6, current: 0, installmentCents: 10_000, remainingCents: 60_000, lastDueDate: '2027-07-10' }),
    plan({ group: 3, firstId: 30, description: 'Bike', count: 12, current: 2, installmentCents: 5_000, remainingCents: 50_000, lastDueDate: '2027-10-10' })
  ])
  renderCartoes()
  const box = (await screen.findByRole('heading', { name: 'Parcelamentos em andamento' })).closest('section')!
  expect(within(box).getByText('Falta pagar R$ 1.700,06')).toBeInTheDocument()
  expect(within(box).getByText(/parcela 4 de 10 · falta R\$ 600,06 · última em julho de 2027/)).toBeInTheDocument()
  expect(within(box).getByText(/começa a cobrar; 6 parcelas/)).toBeInTheDocument()
  // TV e Sofá terminam no mesmo mês: liberam juntas.
  expect(within(box).getByText(/Quando 2 parcelamentos terminarem \(julho de 2027\), você libera R\$ 200,01 por mês\./)).toBeInTheDocument()
})

test('sem parcelamento em andamento, nada aparece', async () => {
  api.cards.list.mockResolvedValue([card()])
  renderCartoes()
  await screen.findAllByRole('heading')
  expect(screen.queryByRole('heading', { name: 'Parcelamentos em andamento' })).toBeNull()
})
