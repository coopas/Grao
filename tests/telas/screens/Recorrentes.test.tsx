import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { CardSummary, GraoApi, RecurrenceSummary } from '../../../src/shared/api'
import type { Recurrence } from '../../../src/shared/types'

// Tela inteira com userEvent: sozinha cabe nos 5 s padrão, mas com a máquina carregada alguns testes passaram
// deles; o limite deste arquivo é 30 s (o padrão global continua 5 s).
vi.setConfig({ testTimeout: 30_000 })

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn() },
  cards: { list: vi.fn(), choices: vi.fn(), invoices: vi.fn() },
  categories: { list: vi.fn() },
  transactions: { list: vi.fn() },
  // O que falta numa conta com prazo vem do calendário (as pagas antes do dia).
  calendar: { get: vi.fn() },
  recurrences: {
    list: vi.fn(), create: vi.fn(), update: vi.fn(), setPaused: vi.fn(), end: vi.fn(), changeAmount: vi.fn(), repair: vi.fn(),
    remove: vi.fn(), restore: vi.fn(), move: vi.fn()
  }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { addDays, addMonths } from '../../../src/shared/dates'
import { addMonthsToKey } from '../../../src/core/cycle'
import { amountOn, nextOccurrence, occurrences } from '../../../src/core/recurrence'
import { MOTION_MIRROR_KEY, MotionPrefsProvider } from '../../../src/renderer/ui/motion'
import { dueText, relativeDay } from '../../../src/renderer/dueText'
import {
  amountFloor, dateWords, firstChargeOn, frequencyText, nextChargeText, STATE_LABEL
} from '../../../src/renderer/features/recurrence-form/recurrenceText'
import { dayLabel, rangeLabel } from '../../../src/renderer/features/transaction-list/days'
import { longDate } from '../../../src/renderer/features/settings/backupText'
import { movePlan, moveStart } from '../../../src/renderer/features/recurrence-form/movePlan'
import { repeatText } from '../../../src/renderer/features/transaction-form/RepeatField'
import { openBill as openBillFromNav, useBillFocus } from '../../../src/renderer/nav'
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

const accounts = [
  { id: 1, name: 'Nubank', type: 'corrente', initialBalanceCents: 0, archived: false, balanceCents: 100_000 },
  { id: 3, name: 'Reserva', type: 'poupanca', initialBalanceCents: 0, archived: true, balanceCents: 0 }
]
const roxinho = {
  id: 2, name: 'Roxinho', limitCents: 500_000, closingDay: 3, dueDay: 15, payAccountId: 1, artKey: null, archived: false,
  position: { owedCents: 0, committedCents: 0, availableCents: 500_000, openMonth: '2026-12' }, current: null, due: null
} as CardSummary
const categories = [
  { id: 5, name: 'Internet e telefone', kind: 'despesa', parentId: null, artKey: null, archived: false },
  { id: 7, name: 'Assinaturas', kind: 'despesa', parentId: null, artKey: null, archived: false },
  { id: 8, name: 'Academia', kind: 'despesa', parentId: null, artKey: null, archived: false },
  { id: 9, name: 'Salário', kind: 'receita', parentId: null, artKey: null, archived: false }
]

function bill(over: Partial<RecurrenceSummary> = {}): RecurrenceSummary {
  const amount = over.currentAmountCents ?? 9_990
  return {
    id: 1, kind: 'despesa', accountId: 1, cardId: null, destAccountId: null, categoryId: 5, description: 'Internet', notes: '',
    unit: 'mes', every: 1, startDate: '2026-10-13', endDate: null, auto: false, paused: false, generatedThrough: '2026-12-08',
    amounts: [{ fromDate: over.startDate ?? '2026-10-13', amountCents: amount }],
    state: 'ativa', pausedReason: null, currentAmountCents: amount, nextDate: '2026-12-13', monthCents: amount, attention: false,
    ...over
  }
}

const internet = bill()
const streaming = bill({
  id: 2, accountId: null, cardId: 2, categoryId: 7, description: 'Streaming', startDate: '2026-11-05', auto: true,
  currentAmountCents: 5_590, monthCents: 5_590, nextDate: '2027-01-05'
})
const academia = bill({
  id: 3, accountId: 3, categoryId: 8, description: 'Academia', startDate: '2026-09-02', currentAmountCents: 12_000,
  state: 'pausada', pausedReason: 'A conta Reserva está arquivada.', monthCents: 0, nextDate: '2027-01-02'
})
const salario = bill({
  id: 4, kind: 'receita', categoryId: 9, description: 'Salário', startDate: '2026-10-05', auto: true,
  currentAmountCents: 500_000, monthCents: 500_000, nextDate: '2027-01-05'
})

function renderScreen() {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Recorrentes />
      </ToastProvider>
    </QueryClientProvider>
  )
}

const ok = <T,>(value: T) => ({ ok: true as const, value })
const asRecurrence = (r: RecurrenceSummary): Recurrence => r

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
  api.calendar.get.mockReset().mockResolvedValue([])
  for (const fn of Object.values(api.recurrences)) fn.mockReset()
  api.recurrences.list.mockResolvedValue([internet, streaming, academia, salario])
  api.recurrences.create.mockResolvedValue(ok(asRecurrence(internet)))
  api.recurrences.update.mockResolvedValue(ok(asRecurrence(internet)))
  api.recurrences.setPaused.mockResolvedValue(ok(asRecurrence(internet)))
  api.recurrences.end.mockResolvedValue(ok(asRecurrence(internet)))
  api.recurrences.changeAmount.mockResolvedValue(ok(asRecurrence(internet)))
  api.recurrences.repair.mockResolvedValue(ok(asRecurrence(internet)))
  api.recurrences.move.mockResolvedValue(ok(asRecurrence(bill({ id: 9 }))))
})

/** O pedido único de "mudar o dia" (a última data da antiga, a nova e as mudanças de valor). */
const movedWith = () => api.recurrences.move.mock.calls[0][1]

afterEach(() => {
  vi.useRealTimers()
})

// ---- textos ----

test('frequências em texto', () => {
  expect(frequencyText({ unit: 'mes', every: 1, startDate: '2027-01-10' })).toBe('Todo mês, dia 10')
  expect(frequencyText({ unit: 'semana', every: 1, startDate: '2026-12-01' })).toBe('Toda semana, terça')
  expect(frequencyText({ unit: 'semana', every: 2, startDate: '2026-12-01' })).toBe('A cada 2 semanas')
  expect(frequencyText({ unit: 'ano', every: 1, startDate: '2028-02-29' })).toBe('Todo ano, 29/02')
  expect(frequencyText({ unit: 'dia', every: 10, startDate: '2026-12-01' })).toBe('A cada 10 dias')
  expect(frequencyText({ unit: 'mes', every: 3, startDate: '2026-12-01' })).toBe('A cada 3 meses, dia 1')
  expect(frequencyText({ unit: 'mes', every: 1, startDate: '2026-12-07', businessDay: 5 })).toBe('Todo mês, no 5º dia útil')
  expect(frequencyText({ unit: 'mes', every: 1, startDate: '2026-12-30', businessDay: -1 })).toBe('Todo mês, no último dia útil')
  expect(STATE_LABEL).toEqual({ ativa: 'Ativa', pausada: 'Pausada', encerrada: 'Encerrada' })
})

test('a próxima cobrança usa a mesma forma de dizer os dias que os vencimentos', () => {
  expect(relativeDay('2026-12-13', '2026-12-08')).toBe('em 5 dias')
  expect(nextChargeText('2026-12-13', '2026-12-08')).toBe('próxima em 5 dias · 13 de dezembro')
  expect(nextChargeText('2026-12-08', '2026-12-08')).toBe('próxima hoje · 8 de dezembro')
  expect(nextChargeText('2027-03-01', '2026-12-08')).toBe('próxima em 83 dias · 1º de março de 2027')
  // O texto dos vencimentos não mudou.
  expect(dueText('2026-12-13', '2026-12-08').text).toBe('vence em 5 dias')
  expect(dueText('2026-12-05', '2026-12-08')).toEqual({ text: 'venceu há 3 dias', overdue: true })
})

test('primeira cobrança no dia escolhido, pulando os meses que não têm o dia', () => {
  expect(firstChargeOn(10, '2026-12-08')).toBe('2026-12-10')
  expect(firstChargeOn(8, '2026-12-08')).toBe('2026-12-08')
  expect(firstChargeOn(5, '2026-12-08')).toBe('2027-01-05')
  expect(firstChargeOn(31, '2026-11-10')).toBe('2026-12-31')
  expect(firstChargeOn(30, '2027-02-01')).toBe('2027-03-30')
})

test('o novo valor só vale depois da última cobrança feita', () => {
  expect(amountFloor(internet)).toBe('2026-12-09')
  expect(amountFloor(bill({ startDate: '2027-01-10', generatedThrough: null }))).toBe('2027-01-10')
})

// ---- lista ----

test('contas fixas com o total do mês da api, onde cobra e a próxima cobrança', async () => {
  renderScreen()
  expect(await screen.findByRole('heading', { level: 1, name: 'Contas fixas' })).toBeInTheDocument()
  // 99,90 + 55,90 + 0 (a pausada já não cobra nada neste mês): o número é o que a api diz, sem conta na tela.
  const summary = await screen.findByRole('region', { name: 'Neste mês' })
  expect(summary).toHaveTextContent('R$ 155,80')
  expect(summary).toHaveTextContent('em contas fixas')
  const fixed = screen.getByRole('region', { name: 'Despesas' })
  const row = within(fixed).getByRole('button', { name: 'Internet' }).closest('li') as HTMLElement
  expect(row).toHaveTextContent('Todo mês, dia 13')
  expect(row).toHaveTextContent('Nubank')
  expect(row).toHaveTextContent('próxima em 5 dias · 13 de dezembro')
  expect(row).toHaveTextContent('R$ 99,90')
  const card = within(fixed).getByRole('button', { name: 'Streaming' }).closest('li') as HTMLElement
  expect(card).toHaveTextContent('Roxinho')
  // Receita fica fora das contas fixas e fora do total.
  expect(within(fixed).queryByRole('button', { name: 'Salário' })).toBeNull()
  expect(screen.getByRole('region', { name: 'Entradas e transferências' })).toHaveTextContent('Salário')
})

test('pausada por conta arquivada mostra o motivo em texto', async () => {
  renderScreen()
  const row = (await screen.findByRole('button', { name: 'Academia' })).closest('li') as HTMLElement
  expect(row).toHaveTextContent('Pausada')
  expect(row).toHaveTextContent('A conta Reserva está arquivada.')
})

test('precisa de atenção: explica sem termos técnicos e volta a cobrar de hoje em diante', async () => {
  api.recurrences.list.mockResolvedValue([
    bill({ state: 'pausada', attention: true, pausedReason: 'O relógio do computador voltou no tempo. As cobranças ficam em espera até a data voltar ao normal.', generatedThrough: '2026-12-20' })
  ])
  renderScreen()
  const row = (await screen.findByRole('button', { name: 'Internet' })).closest('li') as HTMLElement
  expect(row).toHaveTextContent('Precisa de atenção')
  await userEvent.click(within(row).getByRole('button', { name: 'Internet' }))
  const drawer = await screen.findByRole('dialog', { name: 'Internet' })
  expect(drawer).toHaveTextContent('O relógio do computador voltou no tempo. As cobranças ficam em espera até a data voltar ao normal.')
  expect(row).toHaveTextContent('O relógio voltou no tempo: as cobranças ficam em espera.')
  expect(drawer.textContent).not.toMatch(/controle|cursor|geração|recorrência/i)
  await userEvent.click(within(drawer).getByRole('button', { name: /Voltar a cobrar/ }))
  const confirm = await screen.findByRole('dialog', { name: 'Voltar a cobrar?' })
  expect(confirm).toHaveTextContent('Os dias em que ela ficou parada não são cobrados.')
  await userEvent.click(within(confirm).getByRole('button', { name: 'Voltar a cobrar' }))
  expect(api.recurrences.repair).toHaveBeenCalledWith(1)
})

test('vazio: arte, uma frase, exemplos quietos e "Nova conta fixa"', async () => {
  api.recurrences.list.mockResolvedValue([])
  renderScreen()
  expect(await screen.findByText('Nenhuma conta fixa ainda')).toBeInTheDocument()
  expect(screen.getByText(/internet, streaming, academia/i)).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: 'Nova conta fixa' })).toHaveLength(1)
  expect(screen.getByRole('button', { name: 'Lançar' }).className).not.toMatch(/primary/)
})

// ---- formulário ----

async function openNew() {
  await userEvent.click(await screen.findByRole('button', { name: 'Nova conta fixa' }))
  return screen.findByRole('dialog', { name: 'Nova conta fixa' })
}

async function pick(drawer: HTMLElement, field: RegExp, option: RegExp) {
  await userEvent.click(within(drawer).getByRole('button', { name: field }))
  await userEvent.click(within(drawer).getByRole('option', { name: option }))
}

test('nova conta fixa no cartão envia auto true e a primeira cobrança no próximo dia escolhido', async () => {
  renderScreen()
  const drawer = await openNew()
  await userEvent.type(within(drawer).getByLabelText('Valor'), '55,90')
  await userEvent.type(within(drawer).getByLabelText('Descrição'), 'Streaming')
  await pick(drawer, /^Onde/, /Roxinho/)
  await pick(drawer, /^Categoria/, /Assinaturas/)
  await userEvent.type(within(drawer).getByLabelText('Dia da cobrança'), '5')
  expect(drawer).toHaveTextContent(repeatText(true, true, '2027-01-05'))
  expect(within(drawer).queryByRole('switch', { name: 'Lançar automaticamente' })).toBeNull()
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  expect(api.recurrences.create).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'despesa', description: 'Streaming', amountCents: 5_590, cardId: 2, accountId: null, destAccountId: null, categoryId: 7,
      unit: 'mes', every: 1, startDate: '2027-01-05', auto: true, endDate: null
    })
  )
  expect(await screen.findByText('Conta fixa criada')).toBeInTheDocument()
})

test('na conta: espera confirmação por padrão, com a frase do "Repetir todo mês"', async () => {
  renderScreen()
  const drawer = await openNew()
  await userEvent.type(within(drawer).getByLabelText('Valor'), '99,90')
  await userEvent.type(within(drawer).getByLabelText('Descrição'), 'Internet')
  await pick(drawer, /^Onde/, /Nubank/)
  await pick(drawer, /^Categoria/, /Internet e telefone/)
  await userEvent.type(within(drawer).getByLabelText('Dia da cobrança'), '10')
  const toggle = within(drawer).getByRole('switch', { name: 'Lançar automaticamente' })
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(drawer).toHaveTextContent(repeatText(false, false, '2026-12-10'))
  await userEvent.click(toggle)
  expect(drawer).toHaveTextContent(repeatText(false, true, '2026-12-10'))
  await userEvent.click(toggle)
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  expect(api.recurrences.create).toHaveBeenCalledWith(
    expect.objectContaining({ accountId: 1, cardId: null, startDate: '2026-12-10', auto: false, amountCents: 9_990 })
  )
})

test('dia 31: avisa dos meses curtos', async () => {
  renderScreen()
  const drawer = await openNew()
  await userEvent.type(within(drawer).getByLabelText('Dia da cobrança'), '31')
  expect(drawer).toHaveTextContent('Em meses mais curtos, cobra no último dia.')
  expect(drawer).toHaveTextContent('Primeira cobrança em 31 de dezembro')
})

test('começar no passado diz quantos lançamentos entram ao salvar', async () => {
  renderScreen()
  const drawer = await openNew()
  await pick(drawer, /^Onde/, /Nubank/)
  await userEvent.type(within(drawer).getByLabelText('Dia da cobrança'), '10')
  fireEvent.change(within(drawer).getByLabelText('Primeira cobrança'), { target: { value: '2026-10-10' } })
  expect(drawer).toHaveTextContent(
    'Começa antes de hoje: ao salvar, entram 2 lançamentos de datas passadas (10 de outubro e 10 de novembro), pendentes para você confirmar.'
  )
  // Mais de 366 dias antes de hoje não dá: o aviso vem antes de salvar.
  fireEvent.change(within(drawer).getByLabelText('Primeira cobrança'), { target: { value: '2025-10-10' } })
  expect(drawer).toHaveTextContent('Começa no máximo 366 dias antes de hoje')
})

test('envio recusado foca o primeiro campo errado; código da api vai para o campo; o resto vira aviso', async () => {
  renderScreen()
  const drawer = await openNew()
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  expect(api.recurrences.create).not.toHaveBeenCalled()
  await waitFor(() => expect(within(drawer).getByLabelText('Valor')).toHaveFocus())

  await userEvent.type(within(drawer).getByLabelText('Valor'), '10,00')
  await userEvent.type(within(drawer).getByLabelText('Descrição'), 'Academia')
  await pick(drawer, /^Onde/, /Nubank/)
  await pick(drawer, /^Categoria/, /Academia/)
  await userEvent.type(within(drawer).getByLabelText('Dia da cobrança'), '10')
  api.recurrences.create.mockResolvedValueOnce({ ok: false, error: 'O nome é inválido.', codes: ['nome'] })
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  expect(await within(drawer).findByText('Dê um nome (até 60 caracteres)')).toBeInTheDocument()
  await waitFor(() => expect(within(drawer).getByLabelText('Descrição')).toHaveFocus())

  api.recurrences.create.mockResolvedValueOnce({ ok: false, error: 'Não foi possível salvar.' })
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  expect(await screen.findByText('Não foi possível salvar.')).toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: 'Nova conta fixa' })).toBeInTheDocument()
})

// ---- ações ----

async function openBill(name: string) {
  await userEvent.click(await screen.findByRole('button', { name }))
  return screen.findByRole('dialog', { name })
}

test('mudar o valor a partir de uma data, com a primeira data possível explicada', async () => {
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /Mudar o valor/ }))
  const modal = await screen.findByRole('dialog', { name: 'Mudar o valor' })
  expect(modal).toHaveTextContent('As cobranças até 8 de dezembro já foram feitas e não mudam')
  expect(within(modal).getByLabelText('A partir de')).toHaveValue('2026-12-13')
  expect(within(modal).getByLabelText('A partir de')).toHaveAttribute('min', '2026-12-09')
  fireEvent.change(within(modal).getByLabelText('A partir de'), { target: { value: '2027-03-01' } })
  await userEvent.type(within(modal).getByLabelText('Novo valor'), '109,90')
  expect(modal).toHaveTextContent('A partir de 1º de março de 2027: R$ 109,90 (até lá, nada muda)')
  await userEvent.click(within(modal).getByRole('button', { name: 'Mudar o valor' }))
  expect(api.recurrences.changeAmount).toHaveBeenCalledWith(1, '2027-03-01', 10_990)
})

test('pausar diz o que acontece com as cobranças, e o aviso desfaz', async () => {
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /^Pausar/ }))
  const modal = await screen.findByRole('dialog', { name: 'Pausar “Internet”?' })
  expect(modal).toHaveTextContent('nenhuma cobrança é criada')
  expect(modal).toHaveTextContent('Ao retomar, volta a cobrar das próximas datas. As datas do período pausado ficam sem cobrança. O que já foi lançado não muda.')
  await userEvent.click(within(modal).getByRole('button', { name: 'Pausar' }))
  expect(api.recurrences.setPaused).toHaveBeenCalledWith(1, true)
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.recurrences.setPaused).toHaveBeenLastCalledWith(1, false))
})

test('retomar diz de quando volta a cobrar e que o período pausado não é cobrado', async () => {
  api.recurrences.list.mockResolvedValue([bill({ paused: true, state: 'pausada', nextDate: '2026-12-13' })])
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /^Retomar/ }))
  const modal = await screen.findByRole('dialog', { name: 'Retomar “Internet”?' })
  expect(modal).toHaveTextContent('Volta a cobrar em 13 de dezembro.')
  expect(modal).toHaveTextContent('As datas em que esteve pausada ficam sem cobrança')
  await userEvent.click(within(modal).getByRole('button', { name: 'Retomar' }))
  expect(api.recurrences.setPaused).toHaveBeenCalledWith(1, false)
})

test('encerrar grava a véspera da data escolhida', async () => {
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /^Encerrar/ }))
  const modal = await screen.findByRole('dialog', { name: 'Encerrar “Internet”?' })
  expect(within(modal).getByLabelText('Sem cobranças a partir de')).toHaveValue('2026-12-09')
  fireEvent.change(within(modal).getByLabelText('Sem cobranças a partir de'), { target: { value: '2027-02-01' } })
  expect(modal).toHaveTextContent('A última cobrança é a de 13 de janeiro de 2027')
  await userEvent.click(within(modal).getByRole('button', { name: 'Encerrar' }))
  expect(api.recurrences.end).toHaveBeenCalledWith(1, '2027-01-31')
})

test('excluir apagando os pendentes e desfazer', async () => {
  const pending = { id: 50, kind: 'despesa', status: 'pendente', date: '2026-11-13', amountCents: 9_990, accountId: 1, cardId: null,
    destAccountId: null, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null,
    recurrence: { id: 1, date: '2026-11-13' }, categoryId: 5, description: 'Internet', notes: '', tags: [] }
  api.transactions.list.mockResolvedValue({ rows: [pending], total: 1 })
  const removal = { recurrence: asRecurrence(internet), removed: [pending], unlinked: [] }
  api.recurrences.remove.mockResolvedValue(ok(removal))
  api.recurrences.restore.mockResolvedValue(ok(asRecurrence(internet)))
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /^Excluir/ }))
  const modal = await screen.findByRole('dialog', { name: 'Excluir “Internet”?' })
  expect(modal).toHaveTextContent('os pagos ficam no saldo e em Lançamentos')
  await userEvent.click(await within(modal).findByRole('button', { name: /apagar 1 pendente/i }))
  expect(api.recurrences.remove).toHaveBeenCalledWith(1, true, false)
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.recurrences.restore).toHaveBeenCalledWith(removal))
})

test('excluir apagando tudo (pagos inclusive): o saldo volta ao de antes dela, e desfazer', async () => {
  const paid = { id: 51, kind: 'despesa', status: 'pago', date: '2026-11-13', amountCents: 9_990, accountId: 1, cardId: null,
    destAccountId: null, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null,
    recurrence: { id: 1, date: '2026-11-13' }, categoryId: 5, description: 'Internet', notes: '', tags: [] }
  api.transactions.list.mockResolvedValue({ rows: [], total: 0 })
  const removal = { recurrence: asRecurrence(internet), removed: [paid], unlinked: [] }
  api.recurrences.remove.mockResolvedValue(ok(removal))
  api.recurrences.restore.mockResolvedValue(ok(asRecurrence(internet)))
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /^Excluir/ }))
  const modal = await screen.findByRole('dialog', { name: 'Excluir “Internet”?' })
  expect(modal).toHaveTextContent('O saldo das contas volta a ser o de antes dela')
  await userEvent.click(within(modal).getByRole('button', { name: 'Apagar tudo' }))
  expect(api.recurrences.remove).toHaveBeenCalledWith(1, true, true)
  expect(await screen.findByText('“Internet” e 1 lançamento excluídos')).toBeInTheDocument()
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.recurrences.restore).toHaveBeenCalledWith(removal))
})

test('cobrança que ficou pendente e venceu: dita na linha e no detalhe da conta fixa', async () => {
  const pending = { id: 50, kind: 'despesa', status: 'pendente', date: '2026-11-13', amountCents: 9_990, accountId: 1, cardId: null,
    destAccountId: null, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null,
    recurrence: { id: 1, date: '2026-11-13' }, categoryId: 5, description: 'Internet', notes: '', tags: [] }
  api.transactions.list.mockResolvedValue({ rows: [pending], total: 1 })
  renderScreen()
  expect(await screen.findByText('uma cobrança pendente venceu há 25 dias')).toBeInTheDocument()
  expect(api.transactions.list).toHaveBeenCalledWith(expect.objectContaining({ status: 'pendente' }))
  const drawer = await openBill('Internet')
  expect(within(drawer).getByText('Pendente').closest('div')).toHaveTextContent('Uma cobrança pendente venceu há 25 dias')
})

test('cobranças vencidas: lê só até ontem e todas as páginas (a de uma conta fixa na segunda página também conta)', async () => {
  const row = (id: number, date: string, recurrence: number | null) => ({
    id, kind: 'despesa', status: 'pendente', date, amountCents: 1_000, accountId: 1, cardId: null, destAccountId: null, destCardId: null,
    invoiceId: null, invoiceMoved: false, installment: null, recurrence: recurrence === null ? null : { id: recurrence, date }, categoryId: 5,
    description: 'Avulso', notes: '', tags: []
  })
  const all = [...Array.from({ length: 100 }, (_, i) => row(1000 - i, '2026-12-07', null)), row(60, '2026-11-13', 1)]
  api.transactions.list.mockImplementation(async (f: { offset?: number; limit?: number }) => {
    const offset = f?.offset ?? 0
    return { rows: all.slice(offset, offset + (f?.limit ?? 100)), total: all.length }
  })
  renderScreen()
  expect(await screen.findByText('uma cobrança pendente venceu há 25 dias')).toBeInTheDocument()
  expect(api.transactions.list).toHaveBeenCalledWith(expect.objectContaining({ status: 'pendente', to: '2026-12-07' }))
  expect(api.transactions.list).toHaveBeenCalledWith(expect.objectContaining({ offset: 100 }))
})

test('mudar o dia encerra a antiga e cria a nova num passo só, dizendo de quando', async () => {
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /Mudar o dia ou onde cobra/ }))
  const form = await screen.findByRole('dialog', { name: 'Mudar o dia ou onde cobra' })
  const day = within(form).getByLabelText('Dia da cobrança')
  expect(day).toHaveValue('13')
  await userEvent.clear(day)
  await userEvent.type(day, '20')
  expect(form).toHaveTextContent(
    'Ao salvar, “Internet” para de cobrar depois de 7 de dezembro; o que já foi lançado continua. A nova, com estes dados, começa a cobrar em 20 de dezembro.'
  )
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(api.recurrences.move).toHaveBeenCalledTimes(1)
  expect(api.recurrences.move).toHaveBeenCalledWith(1, {
    lastDate: '2026-12-07',
    input: expect.objectContaining({
      description: 'Internet', amountCents: 9_990, accountId: 1, cardId: null, categoryId: 5, startDate: '2026-12-20', auto: false
    }),
    steps: []
  })
  expect(movedWith().input).not.toHaveProperty('endDate')
  for (const step of ['end', 'create', 'changeAmount'] as const) expect(api.recurrences[step]).not.toHaveBeenCalled()
  expect(await screen.findByText('“Internet” agora cobra a partir de 20 de dezembro')).toBeInTheDocument()
})

test('mudar o dia: a recusa do pedido único não muda nada; o código vai para o campo e salvar de novo manda o pedido inteiro', async () => {
  api.recurrences.move.mockResolvedValueOnce({ ok: false, error: 'Confira os dados: o nome é inválido.', codes: ['nome'] })
  renderScreen()
  const form = await moveTo('20')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(await within(form).findByText('Dê um nome (até 60 caracteres)')).toBeInTheDocument()
  // Nenhuma faixa de "meio feito": o pedido é tudo ou nada.
  expect(form).not.toHaveTextContent('já foi encerrada')
  const name = within(form).getByLabelText('Descrição')
  await userEvent.clear(name)
  await userEvent.type(name, 'Fibra')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.recurrences.move).toHaveBeenCalledTimes(2))
  expect(api.recurrences.move.mock.calls[1][1]).toMatchObject({ lastDate: '2026-12-07', input: { description: 'Fibra', startDate: '2026-12-20' } })
  expect(await screen.findByText('“Internet” agora cobra a partir de 20 de dezembro')).toBeInTheDocument()
  expect(screen.queryByRole('dialog', { name: 'Mudar o dia ou onde cobra' })).toBeNull()
})

test('mudar o dia: um segundo envio recusado ("encerrada") fecha a gaveta com a mensagem e relê a lista', async () => {
  api.recurrences.move.mockResolvedValueOnce({ ok: false, error: 'Esta conta fixa já foi encerrada nessa data, e nada foi mudado agora.', codes: ['encerrada'] })
  renderScreen()
  const form = await moveTo('20')
  const reads = api.recurrences.list.mock.calls.length
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(await screen.findByText(/já foi encerrada nessa data/)).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Mudar o dia ou onde cobra' })).toBeNull())
  expect(api.recurrences.list.mock.calls.length).toBeGreaterThan(reads)
})

test('editar troca nome, categoria e o lançar automaticamente sem mexer no resto', async () => {
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /^Editar/ }))
  const form = await screen.findByRole('dialog', { name: 'Editar conta fixa' })
  const name = within(form).getByLabelText('Descrição')
  await userEvent.clear(name)
  await userEvent.type(name, 'Fibra')
  await userEvent.click(within(form).getByRole('switch', { name: 'Lançar automaticamente' }))
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(api.recurrences.update).toHaveBeenCalledWith(1, {
    kind: 'despesa', accountId: 1, cardId: null, destAccountId: null, categoryId: 5, description: 'Fibra', notes: '',
    unit: 'mes', every: 1, startDate: '2026-10-13', endDate: null, auto: true
  })
})

test('encerrar uma que ainda não começou: a primeira data possível é depois do início, e o diálogo lembra do Excluir', async () => {
  api.recurrences.list.mockResolvedValue([bill({ startDate: '2026-12-15', generatedThrough: null, nextDate: '2026-12-15' })])
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /^Encerrar/ }))
  const modal = await screen.findByRole('dialog', { name: 'Encerrar “Internet”?' })
  const field = within(modal).getByLabelText('Sem cobranças a partir de')
  expect(field).toHaveValue('2026-12-16')
  expect(field).toHaveAttribute('min', '2026-12-16')
  expect(modal).toHaveTextContent('A última cobrança é a de 15 de dezembro.')
  expect(modal).toHaveTextContent('para não cobrar nada, use “Excluir”')
  await userEvent.click(within(modal).getByRole('button', { name: 'Encerrar' }))
  expect(api.recurrences.end).toHaveBeenCalledWith(1, '2026-12-15')
})

test('mudar o dia: a antiga para ontem, a não ser que a de hoje já tenha entrado', () => {
  // Dia 13, hoje 08/12: hoje não é dia de cobrança, a antiga para ontem e a nova pode começar hoje.
  expect(movePlan(internet, '2026-12-08')).toEqual({ charged: true, chargedToday: false, monthly: true, lastDate: '2026-12-07', floor: '2026-12-08' })
  // Dia 8 e a de hoje já entrou: a antiga fica com a de hoje e a nova só começa amanhã.
  const today = bill({ startDate: '2026-10-08', amounts: [{ fromDate: '2026-10-08', amountCents: 9_990 }] })
  expect(movePlan(today, '2026-12-08')).toEqual({ charged: true, chargedToday: true, monthly: true, lastDate: '2026-12-08', floor: '2026-12-09' })
  // Ainda sem cobrança: não encerra (a mesma conta fixa só muda).
  expect(movePlan(bill({ startDate: '2026-12-20', generatedThrough: null }), '2026-12-08').charged).toBe(false)
})

test('encerrada hoje, sem nada pela frente, já vai para as encerradas', async () => {
  api.recurrences.list.mockResolvedValue([streaming, bill({ endDate: '2026-12-08', nextDate: null })])
  renderScreen()
  const fixed = await screen.findByRole('region', { name: 'Despesas' })
  expect(within(fixed).queryByRole('button', { name: 'Internet' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: /Encerradas \(1\)/ }))
  expect(await screen.findByRole('button', { name: 'Internet' })).toBeInTheDocument()
})

// ---- revisão 1 ----

test('retomar num dia de cobrança diz que a de hoje entra agora (se ainda não entrou) e qual é a seguinte', async () => {
  api.recurrences.list.mockResolvedValue([
    bill({ startDate: '2026-10-08', amounts: [{ fromDate: '2026-10-08', amountCents: 9_990 }], paused: true, state: 'pausada', nextDate: '2027-01-08' })
  ])
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /^Retomar/ }))
  const modal = await screen.findByRole('dialog', { name: 'Retomar “Internet”?' })
  expect(modal).toHaveTextContent(
    'Volta a cobrar a partir de hoje. Hoje é dia de cobrança: se ela ainda não entrou, entra agora; a seguinte é em 8 de janeiro de 2027.'
  )
})

test('encerrar num dia de cobrança com a de hoje lançada: o mais cedo é amanhã, e a de hoje fica', async () => {
  api.recurrences.list.mockResolvedValue([bill({ startDate: '2026-10-08', amounts: [{ fromDate: '2026-10-08', amountCents: 9_990 }], nextDate: '2027-01-08' })])
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /^Encerrar/ }))
  const modal = await screen.findByRole('dialog', { name: 'Encerrar “Internet”?' })
  const field = within(modal).getByLabelText('Sem cobranças a partir de')
  expect(field).toHaveAttribute('min', '2026-12-09')
  expect(field).toHaveValue('2026-12-09')
  expect(modal).toHaveTextContent('Nada mais é cobrado depois de hoje. A de hoje já entrou e fica.')
})

test('encerrar uma pausada não dá data de "última cobrança" (as passadas podem ter sido puladas)', async () => {
  api.recurrences.list.mockResolvedValue([bill({ paused: true, state: 'pausada' })])
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /^Encerrar/ }))
  const modal = await screen.findByRole('dialog', { name: 'Encerrar “Internet”?' })
  fireEvent.change(within(modal).getByLabelText('Sem cobranças a partir de'), { target: { value: '2027-02-01' } })
  expect(modal).toHaveTextContent('Nada mais é cobrado depois de 31 de janeiro de 2027.')
  expect(modal).not.toHaveTextContent('A última cobrança')
})

test('encerrar e desfazer volta a data final de antes', async () => {
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /^Encerrar/ }))
  const modal = await screen.findByRole('dialog', { name: 'Encerrar “Internet”?' })
  await userEvent.click(within(modal).getByRole('button', { name: 'Encerrar' }))
  expect(api.recurrences.end).toHaveBeenCalledWith(1, '2026-12-08')
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.recurrences.end).toHaveBeenLastCalledWith(1, null))
})

test('o Desfazer aparece antes de a lista terminar de reler, e a lista é relida', async () => {
  renderScreen()
  const drawer = await openBill('Internet')
  const before = api.recurrences.list.mock.calls.length
  // A releitura nunca termina: o aviso tem de aparecer assim mesmo.
  api.recurrences.list.mockImplementation(() => new Promise(() => {}))
  await userEvent.click(within(drawer).getByRole('button', { name: /^Pausar/ }))
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Pausar “Internet”?' })).getByRole('button', { name: 'Pausar' }))
  expect(await screen.findByRole('button', { name: 'Desfazer' })).toBeInTheDocument()
  expect(api.recurrences.list.mock.calls.length).toBeGreaterThan(before)
})

test('valor novo com data que ficou para trás: a mensagem da api vai para o campo da data', async () => {
  api.recurrences.changeAmount.mockResolvedValueOnce({
    ok: false, codes: ['valor-data'], error: 'O novo valor só pode valer para cobranças que ainda não foram feitas: a partir de 14/12/2026.'
  })
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /Mudar o valor/ }))
  const modal = await screen.findByRole('dialog', { name: 'Mudar o valor' })
  await userEvent.type(within(modal).getByLabelText('Novo valor'), '109,90')
  await userEvent.click(within(modal).getByRole('button', { name: 'Mudar o valor' }))
  const error = await within(modal).findByRole('alert')
  expect(error).toHaveTextContent('a partir de 14/12/2026')
  expect(within(modal).getByLabelText('A partir de')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByRole('dialog', { name: 'Mudar o valor' })).toBeInTheDocument()
})

test('reativar avisa quando outra com o mesmo nome já está cobrando', async () => {
  const old = bill({ state: 'encerrada', endDate: '2026-11-30', nextDate: null, monthCents: 0 })
  const twin = bill({ id: 8, startDate: '2026-12-20', generatedThrough: '2026-12-08', nextDate: '2026-12-20' })
  api.recurrences.list.mockResolvedValue([old, twin])
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: /Encerradas \(1\)/ }))
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Internet' })).toHaveLength(2))
  await userEvent.click(screen.getAllByRole('button', { name: 'Internet' })[1])
  const drawer = await screen.findByRole('dialog', { name: 'Internet' })
  expect(within(drawer).queryByRole('button', { name: /^Encerrar/ })).toBeNull()
  await userEvent.click(within(drawer).getByRole('button', { name: /^Reativar/ }))
  const modal = await screen.findByRole('dialog', { name: 'Reativar “Internet”?' })
  expect(modal).toHaveTextContent('Atenção: outra “Internet” (todo mês, dia 20) já está cobrando. Reativar esta faz as duas cobrarem.')
  await userEvent.click(within(modal).getByRole('button', { name: 'Reativar' }))
  expect(api.recurrences.end).toHaveBeenCalledWith(1, null)
})

test('encerra hoje: selo "Encerra hoje", fica nas encerradas e o detalhe oferece Reativar (não Encerrar nem Mudar o valor)', async () => {
  api.recurrences.list.mockResolvedValue([bill({ endDate: '2026-12-08', nextDate: null })])
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: /Encerradas \(1\)/ }))
  const row = (await screen.findByRole('button', { name: 'Internet' })).closest('li') as HTMLElement
  expect(row).toHaveTextContent('Encerra hoje')
  expect(row).toHaveTextContent('Nada mais é cobrado depois de hoje')
  await userEvent.click(within(row).getByRole('button', { name: 'Internet' }))
  const drawer = await screen.findByRole('dialog', { name: 'Internet' })
  expect(within(drawer).getByRole('button', { name: /^Reativar/ })).toBeInTheDocument()
  expect(within(drawer).queryByRole('button', { name: /^Encerrar/ })).toBeNull()
  expect(within(drawer).queryByRole('button', { name: /Mudar o valor/ })).toBeNull()
})

test('o total conta o que uma encerrada já cobrou neste mês; atenção não conta como pausada; cada linha diz o seu "neste mês"', async () => {
  api.recurrences.list.mockResolvedValue([
    internet,
    bill({ id: 5, description: 'Curso', state: 'encerrada', endDate: '2026-12-05', nextDate: null, monthCents: 8_900, currentAmountCents: 8_900 }),
    bill({ id: 6, description: 'Água', state: 'pausada', attention: true, pausedReason: 'x', monthCents: 0 })
  ])
  renderScreen()
  const summary = await screen.findByRole('region', { name: 'Neste mês' })
  expect(summary).toHaveTextContent('R$ 188,90')
  expect(summary).toHaveTextContent('1 cobrando')
  expect(summary).toHaveTextContent('1 precisa de atenção · 1 encerrada')
  expect(summary).not.toHaveTextContent('pausada')
  const row = screen.getByRole('button', { name: 'Internet' }).closest('li') as HTMLElement
  expect(row).toHaveTextContent('neste mês R$ 99,90')
})

test('uma que ainda não começou diz quando começa', async () => {
  api.recurrences.list.mockResolvedValue([bill({ startDate: '2027-01-05', generatedThrough: null, nextDate: '2027-01-05', monthCents: 0 })])
  renderScreen()
  const row = (await screen.findByRole('button', { name: 'Internet' })).closest('li') as HTMLElement
  expect(row).toHaveTextContent('começa em 5 de janeiro de 2027')
})

test('semanal: a primeira cobrança padrão é depois de hoje, e a frase vem do mesmo texto do "Repetir todo mês"', async () => {
  renderScreen()
  const drawer = await openNew()
  await userEvent.click(within(drawer).getByRole('radio', { name: 'Semanal' }))
  expect(within(drawer).getByLabelText('Primeira cobrança')).toHaveValue('2026-12-09')
  expect(drawer).toHaveTextContent(repeatText(false, false, '2026-12-09', 'toda semana, quarta'))
})

// ---- mudar o dia: o mês que a antiga ainda ia cobrar ----

test('mudar o dia nunca cobra um mês duas vezes nem pula um mês calado', () => {
  // Dia 10 → dia 25, no dia 12/12, com a de 10/12 já cobrada: a nova começa em 25/01.
  const ten = { startDate: '2026-10-10', nextDate: '2027-01-10' }
  expect(moveStart(ten, 25, movePlan({ ...ten, unit: 'mes', every: 1, endDate: null, generatedThrough: '2026-12-12' }, '2026-12-12').floor))
    .toEqual({ start: '2027-01-25', earlier: null, keepUntil: null, shortMonth: null })
  // Dia 25 → dia 5, no dia 12/12, com 25/11 cobrada e 25/12 por vir: dezembro pode entrar agora (05/12) ou ficar sem.
  const twentyFive = { startDate: '2026-10-25', nextDate: '2026-12-25' }
  expect(moveStart(twentyFive, 5, '2026-12-12')).toEqual({ start: '2027-01-05', earlier: '2026-12-05', keepUntil: null, shortMonth: null })
})

const day25 = bill({ startDate: '2026-10-25', amounts: [{ fromDate: '2026-10-25', amountCents: 9_990 }], nextDate: '2026-12-25' })

async function moveTo(dayText: string) {
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /Mudar o dia ou onde cobra/ }))
  const form = await screen.findByRole('dialog', { name: 'Mudar o dia ou onde cobra' })
  await userEvent.clear(within(form).getByLabelText('Dia da cobrança'))
  await userEvent.type(within(form).getByLabelText('Dia da cobrança'), dayText)
  return form
}

test('dia 25 → dia 5: escolhe cobrar dezembro também (padrão), com o dinheiro dito', async () => {
  api.recurrences.list.mockResolvedValue([day25])
  renderScreen()
  const form = await moveTo('5')
  const now = within(form).getByRole('radio', { name: /^Cobrar dezembro também/ })
  expect(now).toHaveAttribute('aria-checked', 'true')
  expect(now).toHaveTextContent('R$ 99,90 entra agora com a data de 5 de dezembro, como pendente já vencida.')
  expect(within(form).getByRole('radio', { name: /^Começar em 5 de janeiro de 2027/ })).toHaveTextContent('Dezembro fica sem cobrança.')
  expect(form).toHaveTextContent('A nova, com estes dados, começa com a cobrança de 5 de dezembro, que entra agora como pendente já vencida.')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(movedWith()).toMatchObject({ lastDate: '2026-12-07', input: { startDate: '2026-12-05', amountCents: 9_990 } })
})

test('dia 25 → dia 5: escolhe começar em janeiro, e dezembro fica sem cobrança', async () => {
  api.recurrences.list.mockResolvedValue([day25])
  renderScreen()
  const form = await moveTo('5')
  await userEvent.click(within(form).getByRole('radio', { name: /^Começar em 5 de janeiro de 2027/ }))
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(movedWith().input).toMatchObject({ startDate: '2027-01-05' })
})

test('dia 13 → dia 25: o mês da próxima já recebe a nova, sem pergunta', async () => {
  renderScreen()
  const form = await moveTo('25')
  expect(within(form).queryByRole('radio', { name: /também/ })).toBeNull()
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(movedWith().input).toMatchObject({ startDate: '2026-12-25' })
})

const withStep = bill({
  amounts: [{ fromDate: '2026-10-13', amountCents: 9_990 }, { fromDate: '2027-02-16', amountCents: 10_990 }], endDate: '2027-06-30'
})

test('mudar o dia mantém a mudança de valor marcada e a data final, no mesmo pedido', async () => {
  api.recurrences.list.mockResolvedValue([withStep])
  renderScreen()
  const form = await moveTo('20')
  expect(form).toHaveTextContent(
    'A nova, com estes dados, começa a cobrar em 20 de dezembro. Mantém a mudança de valor marcada para 16 de fevereiro de 2027 (R$ 109,90) e termina, como a antiga, depois de 30 de junho de 2027.'
  )
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.recurrences.move).toHaveBeenCalledTimes(1))
  expect(movedWith()).toMatchObject({
    lastDate: '2026-12-07', input: { amountCents: 9_990, startDate: '2026-12-20' }, steps: [{ fromDate: '2027-02-16', amountCents: 10_990 }]
  })
})

// ---- revisão 2 ----

test('mudar o dia: todo mês é cobrado uma vez só pelas duas juntas, em qualquer par de dias, data e escolha', () => {
  const dates = ['2026-11-05', '2026-11-30', '2026-12-12', '2026-12-31', '2027-01-31', '2027-02-01', '2027-02-28', '2028-01-31', '2028-02-28', '2028-02-29']
  let cases = 0
  for (const today of dates) {
    for (let oldDay = 1; oldDay <= 31; oldDay++) {
      const startDate = firstChargeOn(oldDay, '2025-01-01')
      const sched = { unit: 'mes' as const, every: 1, startDate, endDate: null }
      const chargeDay = occurrences(sched, today, today).length > 0
      // Com e sem a de hoje já lançada (só faz diferença num dia de cobrança).
      for (const todayIn of chargeDay ? [true, false] : [true]) {
        const generatedThrough = todayIn ? today : addDays(today, -1)
        const r = { ...sched, generatedThrough, nextDate: nextOccurrence(sched, generatedThrough), state: 'ativa' as const }
        const plan = movePlan(r, today)
        for (let newDay = 1; newDay <= 31; newDay++) {
          const c = moveStart(r, newDay, plan.floor)
          const last = c.keepUntil ?? plan.lastDate
          for (const option of c.earlier ? ['agora', 'depois'] : ['única']) {
            const start = option === 'agora' ? (c.earlier as string) : c.start
            const label = `${today} ${oldDay}→${newDay} ${todayIn ? 'com' : 'sem'} a de hoje, ${option}`
            // A nova guarda o dia escolhido (a agenda tira o dia da data de início).
            expect(Number(start.slice(8, 10)), label).toBe(newDay)
            const horizon = addMonths(today, 8)
            const charges = [...occurrences(sched, startDate, last), ...occurrences({ ...sched, startDate: start }, start, horizon)]
            const perMonth = new Map<string, number>()
            for (const d of charges) perMonth.set(d.slice(0, 7), (perMonth.get(d.slice(0, 7)) ?? 0) + 1)
            const skipped = option === 'depois' ? (c.earlier as string).slice(0, 7) : null
            for (let m = startDate.slice(0, 7); m < horizon.slice(0, 7); m = addMonthsToKey(m, 1)) {
              expect(perMonth.get(m) ?? 0, `${label}: ${m}`).toBe(m === skipped ? 0 : 1)
            }
            cases++
          }
        }
      }
    }
  }
  expect(cases).toBeGreaterThan(9_000)
}, 30_000) // milhares de casos: levou 4,2 s no executor Windows do GitHub, perto dos 5 s padrão

test('mudar o dia nos meses curtos: a antiga faz a cobrança do mês sem o dia novo, e a nova começa no seguinte', () => {
  // Dia 20 → 31 em 05/11 (20/10 cobrada, próxima 20/11): novembro não tem 31.
  const twenty = { unit: 'mes' as const, every: 1, startDate: '2026-08-20', endDate: null, generatedThrough: '2026-11-05', nextDate: '2026-11-20' }
  const p1 = movePlan(twenty, '2026-11-05')
  expect(moveStart(twenty, 31, p1.floor)).toEqual({ start: '2026-12-31', earlier: null, keepUntil: '2026-11-20', shortMonth: '2026-11' })
  // Dia 31 → 30 em 30/11 (a de 30/11 é a do dia 31 preso ao fim do mês). Já lançada: a nova começa em 30/12.
  const thirtyOne = { unit: 'mes' as const, every: 1, startDate: '2026-01-31', endDate: null }
  const inToday = { ...thirtyOne, generatedThrough: '2026-11-30', nextDate: '2026-12-31' }
  expect(moveStart(inToday, 30, movePlan(inToday, '2026-11-30').floor)).toEqual({ start: '2026-12-30', earlier: null, keepUntil: null, shortMonth: null })
  // Ainda não lançada: a nova cobra hoje mesmo (30/11), a antiga para ontem.
  const notYet = { ...thirtyOne, generatedThrough: '2026-11-29', nextDate: '2026-11-30' }
  const p2 = movePlan(notYet, '2026-11-30')
  expect(p2.lastDate).toBe('2026-11-29')
  expect(moveStart(notYet, 30, p2.floor).start).toBe('2026-11-30')
  // Dia 30 → 31 em 31/01 (fevereiro em seguida): a antiga faz 28/02, a nova começa em 31/03.
  const thirty = { unit: 'mes' as const, every: 1, startDate: '2026-10-30', endDate: null, generatedThrough: '2027-01-31', nextDate: '2027-02-28' }
  expect(moveStart(thirty, 31, movePlan(thirty, '2027-01-31').floor)).toEqual({
    start: '2027-03-31', earlier: null, keepUntil: '2027-02-28', shortMonth: '2027-02'
  })
})

test('dia 20 → 31 em 05/11: a frase diz que a antiga ainda faz novembro, e salvar encerra depois dela', async () => {
  vi.setSystemTime(new Date(2026, 10, 5, 12))
  api.recurrences.list.mockResolvedValue([
    bill({ startDate: '2026-08-20', amounts: [{ fromDate: '2026-08-20', amountCents: 9_990 }], generatedThrough: '2026-11-05', nextDate: '2026-11-20' })
  ])
  renderScreen()
  const form = await moveTo('31')
  expect(within(form).queryByRole('radio', { name: /também/ })).toBeNull()
  expect(form).toHaveTextContent(
    'Ao salvar, “Internet” ainda faz a cobrança de 20 de novembro (novembro não tem dia 31) e para depois dela; o que já foi lançado continua. A nova, com estes dados, começa a cobrar em 31 de dezembro.'
  )
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(movedWith()).toMatchObject({ lastDate: '2026-11-20', input: { startDate: '2026-12-31' } })
})

test('data final antes da primeira cobrança no dia novo: diz antes de salvar e não deixa salvar', async () => {
  api.recurrences.list.mockResolvedValue([bill({ endDate: '2027-01-15' })])
  renderScreen()
  const form = await moveTo('20')
  fireEvent.change(within(form).getByLabelText('Primeira cobrança'), { target: { value: '2027-02-20' } })
  expect(form).toHaveTextContent(
    'Esta conta termina em 15 de janeiro de 2027, antes da primeira cobrança no novo dia. Se quer parar de cobrar, use Encerrar.'
  )
  expect(within(form).getByRole('button', { name: 'Salvar' })).toBeDisabled()
  expect(api.recurrences.move).not.toHaveBeenCalled()
})

test('prazo (o fim é uma cobrança) antes da primeira cobrança no dia novo: diz até quando a nova pode começar e não deixa salvar', async () => {
  // 13/12 e 13/01 ainda faltam; a nova escolhida à mão em 20/02 começaria depois da última.
  api.recurrences.list.mockResolvedValue([bill({ endDate: '2027-01-13' })])
  renderScreen()
  const form = await moveTo('20')
  fireEvent.change(within(form).getByLabelText('Primeira cobrança'), { target: { value: '2027-02-20' } })
  expect(form).toHaveTextContent(
    'A última cobrança desta conta é em 13 de janeiro de 2027: a nova tem de começar até lá. Para cobrar mais vezes, use Editar.'
  )
  expect(within(form).getByRole('button', { name: 'Salvar' })).toBeDisabled()
  expect(api.recurrences.move).not.toHaveBeenCalled()
  expect(api.recurrences.end).not.toHaveBeenCalled()
})

test('cobrar o mês agora com um valor novo marcado entre a data atrasada e hoje: cada mês cobra o que a antiga cobraria', async () => {
  const old = bill({
    startDate: '2026-10-25', nextDate: '2026-12-25',
    amounts: [{ fromDate: '2026-10-25', amountCents: 9_990 }, { fromDate: '2026-12-06', amountCents: 12_990 }]
  })
  api.recurrences.list.mockResolvedValue([old])
  renderScreen()
  const form = await moveTo('5')
  // A cobrança de 05/12 toma o lugar da de 25/12 da antiga: custa o que ela custaria (129,90). O valor marcado
  // para 06/12 passa a valer de amanhã (09/12), e a frase diz "já com o valor", nunca "amanhã".
  expect(within(form).getByRole('radio', { name: /^Cobrar dezembro também/ })).toHaveTextContent('R$ 129,90')
  expect(form).toHaveTextContent('Segue já com o valor de R$ 129,90.')
  expect(form).not.toHaveTextContent('9 de dezembro')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.recurrences.move).toHaveBeenCalledTimes(1))
  expect(movedWith().steps).toEqual([{ fromDate: '2026-12-09', amountCents: 12_990 }])
  const created = movedWith().input
  expect(created).toMatchObject({ startDate: '2026-12-05', amountCents: 12_990 })
  const newAmounts = [{ fromDate: created.startDate, amountCents: created.amountCents }, { fromDate: '2026-12-09', amountCents: 12_990 }]
  // Em cada mês, dezembro (a cobrança atrasada) inclusive, a nova cobra o que a antiga cobraria.
  for (let k = 0; k <= 6; k++) {
    const month = addMonthsToKey('2026-12', k)
    const end = addDays(addMonths(`${month}-01`, 1), -1)
    const newDate = occurrences({ unit: 'mes', every: 1, startDate: '2026-12-05', endDate: null }, `${month}-01`, end)[0]
    const oldDate = occurrences({ unit: 'mes', every: 1, startDate: '2026-10-25', endDate: null }, `${month}-01`, end)[0]
    expect(amountOn(newAmounts, newDate)).toBe(amountOn(old.amounts, oldDate))
  }
})

test('cobrar o mês agora no cartão diz se a fatura já fechou ou já está paga, com as palavras do lançamento', async () => {
  const onCard = bill({ accountId: null, cardId: 2, auto: true, startDate: '2026-10-25', amounts: [{ fromDate: '2026-10-25', amountCents: 5_590 }], nextDate: '2026-12-25' })
  api.recurrences.list.mockResolvedValue([onCard])
  api.cards.choices.mockResolvedValue({
    ok: true, value: { rule: '2026-12', options: [{ closeMonth: '2026-12', closingDate: '2026-12-03', dueDate: '2026-12-15' }] }
  })
  api.cards.invoices.mockResolvedValue({ ok: true, value: [{ id: 11, cardId: 2, closeMonth: '2026-12', closingDate: '2026-12-03', dueDate: '2026-12-15', state: 'fechada' }] })
  renderScreen()
  const form = await moveTo('2')
  const now = within(form).getByRole('radio', { name: /^Cobrar dezembro também/ })
  await waitFor(() =>
    expect(now).toHaveTextContent(
      'R$ 55,90 entra agora com a data de 2 de dezembro, na fatura que vence em 15 de dezembro. Essa fatura já fechou: o total dela muda.'
    )
  )
})

test('cobrar o mês agora no cartão, numa fatura já paga', async () => {
  api.recurrences.list.mockResolvedValue([
    bill({ accountId: null, cardId: 2, auto: true, startDate: '2026-10-25', amounts: [{ fromDate: '2026-10-25', amountCents: 5_590 }], nextDate: '2026-12-25' })
  ])
  api.cards.choices.mockResolvedValue({
    ok: true, value: { rule: '2026-12', options: [{ closeMonth: '2026-12', closingDate: '2026-12-03', dueDate: '2026-12-15' }] }
  })
  api.cards.invoices.mockResolvedValue({ ok: true, value: [{ id: 11, cardId: 2, closeMonth: '2026-12', closingDate: '2026-12-03', dueDate: '2026-12-15', state: 'paga' }] })
  renderScreen()
  const form = await moveTo('2')
  await waitFor(() =>
    expect(within(form).getByRole('radio', { name: /^Cobrar dezembro também/ })).toHaveTextContent(
      'Essa fatura já foi paga: com esta cobrança, ela volta a ter o que pagar.'
    )
  )
})

test('as que ainda não começaram contam à parte, e a linha de atenção diz "já entrou neste mês"', async () => {
  api.recurrences.list.mockResolvedValue([
    internet,
    bill({ id: 3, description: 'Academia', startDate: '2027-01-05', generatedThrough: null, nextDate: '2027-01-05', monthCents: 0 }),
    bill({ id: 6, description: 'Água', state: 'pausada', attention: true, pausedReason: 'x', monthCents: 18_000 })
  ])
  renderScreen()
  const summary = await screen.findByRole('region', { name: 'Neste mês' })
  expect(summary).toHaveTextContent('1 cobrando')
  expect(summary).toHaveTextContent('1 começa em janeiro')
  const water = screen.getByRole('button', { name: 'Água' }).closest('li') as HTMLElement
  expect(water).toHaveTextContent('já entrou neste mês R$ 180,00')
})

test('com movimento reduzido, as encerradas abrem sem animar a altura', async () => {
  localStorage.setItem(MOTION_MIRROR_KEY, 'true')
  api.recurrences.list.mockResolvedValue([bill({ state: 'encerrada', endDate: '2026-11-30', nextDate: null })])
  render(
    <MotionPrefsProvider>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <Recorrentes />
        </ToastProvider>
      </QueryClientProvider>
    </MotionPrefsProvider>
  )
  await userEvent.click(await screen.findByRole('button', { name: /Encerradas \(1\)/ }))
  const list = document.getElementById('contas-fixas-encerradas') as HTMLElement
  expect(list.style.height).toBe('')
  localStorage.removeItem(MOTION_MIRROR_KEY)
  delete document.documentElement.dataset.reducedMotion
})

test('sem movimento reduzido, as encerradas abrem animando a altura', async () => {
  api.recurrences.list.mockResolvedValue([bill({ state: 'encerrada', endDate: '2026-11-30', nextDate: null })])
  renderScreen()
  await userEvent.click(await screen.findByRole('button', { name: /Encerradas \(1\)/ }))
  const list = document.getElementById('contas-fixas-encerradas') as HTMLElement
  expect(list.style.height).not.toBe('')
})

test('dia 31 → 29 em 31/01, com a de hoje ainda por lançar: janeiro entra agora (29/01), sem pergunta, porque "depois" pularia fevereiro também', () => {
  const r = { unit: 'mes' as const, every: 1, startDate: '2026-10-31', endDate: null, generatedThrough: '2027-01-30', nextDate: '2027-01-31' }
  const plan = movePlan(r, '2027-01-31')
  expect(moveStart(r, 29, plan.floor)).toEqual({ start: '2027-01-29', earlier: null, keepUntil: null, shortMonth: null })
})

// ---- revisão 3 ----

test('data atrasada sem pergunta (31 → 29 em 31/01) no cartão: diz por que entra agora e o estado da fatura', async () => {
  vi.setSystemTime(new Date(2027, 0, 31, 12))
  api.recurrences.list.mockResolvedValue([
    bill({
      accountId: null, cardId: 2, auto: true, startDate: '2026-10-31', amounts: [{ fromDate: '2026-10-31', amountCents: 5_590 }],
      generatedThrough: '2027-01-30', nextDate: '2027-01-31'
    })
  ])
  api.cards.choices.mockResolvedValue({
    ok: true, value: { rule: '2027-02', options: [{ closeMonth: '2027-02', closingDate: '2027-02-03', dueDate: '2027-02-15' }] }
  })
  api.cards.invoices.mockResolvedValue({ ok: true, value: [{ id: 12, cardId: 2, closeMonth: '2027-02', closingDate: '2027-02-03', dueDate: '2027-02-15', state: 'paga' }] })
  renderScreen()
  const form = await moveTo('29')
  expect(within(form).queryByRole('radio', { name: /também/ })).toBeNull()
  await waitFor(() =>
    expect(form).toHaveTextContent(
      'A nova, com estes dados, começa com a cobrança de 29 de janeiro, que entra agora na fatura que vence em 15 de fevereiro. Essa fatura já foi paga: com esta cobrança, ela volta a ter o que pagar. Assim janeiro não fica sem cobrança.'
    )
  )
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  // A de 29/01 toma o lugar da de 31/01 da antiga, pelo preço dela.
  expect(movedWith().input).toMatchObject({ startDate: '2027-01-29', amountCents: 5_590, cardId: 2 })
})

test('a antiga com data final pela frente (mudar o dia que guardou uma cobrança) diz "Termina em" e não oferece mudar o dia de novo', async () => {
  api.recurrences.list.mockResolvedValue([bill({ endDate: '2026-12-13', nextDate: '2026-12-13' })])
  renderScreen()
  const row = (await screen.findByRole('button', { name: 'Internet' })).closest('li') as HTMLElement
  // O fim cai num dia de cobrança: é prazo, e o selo diz "Termina" (um limite de data diria "Encerra").
  expect(row).toHaveTextContent('Termina em 13 de dezembro')
  await userEvent.click(within(row).getByRole('button', { name: 'Internet' }))
  const drawer = await screen.findByRole('dialog', { name: 'Internet' })
  expect(within(drawer).queryByRole('button', { name: /Mudar o dia ou onde cobra/ })).toBeNull()
  expect(within(drawer).getByRole('button', { name: /^Encerrar/ })).toBeInTheDocument()
})

test('primeira cobrança escolhida à mão depois da proposta: diz os meses que ficam sem cobrança', async () => {
  renderScreen()
  const form = await moveTo('20')
  fireEvent.change(within(form).getByLabelText('Primeira cobrança'), { target: { value: '2027-02-20' } })
  expect(form).toHaveTextContent('Dezembro e janeiro ficam sem cobrança.')
  fireEvent.change(within(form).getByLabelText('Primeira cobrança'), { target: { value: '2027-01-20' } })
  expect(form).toHaveTextContent('Dezembro fica sem cobrança.')
  fireEvent.change(within(form).getByLabelText('Primeira cobrança'), { target: { value: '2026-12-20' } })
  expect(form).not.toHaveTextContent('sem cobrança.')
})

test('vindo de outra tela ("Ver conta fixa" no calendário), abre o detalhe daquela conta fixa', async () => {
  let focus: number | null = -1
  function Probe() {
    focus = useBillFocus()
    return null
  }
  openBillFromNav(2)
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Recorrentes />
        <Probe />
      </ToastProvider>
    </QueryClientProvider>
  )
  expect(await screen.findByRole('dialog', { name: 'Streaming' })).toBeInTheDocument()
  // O pedido foi atendido: voltar à tela depois não reabre o detalhe.
  expect(focus).toBeNull()
})

// ---- revisão final: mudar o dia de uma conta que não é mensal, e as frases ----

test('mudar o dia de uma semanal: a antiga cobra até hoje, a nova começa depois de hoje, sem a pergunta do mês', async () => {
  vi.setSystemTime(new Date(2026, 11, 12, 12))
  const weekly = bill({
    unit: 'semana', startDate: '2026-11-03', amounts: [{ fromDate: '2026-11-03', amountCents: 2_500 }], currentAmountCents: 2_500,
    generatedThrough: '2026-12-12', nextDate: '2026-12-15'
  })
  expect(movePlan(weekly, '2026-12-12')).toEqual({ charged: true, chargedToday: false, monthly: false, lastDate: '2026-12-12', floor: '2026-12-13' })
  api.recurrences.list.mockResolvedValue([weekly])
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /Mudar o dia ou onde cobra/ }))
  const form = await screen.findByRole('dialog', { name: 'Mudar o dia ou onde cobra' })
  await userEvent.click(within(form).getByRole('radio', { name: 'Mensal' }))
  await userEvent.clear(within(form).getByLabelText('Dia da cobrança'))
  await userEvent.type(within(form).getByLabelText('Dia da cobrança'), '5')
  expect(within(form).queryByRole('radio', { name: /também/ })).toBeNull()
  expect(form).toHaveTextContent(
    'Ao salvar, “Internet” para de cobrar depois da última cobrança até hoje; o que já foi lançado continua. A nova, com estes dados, começa a cobrar em 5 de janeiro de 2027.'
  )
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(movedWith()).toMatchObject({ lastDate: '2026-12-12', input: { unit: 'mes', every: 1, startDate: '2027-01-05' } })
})

test('mês curto com a antiga pausada: diz que o mês fica sem cobrança', async () => {
  vi.setSystemTime(new Date(2026, 10, 5, 12))
  api.recurrences.list.mockResolvedValue([
    bill({
      startDate: '2026-08-20', amounts: [{ fromDate: '2026-08-20', amountCents: 9_990 }], generatedThrough: '2026-11-05', nextDate: '2026-11-20',
      paused: true, state: 'pausada'
    })
  ])
  renderScreen()
  const form = await moveTo('31')
  expect(form).toHaveTextContent('A nova, com estes dados, começa a cobrar em 31 de dezembro. Novembro fica sem cobrança: não tem dia 31 e “Internet” está pausada.')
})

test('data escolhida à mão que cobraria o mesmo mês duas vezes: avisa e diz o mês', async () => {
  api.recurrences.list.mockResolvedValue([
    bill({ startDate: '2026-10-05', amounts: [{ fromDate: '2026-10-05', amountCents: 9_990 }], nextDate: '2027-01-05' })
  ])
  renderScreen()
  const form = await moveTo('20')
  expect(form).toHaveTextContent('começa a cobrar em 20 de janeiro de 2027.')
  fireEvent.change(within(form).getByLabelText('Primeira cobrança'), { target: { value: '2026-12-20' } })
  expect(form).toHaveTextContent('Dezembro fica com duas cobranças: a de 5 de dezembro, da antiga, e a de 20 de dezembro, da nova.')
})

test('cobrar o mês agora numa conta que lança sozinha: entra já paga', async () => {
  api.recurrences.list.mockResolvedValue([{ ...day25, auto: true }])
  renderScreen()
  const form = await moveTo('5')
  expect(within(form).getByRole('radio', { name: /^Cobrar dezembro também/ })).toHaveTextContent('R$ 99,90 entra agora com a data de 5 de dezembro, já paga.')
  expect(form).toHaveTextContent('começa com a cobrança de 5 de dezembro, que entra agora já paga.')
})

test('o primeiro dia do mês vai como ordinal ("1º de março"), no app inteiro', () => {
  expect(dateWords('2027-03-01', '2026-12-08')).toBe('1º de março de 2027')
  expect(dateWords('2026-12-01', '2026-12-08')).toBe('1º de dezembro')
  expect(dateWords('2026-12-02', '2026-12-08')).toBe('2 de dezembro')
  expect(dayLabel('2026-12-01', new Date(2026, 11, 8, 12))).toBe('ter., 1º de dezembro')
  expect(rangeLabel({ from: '2026-12-01', to: '2026-12-07' })).toBe('1º a 7 de dezembro')
  expect(longDate('2026-12-01')).toBe('terça-feira, 1º de dezembro de 2026')
})

// ---- transferências que se repetem ----

const corrente = { id: 4, name: 'Corrente', type: 'corrente', initialBalanceCents: 0, archived: false, balanceCents: 50_000 }

test('nova conta fixa de transferência: de uma conta para outra (só contas), sem categoria, automática ou à espera', async () => {
  api.accounts.list.mockResolvedValue([...accounts, corrente])
  renderScreen()
  const drawer = await openNew()
  await userEvent.click(within(drawer).getByRole('radio', { name: 'Transferência' }))
  expect(within(drawer).queryByRole('button', { name: /^Categoria/ })).toBeNull()
  await userEvent.type(within(drawer).getByLabelText('Valor'), '300,00')
  await userEvent.type(within(drawer).getByLabelText('Descrição'), 'Guardar para a reserva')
  await userEvent.click(within(drawer).getByRole('button', { name: /^De qual conta/ }))
  const from = within(drawer).getAllByRole('option').map((o) => o.textContent).join('|')
  expect(from).not.toContain('Roxinho')
  await userEvent.click(within(drawer).getByRole('option', { name: /Nubank/ }))
  await pick(drawer, /^Para a conta/, /Corrente/)
  await userEvent.type(within(drawer).getByLabelText('Dia da cobrança'), '10')
  expect(within(drawer).getByRole('switch', { name: 'Lançar automaticamente' })).toBeInTheDocument()
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  expect(api.recurrences.create).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'transferencia', accountId: 1, destAccountId: 4, cardId: null, categoryId: null, description: 'Guardar para a reserva',
      amountCents: 30_000, auto: false, unit: 'mes', every: 1, startDate: '2026-12-10'
    })
  )
})

test('transferência na lista: em "Entradas e transferências", com as duas contas e como entra; fora do total das contas fixas', async () => {
  api.accounts.list.mockResolvedValue([...accounts, corrente])
  const reserva = bill({
    id: 8, kind: 'transferencia', accountId: 1, destAccountId: 4, categoryId: null, description: 'Guardar', auto: true,
    currentAmountCents: 30_000, monthCents: 30_000, nextDate: '2027-01-10', startDate: '2026-11-10'
  })
  api.recurrences.list.mockResolvedValue([internet, reserva])
  renderScreen()
  const section = (await screen.findByRole('heading', { name: 'Entradas e transferências' })).closest('section') as HTMLElement
  const row = within(section).getByRole('button', { name: 'Guardar' }).closest('li') as HTMLElement
  expect(row).toHaveTextContent('Nubank → Corrente')
  expect(row).toHaveTextContent('automática')
  const summary = await screen.findByRole('region', { name: 'Neste mês' })
  // O total do mês é só o da Internet (99,90); a transferência de 300,00 não é custo.
  expect(summary).toHaveTextContent(/Neste mês · dezembroR\$\s99,90/)
  expect(summary).not.toHaveTextContent('399,90')
})

test('salário no 5º dia útil: a primeira cobrança é a primeira pela regra e o pedido leva a regra', async () => {
  renderScreen()
  const drawer = await openNew()
  await userEvent.click(within(drawer).getByRole('radio', { name: 'Receita' }))
  await userEvent.type(within(drawer).getByLabelText('Valor'), '5.000,00')
  await userEvent.type(within(drawer).getByLabelText('Descrição'), 'Salário')
  await pick(drawer, /^Onde/, /Nubank/)
  await userEvent.click(within(drawer).getByRole('radio', { name: 'Num dia útil' }))
  expect(within(drawer).queryByLabelText('Dia da cobrança')).toBeNull()
  // Hoje é 08/12/2026: o 5º dia útil de dezembro (07/12) já passou; o de janeiro é 08/01 (01/01 é feriado).
  expect(drawer).toHaveTextContent('Primeira cobrança em 8 de janeiro de 2027')
  await userEvent.selectOptions(within(drawer).getByLabelText('Dia útil'), 'último dia útil')
  expect(drawer).toHaveTextContent('Primeira cobrança em 30 de dezembro')
  await userEvent.selectOptions(within(drawer).getByLabelText('Dia útil'), '5º dia útil')
  expect(drawer).toHaveTextContent('Primeira cobrança em 8 de janeiro de 2027')
  await pick(drawer, /^Categoria/, /Salário/)
  await userEvent.click(within(drawer).getByRole('button', { name: 'Criar conta fixa' }))
  expect(api.recurrences.create).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'receita', unit: 'mes', every: 1, startDate: '2027-01-08', businessDay: 5 })
  )
})
