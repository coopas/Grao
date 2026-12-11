import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { CardSummary, GraoApi, RecurrenceSummary } from '../../../src/shared/api'
import type { Recurrence } from '../../../src/shared/types'

// "Até quando": a conta fixa com prazo (um empréstimo de 3 parcelas). A tela inteira com userEvent, como a das
// contas fixas: o limite deste arquivo é 30 s (sozinha cabe nos 5 s padrão; com a máquina carregada, não).
vi.setConfig({ testTimeout: 30_000 })

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn() },
  cards: { list: vi.fn(), choices: vi.fn(), invoices: vi.fn() },
  categories: { list: vi.fn() },
  transactions: { list: vi.fn() },
  calendar: { get: vi.fn() },
  recurrences: {
    list: vi.fn(), create: vi.fn(), update: vi.fn(), setPaused: vi.fn(), end: vi.fn(), changeAmount: vi.fn(), repair: vi.fn(),
    remove: vi.fn(), restore: vi.fn(), move: vi.fn()
  }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { nextChargeText } from '../../../src/renderer/features/recurrence-form/recurrenceText'
import { queryClient } from '../../../src/renderer/queries'
import { Recorrentes } from '../../../src/renderer/screens/Recorrentes'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

const grao = (window as unknown as { grao: Partial<GraoApi> }).grao
grao.accounts = api.accounts as unknown as GraoApi['accounts']
grao.cards = api.cards as unknown as GraoApi['cards']
grao.categories = api.categories as unknown as GraoApi['categories']
grao.people = { list: vi.fn(async () => []) } as unknown as GraoApi['people']
grao.transactions = api.transactions as unknown as GraoApi['transactions']
grao.recurrences = api.recurrences as unknown as GraoApi['recurrences']
grao.calendar = api.calendar as unknown as GraoApi['calendar']

const accounts = [{ id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 0, archived: false, balanceCents: 100_000 }]
const roxinho = {
  id: 2, name: 'Roxinho', limitCents: 500_000, closingDay: 3, dueDay: 15, payAccountId: 1, artKey: null, archived: false,
  position: { owedCents: 0, committedCents: 0, availableCents: 500_000, openMonth: '2026-12' }, current: null, due: null
} as CardSummary
const categories = [{ id: 6, name: 'Empréstimos', kind: 'despesa', parentId: null, artKey: null, archived: false }]

function bill(over: Partial<RecurrenceSummary> = {}): RecurrenceSummary {
  const amount = over.currentAmountCents ?? 50_000
  return {
    id: 5, kind: 'despesa', accountId: 1, cardId: null, destAccountId: null, categoryId: 6, description: 'Empréstimo', notes: '',
    unit: 'mes', every: 1, startDate: '2026-11-10', endDate: '2027-01-10', auto: false, paused: false, generatedThrough: '2026-12-08',
    amounts: [{ fromDate: over.startDate ?? '2026-11-10', amountCents: amount }],
    state: 'ativa', pausedReason: null, currentAmountCents: amount, nextDate: '2026-12-10', monthCents: amount, attention: false,
    ...over
  }
}

/** 3 vezes, de 10/11 a 10/01: a de novembro já foi; a de hoje é a 2 de 3. */
const emprestimo = bill()
/** 3 vezes, de 10/08 a 10/10: já terminou. */
const quitado = bill({
  id: 6, description: 'Financiamento', startDate: '2026-08-10', endDate: '2026-10-10', state: 'encerrada', nextDate: null, monthCents: 0
})

/** Cobranças pagas antes do dia: conta fixa e data da ocorrência. */
let paidAhead: { id: number; date: string }[] = []

const ok = <T,>(value: T) => ({ ok: true as const, value })
const asRecurrence = (r: RecurrenceSummary): Recurrence => r

function renderScreen() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Recorrentes />
      </ToastProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  // Hoje é terça, 08/12/2026 (só a data é falsa).
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 8, 12))
  queryClient.clear()
  api.accounts.list.mockReset().mockResolvedValue(accounts)
  api.cards.list.mockReset().mockResolvedValue([roxinho])
  api.cards.choices.mockReset().mockResolvedValue({ ok: true, value: { rule: '2026-12', options: [] } })
  api.cards.invoices.mockReset().mockResolvedValue({ ok: true, value: [] })
  api.categories.list.mockReset().mockResolvedValue(categories)
  api.transactions.list.mockReset().mockResolvedValue({ rows: [], total: 0 })
  paidAhead = []
  // O calendário mostra a cobrança paga antes do dia no dia da ocorrência (é de onde a tela tira o que já foi pago).
  api.calendar.get.mockReset().mockImplementation(async (from: string, to: string) =>
    paidAhead
      .filter((p) => p.date >= from && p.date <= to)
      .map((p) => ({
        type: 'lancamento', date: p.date, amountCents: 50_000,
        tx: { id: 900 + p.id, kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 50_000, recurrence: { id: p.id, date: p.date } }
      }))
  )
  for (const fn of Object.values(api.recurrences)) fn.mockReset()
  api.recurrences.list.mockResolvedValue([emprestimo, quitado])
  api.recurrences.create.mockResolvedValue(ok(asRecurrence(emprestimo)))
  api.recurrences.update.mockResolvedValue(ok(asRecurrence(emprestimo)))
  api.recurrences.end.mockResolvedValue(ok(asRecurrence(emprestimo)))
  api.recurrences.move.mockResolvedValue(ok(asRecurrence(bill({ id: 9 }))))
})

afterEach(() => {
  vi.useRealTimers()
})

async function openNew() {
  await userEvent.click(await screen.findByRole('button', { name: 'Nova conta fixa' }))
  return screen.findByRole('dialog', { name: 'Nova conta fixa' })
}

async function pick(drawer: HTMLElement, field: RegExp, option: RegExp) {
  await userEvent.click(within(drawer).getByRole('button', { name: field }))
  await userEvent.click(within(drawer).getByRole('option', { name: option }))
}

/** O empréstimo de R$ 500,00, no Nubank, todo dia `day`. */
async function fillLoan(drawer: HTMLElement, day = '10') {
  await userEvent.type(within(drawer).getByLabelText('Valor'), '500,00')
  await userEvent.type(within(drawer).getByLabelText('Descrição'), 'Empréstimo')
  await pick(drawer, /^Onde/, /Nubank/)
  await pick(drawer, /^Categoria/, /Empréstimos/)
  await userEvent.type(within(drawer).getByLabelText('Dia da cobrança'), day)
}

async function times(drawer: HTMLElement, n: string) {
  await userEvent.click(within(drawer).getByRole('radio', { name: 'Número de vezes' }))
  const field = within(drawer).getByLabelText('Quantas vezes')
  await userEvent.clear(field)
  if (n) await userEvent.type(field, n)
}

const create = () => api.recurrences.create.mock.calls[0][0]

// ---- o formulário ----

test('nova, por um número de vezes: sem fim é o padrão; 3 vezes mostra as datas e o total e cria com a data da última', async () => {
  renderScreen()
  const drawer = await openNew()
  expect(within(drawer).getByRole('radio', { name: 'Sem fim' })).toHaveAttribute('aria-checked', 'true')
  expect(drawer).toHaveTextContent('Cobra até você encerrar.')
  await fillLoan(drawer)
  await times(drawer, '3')
  expect(drawer).toHaveTextContent('3 cobranças: 10 de dezembro, 10 de janeiro de 2027 e 10 de fevereiro de 2027. R$ 1.500,00 no total.')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  await waitFor(() => expect(api.recurrences.create).toHaveBeenCalledTimes(1))
  expect(create()).toMatchObject({ unit: 'mes', every: 1, startDate: '2026-12-10', endDate: '2027-02-10', amountCents: 50_000 })
  expect(await screen.findByText('Conta fixa criada')).toBeInTheDocument()
})

test('dia 31, 3 vezes: fevereiro cobra no último dia, e a última é 28/02', async () => {
  renderScreen()
  const drawer = await openNew()
  await fillLoan(drawer, '31')
  await times(drawer, '3')
  expect(drawer).toHaveTextContent('3 cobranças: 31 de dezembro, 31 de janeiro de 2027 e 28 de fevereiro de 2027.')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  await waitFor(() => expect(create()).toMatchObject({ startDate: '2026-12-31', endDate: '2027-02-28' }))
})

test('semanal, 4 vezes; a cada 2 meses, 12 vezes (lista longa: a primeira, a última e quantas)', async () => {
  renderScreen()
  const drawer = await openNew()
  await fillLoan(drawer)
  await userEvent.click(within(drawer).getByRole('radio', { name: 'Semanal' }))
  await times(drawer, '4')
  // Semanal começa na primeira depois de hoje (amanhã, quarta).
  expect(drawer).toHaveTextContent('4 cobranças: 9 de dezembro, 16 de dezembro, 23 de dezembro e 30 de dezembro. R$ 2.000,00 no total.')
  await userEvent.click(within(drawer).getByRole('radio', { name: 'Outra' }))
  await userEvent.clear(within(drawer).getByLabelText('A cada'))
  await userEvent.type(within(drawer).getByLabelText('A cada'), '2')
  await userEvent.click(within(drawer).getByRole('radio', { name: 'meses' }))
  await userEvent.type(within(drawer).getByLabelText('Dia da cobrança'), '10')
  await times(drawer, '12')
  expect(drawer).toHaveTextContent('12 cobranças, de 10 de dezembro a 10 de outubro de 2028. R$ 6.000,00 no total.')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  await waitFor(() => expect(create()).toMatchObject({ unit: 'mes', every: 2, startDate: '2026-12-10', endDate: '2028-10-10' }))
})

test('número de vezes vazio ou zero: o erro no campo, e nada é criado', async () => {
  renderScreen()
  const drawer = await openNew()
  await fillLoan(drawer)
  await times(drawer, '')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  expect(await within(drawer).findByText('Escreva quantas vezes, de 1 a 360')).toBeInTheDocument()
  await waitFor(() => expect(within(drawer).getByLabelText('Quantas vezes')).toHaveFocus())
  await userEvent.type(within(drawer).getByLabelText('Quantas vezes'), '0')
  expect(within(drawer).queryByText('Escreva quantas vezes, de 1 a 360')).toBeNull()
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  expect(await within(drawer).findByText('Escreva quantas vezes, de 1 a 360')).toBeInTheDocument()
  expect(api.recurrences.create).not.toHaveBeenCalled()
})

test('até uma data: antes da primeira cobrança é recusada na hora; depois, a prévia diz quantas são', async () => {
  renderScreen()
  const drawer = await openNew()
  await fillLoan(drawer)
  await userEvent.click(within(drawer).getByRole('radio', { name: 'Até uma data' }))
  const until = within(drawer).getByLabelText('Última cobrança até')
  expect(until).toHaveAttribute('min', '2026-12-10')
  fireEvent.change(until, { target: { value: '2026-12-09' } })
  expect(drawer).toHaveTextContent('A data final fica antes da primeira cobrança (10 de dezembro). Escolha uma data depois dela.')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  expect(api.recurrences.create).not.toHaveBeenCalled()
  fireEvent.change(until, { target: { value: '2027-03-15' } })
  expect(drawer).toHaveTextContent('4 cobranças: 10 de dezembro, 10 de janeiro de 2027, 10 de fevereiro de 2027 e 10 de março de 2027. R$ 2.000,00 no total.')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  await waitFor(() => expect(create()).toMatchObject({ startDate: '2026-12-10', endDate: '2027-03-15' }))
})

test('a data final recusada pela api volta para o campo "Até quando"', async () => {
  renderScreen()
  const drawer = await openNew()
  await fillLoan(drawer)
  await times(drawer, '3')
  api.recurrences.create.mockResolvedValueOnce({ ok: false, error: 'Confira os dados: a data de fim é inválida.', codes: ['fim'] })
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  expect(await within(drawer).findByText('A data final fica antes da primeira cobrança. Confira as datas antes de salvar.')).toBeInTheDocument()
  await waitFor(() => expect(within(drawer).getByLabelText('Quantas vezes')).toHaveFocus())
})

// ---- onde aparece ----

test('na lista: a próxima diz "2 de 3" e o selo, quando termina; a terminada diz a última e "3 de 3"', async () => {
  renderScreen()
  const row = (await screen.findByRole('button', { name: 'Empréstimo' })).closest('li') as HTMLElement
  expect(row).toHaveTextContent(`${nextChargeText('2026-12-10', '2026-12-08')} · 2 de 3`)
  expect(row).toHaveTextContent('Termina em 10 de janeiro de 2027')
  expect(row).toHaveTextContent('Todo mês, dia 10')
  await userEvent.click(screen.getByRole('button', { name: /Encerradas \(1\)/ }))
  const ended = (await screen.findByRole('button', { name: 'Financiamento' })).closest('li') as HTMLElement
  expect(ended).toHaveTextContent('Terminou em 10 de outubro (3 de 3)')
})

test('no detalhe: a próxima com "2 de 3", e o prazo com quanto falta; a terminada, quando terminou, e Reativar tira o fim', async () => {
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Empréstimo' }))
  const drawer = await screen.findByRole('dialog', { name: 'Empréstimo' })
  expect(drawer).toHaveTextContent('Em 2 dias · 10 de dezembro · 2 de 3')
  expect(drawer).toHaveTextContent('PrazoFaltam 2 de 3 · R$ 1.000,00 até 10 de janeiro de 2027')
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Empréstimo' })).toBeNull())

  await userEvent.click(screen.getByRole('button', { name: /Encerradas \(1\)/ }))
  await userEvent.click(await screen.findByRole('button', { name: 'Financiamento' }))
  const ended = await screen.findByRole('dialog', { name: 'Financiamento' })
  expect(ended).toHaveTextContent('Terminou em 10 de outubro (3 de 3)')
  expect(ended).not.toHaveTextContent('Prazo')
  await userEvent.click(within(ended).getByRole('button', { name: /^Reativar/ }))
  const modal = await screen.findByRole('dialog', { name: 'Reativar “Financiamento”?' })
  await userEvent.click(within(modal).getByRole('button', { name: 'Reativar' }))
  expect(api.recurrences.end).toHaveBeenCalledWith(6, null)
})

test('editar: abre no número de vezes que ela tem; 4 vezes leva a data da 4ª; "Sem fim" tira o fim', async () => {
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Empréstimo' }))
  const detail = await screen.findByRole('dialog', { name: 'Empréstimo' })
  await userEvent.click(within(detail).getByRole('button', { name: /^Editar/ }))
  const form = await screen.findByRole('dialog', { name: 'Editar conta fixa' })
  expect(within(form).getByRole('radio', { name: 'Número de vezes' })).toHaveAttribute('aria-checked', 'true')
  expect(within(form).getByLabelText('Quantas vezes')).toHaveValue('3')
  expect(form).toHaveTextContent('Contando desde a 1ª cobrança, em 10 de novembro.')
  expect(form).toHaveTextContent('3 cobranças: 10 de novembro, 10 de dezembro e 10 de janeiro de 2027. R$ 1.500,00 no total (desde a 1ª).')
  await userEvent.clear(within(form).getByLabelText('Quantas vezes'))
  await userEvent.type(within(form).getByLabelText('Quantas vezes'), '4')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.recurrences.update).toHaveBeenCalledTimes(1))
  expect(api.recurrences.update.mock.calls[0]).toMatchObject([5, { startDate: '2026-11-10', endDate: '2027-02-10' }])
})

test('editar: uma vez só, que já passou, não deixa salvar e diz para usar Encerrar', async () => {
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Empréstimo' }))
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Empréstimo' })).getByRole('button', { name: /^Editar/ }))
  const form = await screen.findByRole('dialog', { name: 'Editar conta fixa' })
  await userEvent.clear(within(form).getByLabelText('Quantas vezes'))
  await userEvent.type(within(form).getByLabelText('Quantas vezes'), '1')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(
    await within(form).findByText('A 1ª cobrança foi em 10 de novembro, que já passou. Para parar de cobrar agora, use Encerrar.')
  ).toBeInTheDocument()
  await userEvent.click(within(form).getByRole('radio', { name: 'Sem fim' }))
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.recurrences.update).toHaveBeenCalledTimes(1))
  expect(api.recurrences.update.mock.calls[0][1]).toMatchObject({ endDate: null })
})

// ---- mudar o dia ----

async function moveTo(dayText: string) {
  await userEvent.click(await screen.findByRole('button', { name: 'Empréstimo' }))
  const drawer = await screen.findByRole('dialog', { name: 'Empréstimo' })
  await userEvent.click(within(drawer).getByRole('button', { name: /Mudar o dia ou onde cobra/ }))
  const form = await screen.findByRole('dialog', { name: 'Mudar o dia ou onde cobra' })
  expect(within(form).queryByRole('radio', { name: 'Número de vezes' })).toBeNull()
  await userEvent.clear(within(form).getByLabelText('Dia da cobrança'))
  await userEvent.type(within(form).getByLabelText('Dia da cobrança'), dayText)
  return form
}

test('mudar o dia mantém o número de cobranças que faltam: dia 10 → 20, a nova termina em 20/01 (não em 10/01)', async () => {
  renderScreen()
  const form = await moveTo('20')
  expect(form).toHaveTextContent('A nova, com estes dados, começa a cobrar em 20 de dezembro. Faz as 2 cobranças que faltam, até 20 de janeiro de 2027.')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.recurrences.end).toHaveBeenCalledTimes(1))
  // O pedido de mudar o dia não leva data final (a nova herda a da antiga, 10/01, que daria 1 só): a nova recebe a dela.
  expect(api.recurrences.move.mock.calls[0][1]).toMatchObject({ lastDate: '2026-12-07', input: { startDate: '2026-12-20' } })
  expect(api.recurrences.move.mock.calls[0][1].input).not.toHaveProperty('endDate')
  expect(api.recurrences.end).toHaveBeenCalledWith(9, '2027-01-20')
  expect(api.recurrences.move.mock.invocationCallOrder[0]).toBeLessThan(api.recurrences.end.mock.invocationCallOrder[0])
  expect(await screen.findByText('“Empréstimo” agora cobra a partir de 20 de dezembro')).toBeInTheDocument()
})

test('mudar o dia: se a data final herdada já dá o mesmo número, é um pedido só', async () => {
  renderScreen()
  const form = await moveTo('5')
  // Dia 5: dezembro (05/12) entra agora e janeiro (05/01) é a última; 10/01 herdado já dá as 2.
  expect(form).toHaveTextContent('Faz as 2 cobranças que faltam, até 5 de janeiro de 2027.')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.recurrences.move).toHaveBeenCalledTimes(1))
  expect(api.recurrences.end).not.toHaveBeenCalled()
})

test('mudar o dia: se acertar o fim da nova falha, a mudança fica e o aviso diz com que fim ela ficou', async () => {
  api.recurrences.end.mockResolvedValueOnce({ ok: false, error: 'Algo deu errado. Nada foi alterado.' })
  renderScreen()
  const form = await moveTo('20')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(
    await screen.findByText(
      '“Empréstimo” agora cobra a partir de 20 de dezembro, mas não deu para acertar quando ela termina: ficou para 10 de janeiro de 2027. Para acertar, abra a conta fixa e use Editar.'
    )
  ).toBeInTheDocument()
  expect(screen.queryByRole('dialog', { name: 'Mudar o dia ou onde cobra' })).toBeNull()
})

test('mudar o dia para depois do fim: a nova tem de começar até a última cobrança; nada é pedido', async () => {
  renderScreen()
  const form = await moveTo('20')
  fireEvent.change(within(form).getByLabelText('Primeira cobrança'), { target: { value: '2027-01-20' } })
  expect(form).toHaveTextContent(
    'A última cobrança desta conta é em 10 de janeiro de 2027: a nova tem de começar até lá. Para cobrar mais vezes, use Editar.'
  )
  expect(within(form).getByRole('button', { name: 'Salvar' })).toBeDisabled()
  expect(api.recurrences.end).not.toHaveBeenCalled()
  expect(api.recurrences.move).not.toHaveBeenCalled()
})

test('mudar o dia antes de qualquer cobrança: a mesma conta muda, com o fim contado no dia novo', async () => {
  api.recurrences.list.mockResolvedValue([
    bill({ startDate: '2026-12-20', endDate: '2027-02-20', generatedThrough: null, nextDate: '2026-12-20', monthCents: 50_000 })
  ])
  renderScreen()
  const form = await moveTo('25')
  expect(form).toHaveTextContent('Ainda não houve cobrança: “Empréstimo” só muda, e a primeira passa a ser em 25 de dezembro. Continua com 3 cobranças, até 25 de fevereiro de 2027.')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.recurrences.update).toHaveBeenCalledTimes(1))
  expect(api.recurrences.update.mock.calls[0][1]).toMatchObject({ startDate: '2026-12-25', endDate: '2027-02-25' })
  expect(api.recurrences.move).not.toHaveBeenCalled()
})

// ---- pagas antes do dia (o que ainda vai entrar) ----

test('detalhe: a 2ª paga antes do dia não conta como falta; falta só a última e R$ 500,00', async () => {
  // A 2ª (10/12) já tem lançamento: a api pula para 10/01 (nextDate).
  api.recurrences.list.mockResolvedValue([bill({ nextDate: '2027-01-10' }), quitado])
  paidAhead = [{ id: 5, date: '2026-12-10' }]
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Empréstimo' }))
  const drawer = await screen.findByRole('dialog', { name: 'Empréstimo' })
  expect(drawer).toHaveTextContent('3 de 3')
  expect(await within(drawer).findByText('Falta a última (3 de 3) · R$ 500,00 em 10 de janeiro de 2027')).toBeInTheDocument()
})

test('detalhe: duas pagas antes do dia, fora de ordem (a 2ª e a 4ª), e uma paga e apagada (volta a contar)', async () => {
  // 5 vezes, de 10/11 a 10/03; a 2ª (10/12) e a 4ª (10/02) pagas antes do dia; a 3ª e a 5ª ainda entram.
  api.recurrences.list.mockResolvedValue([bill({ endDate: '2027-03-10', nextDate: '2027-01-10' })])
  paidAhead = [{ id: 5, date: '2026-12-10' }, { id: 5, date: '2027-02-10' }]
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Empréstimo' }))
  const drawer = await screen.findByRole('dialog', { name: 'Empréstimo' })
  expect(await within(drawer).findByText('Faltam 2 de 5 · R$ 1.000,00 até 10 de março de 2027')).toBeInTheDocument()
})

test('detalhe: a paga antes do dia e depois apagada volta a contar (sem lançamento, a geração a cobra)', async () => {
  api.recurrences.list.mockResolvedValue([bill()])
  paidAhead = []
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Empréstimo' }))
  const drawer = await screen.findByRole('dialog', { name: 'Empréstimo' })
  expect(await within(drawer).findByText('Faltam 2 de 3 · R$ 1.000,00 até 10 de janeiro de 2027')).toBeInTheDocument()
})

test('detalhe: pausada conta de hoje em diante (o período parado não é cobrado)', async () => {
  // Pausada desde 01/12 (cursor parado lá): a de 10/12 ainda pode entrar se retomar antes; conta de ontem em diante.
  api.recurrences.list.mockResolvedValue([
    bill({ state: 'pausada', paused: true, generatedThrough: '2026-11-30', nextDate: '2026-12-10', monthCents: 0 })
  ])
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: 'Empréstimo' }))
  const drawer = await screen.findByRole('dialog', { name: 'Empréstimo' })
  expect(await within(drawer).findByText('Faltam 2 de 3 · R$ 1.000,00 até 10 de janeiro de 2027')).toBeInTheDocument()
})

test('mudar o dia com uma paga antes do dia (S10b): 4 vezes, a de 10/12 paga, dia 10 → 20: a nova faz 2, até 20/02', async () => {
  api.recurrences.list.mockResolvedValue([bill({ endDate: '2027-02-10', nextDate: '2027-01-10' })])
  paidAhead = [{ id: 5, date: '2026-12-10' }]
  renderScreen()
  const form = await moveTo('20')
  expect(await within(form).findByText(/Faz as 2 cobranças que faltam, até 20 de fevereiro de 2027\./)).toBeInTheDocument()
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.recurrences.end).toHaveBeenCalledTimes(1))
  expect(api.recurrences.move.mock.calls[0][1].input).toMatchObject({ startDate: '2027-01-20' })
  expect(api.recurrences.end).toHaveBeenCalledWith(9, '2027-02-20')
})

test('mudar o dia de uma conta com limite de data (Encerrar em 15/01, fora do dia): herda a data, como sempre', async () => {
  api.recurrences.list.mockResolvedValue([bill({ endDate: '2027-01-15' })])
  renderScreen()
  const form = await moveTo('20')
  expect(form).toHaveTextContent('Termina, como a antiga, depois de 15 de janeiro de 2027.')
  expect(form).not.toHaveTextContent('cobranças que faltam')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.recurrences.move).toHaveBeenCalledTimes(1))
  expect(api.recurrences.end).not.toHaveBeenCalled()
  expect(api.calendar.get).not.toHaveBeenCalled()
})

test('"Até uma data" fora do dia de cobrança é um limite de data: selo "Encerra em", sem "k de N" nem "Prazo"', async () => {
  api.recurrences.list.mockResolvedValue([bill({ endDate: '2027-01-15' })])
  renderScreen()
  const row = (await screen.findByRole('button', { name: 'Empréstimo' })).closest('li') as HTMLElement
  expect(row).toHaveTextContent('Encerra em 15 de janeiro de 2027')
  expect(row).toHaveTextContent(`${nextChargeText('2026-12-10', '2026-12-08')} · até 15 de janeiro de 2027`)
  expect(row).not.toHaveTextContent(' de 3')
  await userEvent.click(within(row).getByRole('button', { name: 'Empréstimo' }))
  const drawer = await screen.findByRole('dialog', { name: 'Empréstimo' })
  expect(drawer).not.toHaveTextContent('Prazo')
})

test('calendário com erro: mudar o dia diz que não deu para conferir as pagas, e o detalhe esconde o "Prazo"', async () => {
  const defaults = queryClient.getDefaultOptions()
  queryClient.setDefaultOptions({ queries: { ...defaults.queries, retry: false } })
  try {
    api.calendar.get.mockRejectedValue(new Error('falhou'))
    renderScreen()
    await userEvent.click(await screen.findByRole('button', { name: 'Empréstimo' }))
    const drawer = await screen.findByRole('dialog', { name: 'Empréstimo' })
    await waitFor(() => expect(api.calendar.get).toHaveBeenCalled())
    expect(drawer).not.toHaveTextContent('Prazo')
    await userEvent.click(within(drawer).getByRole('button', { name: /Mudar o dia ou onde cobra/ }))
    const form = await screen.findByRole('dialog', { name: 'Mudar o dia ou onde cobra' })
    expect(await within(form).findByText('Não deu para conferir as cobranças já pagas. Feche e abra de novo.')).toHaveAttribute('role', 'alert')
    expect(within(form).getByRole('button', { name: 'Salvar' })).toBeDisabled()
    expect(api.recurrences.move).not.toHaveBeenCalled()
  } finally {
    queryClient.setDefaultOptions(defaults)
  }
})

test('S5b: a primeira cobrança achada pelo formulário fica depois do fim (novembro sem dia 31): a frase diz por quê', async () => {
  // Hoje 12/11; do dia 20, até 20/12. Para o dia 31: novembro não tem 31, a antiga ainda faz a de 20/11, e a
  // primeira possível da nova é 31/12, depois da última (20/12). Ninguém escolheu data.
  vi.setSystemTime(new Date(2026, 10, 12, 12))
  api.recurrences.list.mockResolvedValue([
    bill({ startDate: '2026-10-20', endDate: '2026-12-20', generatedThrough: '2026-11-12', nextDate: '2026-11-20' })
  ])
  renderScreen()
  const form = await moveTo('31')
  expect(
    await within(form).findByText(
      'A última cobrança desta conta é em 20 de dezembro, antes do primeiro dia 31 possível (31 de dezembro). Para cobrar mais vezes, use Editar.'
    )
  ).toBeInTheDocument()
  expect(within(form).getByRole('button', { name: 'Salvar' })).toBeDisabled()
  expect(api.recurrences.move).not.toHaveBeenCalled()
})
