import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { CardSummary, GraoApi } from '../../src/shared/api'
import type { InvoiceView, Transaction } from '../../src/shared/types'

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn() },
  categories: { list: vi.fn() },
  cards: { list: vi.fn(), invoices: vi.fn(), pay: vi.fn() },
  transactions: {
    list: vi.fn(), remove: vi.fn(), restore: vi.fn(), removeGroup: vi.fn(), restoreMany: vi.fn(), move: vi.fn()
  }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { invoiceTitle } from '../../src/renderer/features/invoice/invoiceText'
import { invoiceStatement } from '../../src/renderer/features/invoice/statement'
import { closeCard, openCard } from '../../src/renderer/nav'
import { queryClient } from '../../src/renderer/queries'
import { Cartoes } from '../../src/renderer/screens/Cartoes'
import { ToastProvider } from '../../src/renderer/ui/Toast'

const grao = (window as unknown as { grao: Partial<GraoApi> }).grao
grao.accounts = api.accounts as unknown as GraoApi['accounts']
grao.categories = api.categories as unknown as GraoApi['categories']
grao.cards = api.cards as unknown as GraoApi['cards']
grao.transactions = api.transactions as unknown as GraoApi['transactions']

const nubank = { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 100_000, archived: false, balanceCents: 100_000 }

function invoice(over: Partial<InvoiceView>): InvoiceView {
  return {
    id: 11, cardId: 1, closeMonth: '2026-12', closingDate: '2026-12-10', dueDate: '2026-12-20',
    purchasesCents: 0, creditsCents: 0, paymentsCents: 0, previousCents: 0, totalCents: 0, remainingCents: 0,
    ownRemainingCents: 0, dueCents: 0, state: 'aberta', rolledOver: false, rolledToMonth: null,
    ...over
  }
}

/** Hoje 15/12/2026: dezembro fechou dia 10 (vence 20), janeiro está aberta, fevereiro é prevista. */
const dez = invoice({
  id: 11, purchasesCents: 85_230, paymentsCents: 40_000, totalCents: 85_230, remainingCents: 45_230,
  ownRemainingCents: 45_230, dueCents: 45_230, state: 'fechada'
})
const jan = invoice({
  id: 12, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20', previousCents: 45_230,
  purchasesCents: 28_990, totalCents: 74_220, remainingCents: 74_220, ownRemainingCents: 28_990, dueCents: 28_990
})
const fev = invoice({
  id: 13, closeMonth: '2027-02', closingDate: '2027-02-10', dueDate: '2027-02-20', previousCents: 74_220,
  purchasesCents: 20_000, totalCents: 94_220, remainingCents: 94_220, ownRemainingCents: 20_000
})
const pagaDez = { ...dez, paymentsCents: 85_230, remainingCents: 0, ownRemainingCents: 0, dueCents: 0, state: 'paga' as const }

function tx(over: Partial<Transaction>): Transaction {
  return {
    id: 1, kind: 'despesa', status: 'pago', date: '2026-12-12', amountCents: 8_990, accountId: null, cardId: 1,
    destAccountId: null, destCardId: null, invoiceId: 12, invoiceMoved: false, installment: null, recurrence: null,
    categoryId: null, description: 'Pizza', notes: '', tags: [],
    ...over
  }
}

const pizza = tx({ id: 21 })
const casaco = tx({ id: 22, description: 'Casaco', amountCents: 20_000, installment: { group: 5, number: 2, count: 6 } })
const casaco3 = tx({ id: 24, description: 'Casaco', amountCents: 20_000, invoiceId: 13, date: '2027-01-06', installment: { group: 5, number: 3, count: 6 } })
const estorno = tx({ id: 23, kind: 'receita', description: 'Estorno da loja', amountCents: 3_000 })
const pagamento = tx({
  id: 30, kind: 'transferencia', accountId: 1, cardId: null, destCardId: 1, invoiceId: 11, amountCents: 40_000,
  date: '2026-12-11', description: 'Pagamento da fatura · Roxinho'
})
const paid = (id: number, cents: number) => tx({ id, kind: 'transferencia', destCardId: 1, cardId: null, accountId: 1, amountCents: cents })

function card(over: Partial<CardSummary> = {}): CardSummary {
  return {
    id: 1, name: 'Roxinho', limitCents: 500_000, closingDay: 10, dueDay: 20, payAccountId: 1, artKey: null, archived: false,
    position: { owedCents: 74_220, committedCents: 20_000, availableCents: 405_780, openMonth: '2027-01' },
    current: jan, due: dez,
    ...over
  }
}

let invoices: InvoiceView[] = []
let rows: Transaction[] = []

function renderDetail(c: CardSummary = card()) {
  api.cards.list.mockResolvedValue([c])
  openCard(c.id)
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Cartoes />
      </ToastProvider>
    </QueryClientProvider>
  )
}

const panel = (name: string) => screen.findByRole('region', { name })
const strip = () => screen.findByRole('navigation', { name: 'Faturas do cartão' })
const pick = async (name: string) => userEvent.click(within(await strip()).getByRole('button', { name }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 15, 12))
  queryClient.clear()
  closeCard()
  invoices = [dez, jan, fev]
  rows = [pizza, casaco, estorno, pagamento, casaco3]
  api.accounts.list.mockReset().mockResolvedValue([nubank])
  api.categories.list.mockReset().mockResolvedValue([])
  api.cards.invoices.mockReset().mockImplementation(async () => ({ ok: true, value: invoices }))
  api.cards.pay.mockReset()
  api.transactions.list.mockReset().mockImplementation(async (f: { invoiceId?: number; cardId?: number; kind?: string }) => {
    const found = rows.filter(
      (r) => (f.invoiceId === undefined || r.invoiceId === f.invoiceId) && (f.cardId === undefined || r.cardId === f.cardId) &&
        (f.kind === undefined || r.kind === f.kind)
    )
    return { rows: found, total: found.length }
  })
  for (const fn of Object.values(api.transactions)) if (fn !== api.transactions.list) fn.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

test('nome da fatura pelo mês do vencimento, com o ano só se for outro', () => {
  expect(invoiceTitle({ dueDate: '2027-01-05' }, '2026-12-15')).toBe('Fatura de janeiro de 2027')
  expect(invoiceTitle({ dueDate: '2026-12-20' }, '2026-12-15')).toBe('Fatura de dezembro')
})

test('as linhas do extrato somam até o resultado em cada fatura', () => {
  const realloc = [
    { ...dez, ownRemainingCents: 42_230, dueCents: 42_230 },
    { ...jan, creditsCents: 3_000 },
    fev
  ]
  for (const all of [[dez, jan, fev], realloc]) {
    for (const inv of all) {
      const { lines, result } = invoiceStatement(inv, all, '2027-01', '2026-12-15')
      const sign = result.kind === 'credito' ? -1 : 1
      expect(lines.reduce((n, l) => n + l.cents, 0)).toBe(sign * result.cents)
    }
  }
})

test('abre na fatura a pagar: compras, pagamentos e falta pagar somam, com quando vence', async () => {
  renderDetail()
  const p = await panel('Fatura de dezembro')
  expect(within(await strip()).getByRole('button', { name: 'Fatura de dezembro, fechada' })).toHaveAttribute('aria-current', 'true')
  expect(p).toHaveTextContent('fechou em 10 de dezembro · vence em 20 de dezembro')
  expect(p).toHaveTextContent('Compras desta faturaR$ 852,30')
  expect(p).toHaveTextContent('Pagamentos− R$ 400,00')
  expect(p).toHaveTextContent('Falta pagarR$ 452,30')
  expect(within(p).getByText('vence em 5 dias')).toBeInTheDocument()
  expect(p).not.toHaveTextContent('Saldo')
})

test('vencida: a frase do vencimento fica na cor negativa', async () => {
  invoices = [{ ...dez, dueDate: '2026-12-12', state: 'vencida' }, jan, fev]
  renderDetail()
  const p = await panel('Fatura de dezembro')
  expect(within(p).getByText('venceu há 3 dias')).toHaveAttribute('data-overdue')
  expect(within(await strip()).getByRole('button', { name: 'Fatura de dezembro, vencida' })).toHaveTextContent('vencida')
})

test('a aberta não repete o saldo da fechada que ainda deve: nota com atalho e "Até agora"', async () => {
  renderDetail()
  await pick('Fatura de janeiro de 2027, aberta')
  const p = await panel('Fatura de janeiro de 2027')
  expect(p).toHaveTextContent('Compras desta faturaR$ 289,90')
  expect(p).not.toHaveTextContent('Saldo')
  expect(p).not.toHaveTextContent('R$ 452,30 ')
  expect(p).not.toHaveTextContent('Falta pagar')
  expect(p).not.toHaveTextContent('Pagamentos')
  expect(p).toHaveTextContent('Até agoraR$ 289,90')
  expect(p).toHaveTextContent('fecha em 10 de janeiro · vence em 20 de janeiro')
  expect(p).toHaveTextContent('A fatura de dezembro (R$ 452,30) se paga separada.')
  await userEvent.click(within(p).getByRole('button', { name: 'Ver a fatura' }))
  expect(await panel('Fatura de dezembro')).toHaveTextContent('Falta pagar')
})

test('estorno lançado na aberta e usado na fechada aparece nas duas, e cada uma soma', async () => {
  invoices = [{ ...dez, ownRemainingCents: 42_230, dueCents: 42_230 }, { ...jan, creditsCents: 3_000 }, fev]
  renderDetail()
  const d = await panel('Fatura de dezembro')
  expect(d).toHaveTextContent('Crédito vindo da fatura de janeiro de 2027')
  expect(d).toHaveTextContent('um estorno ou pagamento lançado lá quita primeiro a fatura mais antiga− R$ 30,00')
  expect(d).toHaveTextContent('Falta pagarR$ 422,30')
  await pick('Fatura de janeiro de 2027, aberta')
  const j = await panel('Fatura de janeiro de 2027')
  expect(j).toHaveTextContent('Estornos e créditos− R$ 30,00')
  expect(j).toHaveTextContent('Estorno usado na fatura de dezembro')
  expect(j).toHaveTextContent('quita primeiro a fatura mais antigaR$ 30,00')
  expect(j).toHaveTextContent('Até agoraR$ 289,90')
})

test('sem fatura a pagar, abre na aberta', async () => {
  invoices = [pagaDez, { ...jan, previousCents: 0, totalCents: 28_990, remainingCents: 28_990 }, fev]
  renderDetail(card({ due: null }))
  expect(within(await strip()).getByRole('button', { name: 'Fatura de janeiro de 2027, aberta' })).toHaveAttribute('aria-current', 'true')
  expect(await panel('Fatura de janeiro de 2027')).not.toHaveTextContent('se paga separada')
})

test('vencida quitada por um pagamento lançado na aberta: "Paga" com a data, sem zero grande nem botão', async () => {
  const quitada = { ...dez, dueDate: '2026-12-12', dueCents: 0, ownRemainingCents: 0, state: 'paga' as const }
  invoices = [quitada, { ...jan, paymentsCents: 45_230, remainingCents: 28_990 }, fev]
  renderDetail(card({ due: null }))
  await pick('Fatura de dezembro, paga')
  const p = await panel('Fatura de dezembro')
  expect(p).toHaveTextContent('Crédito vindo da fatura de janeiro de 2027')
  expect(p).toHaveTextContent('Paga em 11 de dezembro')
  expect(p.querySelector('.visually-hidden')).toBeNull()
  expect(p).not.toHaveTextContent('Vencida')
  expect(within(p).queryByRole('button', { name: /Pagar/ })).toBeNull()
})

test('antiga com o saldo passado adiante: "Passou para" em texto normal; a seguinte mostra o saldo que veio', async () => {
  const out = invoice({
    id: 10, closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-11-20', purchasesCents: 30_000,
    paymentsCents: 10_000, totalCents: 30_000, remainingCents: 20_000, ownRemainingCents: 20_000, state: 'fechada',
    rolledOver: true, rolledToMonth: '2026-12'
  })
  // Sem pagamento em dezembro: nada quitou novembro, que passou o resto para ela.
  const dezSemPagar = { ...dez, paymentsCents: 0, previousCents: 20_000, totalCents: 105_230, remainingCents: 105_230, ownRemainingCents: 85_230, dueCents: 105_230 }
  invoices = [out, dezSemPagar, jan, fev]
  rows = [pizza]
  renderDetail()
  await pick('Fatura de novembro, fechada')
  const p = await panel('Fatura de novembro')
  expect(p).toHaveTextContent('Passou para a fatura de dezembro · R$ 200,00')
  expect(p.querySelector('.visually-hidden')).toBeNull()
  expect(within(p).queryByRole('button', { name: /Pagar/ })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Próxima fatura' }))
  const d = await panel('Fatura de dezembro')
  expect(d).toHaveTextContent('Saldo que veio da fatura de novembro')
  expect(d).toHaveTextContent('o que faltou pagar antesR$ 200,00')
  expect(d).toHaveTextContent('Falta pagarR$ 1.052,30')
})

test('antiga com o saldo passado adiante, já quitada pela regra da mais antiga primeiro, lê "Paga"', async () => {
  const out = invoice({
    id: 10, closeMonth: '2026-11', closingDate: '2026-11-10', dueDate: '2026-11-20', purchasesCents: 30_000,
    paymentsCents: 10_000, totalCents: 30_000, remainingCents: 20_000, ownRemainingCents: 0, state: 'fechada',
    rolledOver: true, rolledToMonth: '2026-12'
  })
  invoices = [out, { ...dez, previousCents: 20_000, paymentsCents: 60_000, ownRemainingCents: 45_230, dueCents: 45_230 }, jan, fev]
  renderDetail()
  await pick('Fatura de novembro, paga')
  expect(await panel('Fatura de novembro')).toHaveTextContent('Paga')
})

test('prevista mostra as parcelas e não se paga daqui', async () => {
  renderDetail()
  await pick('Fatura de fevereiro de 2027, prevista')
  const p = await panel('Fatura de fevereiro de 2027')
  expect(p).toHaveTextContent('Previsto até agoraR$ 200,00')
  expect(within(p).queryByRole('button', { name: /Pagar/ })).toBeNull()
  expect(await screen.findByText('3/6')).toBeInTheDocument()
})

test('fatura vazia: aviso calmo dentro da fatura', async () => {
  invoices = [invoice({ id: 12, closeMonth: '2027-01', closingDate: '2027-01-10', dueDate: '2027-01-20' })]
  rows = []
  renderDetail(card({ current: invoices[0], due: null }))
  expect(await screen.findByText(/Nada nesta fatura por enquanto. Compras até 9 de janeiro entram nela./)).toBeInTheDocument()
})

test('linhas: parcela "2/6", "movida", estorno positivo; compras se editam pelo formulário', async () => {
  rows = [pizza, { ...casaco, invoiceMoved: true }, estorno]
  renderDetail()
  await pick('Fatura de janeiro de 2027, aberta')
  const compras = await screen.findByRole('region', { name: 'Compras desta fatura' })
  expect(await within(compras).findByText('2/6')).toBeInTheDocument()
  expect(within(compras).getByText('movida')).toBeInTheDocument()
  expect(within(compras).getByText('+ R$ 30,00')).toBeInTheDocument()
  expect(within(compras).getByRole('button', { name: 'Editar Pizza' })).toBeInTheDocument()
  expect(within(compras).getByRole('button', { name: 'Editar Casaco' })).toBeInTheDocument()
  expect(within(compras).getByRole('button', { name: 'Mover Pizza para a fatura anterior' })).toBeInTheDocument()
})

test('todos os pagamentos aparecem, mesmo depois da primeira página das compras', async () => {
  const many = Array.from({ length: 120 }, (_, i) => tx({ id: 100 + i, invoiceId: 11, description: `Compra ${i}` }))
  rows = [...many, pagamento]
  api.transactions.list.mockImplementation(async (f: { invoiceId?: number; kind?: string; limit?: number; offset?: number }) => {
    const found = rows.filter((r) => r.invoiceId === f.invoiceId && (f.kind === undefined || r.kind === f.kind))
    const offset = f.offset ?? 0
    return { rows: found.slice(offset, offset + (f.limit ?? 100)), total: found.length }
  })
  renderDetail()
  const pagamentos = await screen.findByRole('region', { name: 'Pagamentos' })
  expect(within(pagamentos).getByText('11 de dezembro')).toBeInTheDocument()
})

async function openPay() {
  renderDetail()
  await userEvent.click(within(await panel('Fatura de dezembro')).getByRole('button', { name: 'Pagar fatura' }))
  return screen.findByRole('dialog', { name: 'Pagar fatura de dezembro' })
}

test('pagar: Enter sem mexer paga o que falta, da conta do cartão, hoje, na fatura escolhida', async () => {
  api.cards.pay.mockResolvedValue({ ok: true, value: paid(99, 45_230) })
  const dialog = await openPay()
  expect(within(dialog).getByText(/Sai/)).toHaveTextContent(
    'Sai R$ 452,30 de Nubank em 15 de dezembro. Não conta como gasto: as compras já contaram.'
  )
  await userEvent.keyboard('{Enter}')
  expect(api.cards.pay).toHaveBeenCalledWith({ cardId: 1, invoiceId: 11, accountId: 1, amountCents: 45_230, date: '2026-12-15' })
})

test('pagar a fechada: a tela fica nela e mostra "Paga" (não pula para a aberta)', async () => {
  api.cards.pay.mockImplementation(async () => {
    invoices = [pagaDez, { ...jan, previousCents: 0, remainingCents: 28_990 }, fev]
    rows = [...rows, { ...pagamento, id: 99, amountCents: 45_230, date: '2026-12-15' }]
    return { ok: true, value: paid(99, 45_230) }
  })
  const dialog = await openPay()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }))
  await screen.findByText('Pagamento de R$ 452,30 registrado')
  await waitFor(() => expect(screen.getByRole('region', { name: 'Fatura de dezembro' })).toHaveTextContent('Paga em 15 de dezembro'))
  expect(screen.queryByRole('region', { name: 'Fatura de janeiro de 2027' })).toBeNull()
})

test('fatura que deixa de se pagar com o modal aberto: o modal fecha com um aviso', async () => {
  await openPay()
  invoices = [pagaDez, { ...jan, previousCents: 0 }, fev]
  await act(() => queryClient.invalidateQueries())
  expect(await screen.findByText('A fatura de dezembro não tem mais o que pagar')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Pagar fatura de dezembro' })).toBeNull())
})

test('a data do pagamento não passa de hoje', async () => {
  const dialog = await openPay()
  const date = within(dialog).getByLabelText('Data do pagamento')
  expect(date).toHaveAttribute('max', '2026-12-15')
  fireEvent.change(date, { target: { value: '2026-12-20' } })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }))
  expect(within(dialog).getByText('O pagamento não pode ter data depois de hoje')).toBeInTheDocument()
  expect(api.cards.pay).not.toHaveBeenCalled()
})

async function typeAmount(dialog: HTMLElement, text: string) {
  const amount = within(dialog).getByLabelText('Valor')
  await userEvent.clear(amount)
  await userEvent.type(amount, text)
}

test('pagar a mais: o excedente abate primeiro as compras da aberta', async () => {
  invoices = [{ ...dez, remainingCents: 30_000, ownRemainingCents: 30_000, dueCents: 30_000 }, jan, fev]
  const dialog = await openPay()
  await typeAmount(dialog, '400,00')
  expect(within(dialog).getByText('R$ 100,00 abate também as compras da fatura de janeiro de 2027.')).toBeInTheDocument()
  await typeAmount(dialog, '700,00')
  expect(
    within(dialog).getByText('R$ 289,90 abate também as compras da fatura de janeiro de 2027, e sobram R$ 110,10 de crédito para a próxima fatura.')
  ).toBeInTheDocument()
  await typeAmount(dialog, '300,00')
  expect(within(dialog).queryByText(/abate também|crédito/)).toBeNull()
})

test('pagar a mais sem compras na aberta: o excedente vira crédito', async () => {
  invoices = [{ ...dez, remainingCents: 30_000, dueCents: 30_000 }, { ...jan, purchasesCents: 0, ownRemainingCents: 0, dueCents: 0 }, fev]
  const dialog = await openPay()
  await typeAmount(dialog, '400,00')
  expect(within(dialog).getByText('Vai sobrar R$ 100,00 de crédito para a próxima fatura.')).toBeInTheDocument()
})

test('conta que fica negativa: a frase diz com quanto', async () => {
  api.accounts.list.mockResolvedValue([{ ...nubank, balanceCents: 10_000 }])
  const dialog = await openPay()
  expect(await within(dialog).findByText(/fica com/)).toHaveTextContent('Nubank fica com − R$ 352,30.')
})

test('recusa da ponte com código fica no campo e mantém o modal aberto', async () => {
  api.cards.pay.mockResolvedValue({ ok: false, error: 'Confira os dados: a data é inválida.', codes: ['data'] })
  const dialog = await openPay()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }))
  expect(await within(dialog).findByText('A data precisa ser até hoje')).toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: 'Pagar fatura de dezembro' })).toBeInTheDocument()
})

test('desfazer o pagamento exclui a transferência uma vez e some', async () => {
  api.cards.pay.mockResolvedValue({ ok: true, value: paid(99, 45_230) })
  api.transactions.remove.mockResolvedValue({ ok: true, value: paid(99, 45_230) })
  const dialog = await openPay()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }))
  expect(await screen.findByText('Pagamento de R$ 452,30 registrado')).toBeInTheDocument()
  const undo = screen.getByRole('button', { name: 'Desfazer' })
  await userEvent.click(undo)
  fireEvent.click(undo)
  expect(api.transactions.remove).toHaveBeenCalledTimes(1)
  expect(api.transactions.remove).toHaveBeenCalledWith(99)
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull())
})

test('excluir um pagamento, sair e voltar ao cartão, pagar: o "Desfazer" antigo sai do ar', async () => {
  api.transactions.remove.mockResolvedValue({ ok: true, value: pagamento })
  api.cards.pay.mockResolvedValue({ ok: true, value: paid(99, 45_230) })
  renderDetail()
  const pagamentos = await screen.findByRole('region', { name: 'Pagamentos' })
  await userEvent.click(within(pagamentos).getByRole('button', { name: /Excluir pagamento de R\$ 400,00/ }))
  await screen.findByText('Pagamento de R$ 400,00 excluído')
  await userEvent.click(screen.getByRole('button', { name: 'Cartões' }))
  act(() => openCard(1))
  await userEvent.click(within(await panel('Fatura de dezembro')).getByRole('button', { name: 'Pagar fatura' }))
  const dialog = await screen.findByRole('dialog', { name: 'Pagar fatura de dezembro' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Pagar' }))
  await screen.findByText('Pagamento de R$ 452,30 registrado')
  await waitFor(() => expect(screen.queryByText('Pagamento de R$ 400,00 excluído')).toBeNull())
  expect(screen.getAllByRole('button', { name: 'Desfazer' })).toHaveLength(1)
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  expect(api.transactions.restore).not.toHaveBeenCalled()
  expect(api.transactions.remove).toHaveBeenLastCalledWith(99)
})

test('duas exclusões seguidas: só o último "Desfazer" vale', async () => {
  api.transactions.remove.mockImplementation(async (id: number) => ({ ok: true, value: id === 30 ? pagamento : pizza }))
  api.transactions.restore.mockImplementation(async (r: Transaction) => ({ ok: true, value: r }))
  renderDetail()
  const pagamentos = await screen.findByRole('region', { name: 'Pagamentos' })
  await userEvent.click(within(pagamentos).getByRole('button', { name: /Excluir pagamento de R\$ 400,00/ }))
  await screen.findByText('Pagamento de R$ 400,00 excluído')
  await pick('Fatura de janeiro de 2027, aberta')
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Pizza' }))
  await screen.findByText('“Pizza” foi excluída')
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Desfazer' })).toHaveLength(1))
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.transactions.restore).toHaveBeenCalledWith(pizza))
  expect(api.transactions.restore).toHaveBeenCalledTimes(1)
})

test('excluir pagamento e desfazer usa restore com o que voltou', async () => {
  api.transactions.remove.mockResolvedValue({ ok: true, value: pagamento })
  api.transactions.restore.mockResolvedValue({ ok: true, value: pagamento })
  renderDetail()
  const pagamentos = await screen.findByRole('region', { name: 'Pagamentos' })
  expect(pagamentos).toHaveTextContent('exclua e pague de novo')
  await userEvent.click(within(pagamentos).getByRole('button', { name: /Excluir pagamento de R\$ 400,00/ }))
  expect(api.transactions.remove).toHaveBeenCalledWith(30)
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  expect(api.transactions.restore).toHaveBeenCalledWith(pagamento)
})

async function deleteCasaco() {
  renderDetail()
  await pick('Fatura de janeiro de 2027, aberta')
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Casaco' }))
  return screen.findByRole('dialog', { name: 'Excluir a parcela 2/6?' })
}

test('excluir parcela: "esta e as próximas" diz quantas e quanto', async () => {
  const dialog = await deleteCasaco()
  await waitFor(() => expect(within(dialog).getByRole('button', { name: /Esta e as próximas/ })).toHaveTextContent('as 2 parcelas restantes · R$ 400,00'))
})

test('excluir parcela: "só esta" usa remove', async () => {
  api.transactions.remove.mockResolvedValue({ ok: true, value: casaco })
  const dialog = await deleteCasaco()
  await userEvent.click(within(dialog).getByRole('button', { name: /Só esta/ }))
  expect(api.transactions.remove).toHaveBeenCalledWith(22)
  expect(api.transactions.removeGroup).not.toHaveBeenCalled()
})

test('excluir parcela: "esta e as próximas" usa removeGroup e desfaz com restoreMany', async () => {
  const removed = [casaco, casaco3]
  api.transactions.removeGroup.mockResolvedValue({ ok: true, value: removed })
  api.transactions.restoreMany.mockResolvedValue({ ok: true, value: removed })
  const dialog = await deleteCasaco()
  await userEvent.click(within(dialog).getByRole('button', { name: /Esta e as próximas/ }))
  expect(api.transactions.removeGroup).toHaveBeenCalledWith(22)
  expect(await screen.findByText('2 parcelas de “Casaco” excluídas')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  expect(api.transactions.restoreMany).toHaveBeenCalledTimes(1)
  expect(api.transactions.restoreMany).toHaveBeenCalledWith(removed)
})

test('compra de fatura fechada: excluir avisa antes', async () => {
  rows = [tx({ id: 50, invoiceId: 11, description: 'Mercado' }), pagamento]
  api.transactions.remove.mockResolvedValue({ ok: true, value: rows[0] })
  renderDetail()
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir Mercado' }))
  const dialog = await screen.findByRole('dialog', { name: 'Excluir compra?' })
  expect(dialog).toHaveTextContent('Esta compra está numa fatura já fechada.')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  expect(api.transactions.remove).toHaveBeenCalledWith(50)
})

test('mover para uma fatura paga: o aviso diz quanto ela voltou a ter a pagar', async () => {
  invoices = [pagaDez, { ...jan, previousCents: 0 }, fev]
  api.transactions.move.mockImplementation(async () => {
    invoices = [{ ...pagaDez, purchasesCents: 94_220, totalCents: 94_220, remainingCents: 8_990, ownRemainingCents: 8_990, dueCents: 8_990, state: 'fechada' }, jan, fev]
    return { ok: true, value: [{ ...pizza, invoiceId: 11, invoiceMoved: true }] }
  })
  renderDetail(card({ due: null }))
  await userEvent.click(await screen.findByRole('button', { name: 'Mover Pizza para a fatura anterior' }))
  expect(api.transactions.move).toHaveBeenCalledWith(21, -1)
  expect(await screen.findByText('Movida para a fatura de dezembro. Ela voltou a ter R$ 89,90 a pagar')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
  expect(api.transactions.move).toHaveBeenLastCalledWith(21, 1)
})
