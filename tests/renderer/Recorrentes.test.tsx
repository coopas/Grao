import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { CardSummary, GraoApi, RecurrenceSummary } from '../../src/shared/api'
import type { Recurrence } from '../../src/shared/types'

const api = vi.hoisted(() => ({
  accounts: { list: vi.fn() },
  cards: { list: vi.fn() },
  categories: { list: vi.fn() },
  transactions: { list: vi.fn() },
  recurrences: {
    list: vi.fn(), create: vi.fn(), update: vi.fn(), setPaused: vi.fn(), end: vi.fn(), changeAmount: vi.fn(), repair: vi.fn(),
    remove: vi.fn(), restore: vi.fn()
  }
}))
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = {}
})

import { dueText, relativeDay } from '../../src/renderer/dueText'
import {
  amountFloor, firstChargeOn, frequencyText, nextChargeText, STATE_LABEL
} from '../../src/renderer/features/recurrence-form/recurrenceText'
import { movePlan, moveStart } from '../../src/renderer/features/recurrence-form/movePlan'
import { repeatText } from '../../src/renderer/features/transaction-form/RepeatField'
import { queryClient } from '../../src/renderer/queries'
import { Recorrentes } from '../../src/renderer/screens/Recorrentes'
import { ToastProvider } from '../../src/renderer/ui/Toast'

const grao = (window as unknown as { grao: Partial<GraoApi> }).grao
grao.accounts = api.accounts as unknown as GraoApi['accounts']
grao.cards = api.cards as unknown as GraoApi['cards']
grao.categories = api.categories as unknown as GraoApi['categories']
grao.transactions = api.transactions as unknown as GraoApi['transactions']
grao.recurrences = api.recurrences as unknown as GraoApi['recurrences']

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
  api.categories.list.mockReset().mockResolvedValue(categories)
  api.transactions.list.mockReset().mockResolvedValue({ rows: [], total: 0 })
  for (const fn of Object.values(api.recurrences)) fn.mockReset()
  api.recurrences.list.mockResolvedValue([internet, streaming, academia, salario])
  api.recurrences.create.mockResolvedValue(ok(asRecurrence(internet)))
  api.recurrences.update.mockResolvedValue(ok(asRecurrence(internet)))
  api.recurrences.setPaused.mockResolvedValue(ok(asRecurrence(internet)))
  api.recurrences.end.mockResolvedValue(ok(asRecurrence(internet)))
  api.recurrences.changeAmount.mockResolvedValue(ok(asRecurrence(internet)))
  api.recurrences.repair.mockResolvedValue(ok(asRecurrence(internet)))
})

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
  expect(STATE_LABEL).toEqual({ ativa: 'Ativa', pausada: 'Pausada', encerrada: 'Encerrada' })
})

test('a próxima cobrança usa a mesma forma de dizer os dias que os vencimentos', () => {
  expect(relativeDay('2026-12-13', '2026-12-08')).toBe('em 5 dias')
  expect(nextChargeText('2026-12-13', '2026-12-08')).toBe('próxima em 5 dias · 13 de dezembro')
  expect(nextChargeText('2026-12-08', '2026-12-08')).toBe('próxima hoje · 8 de dezembro')
  expect(nextChargeText('2027-03-01', '2026-12-08')).toBe('próxima em 83 dias · 1 de março de 2027')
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
    bill({ state: 'pausada', attention: true, pausedReason: 'Esta recorrência precisa de atenção: a data de controle das cobranças está inválida ou depois de hoje.', generatedThrough: '2026-12-20' })
  ])
  renderScreen()
  const row = (await screen.findByRole('button', { name: 'Internet' })).closest('li') as HTMLElement
  expect(row).toHaveTextContent('Precisa de atenção')
  await userEvent.click(within(row).getByRole('button', { name: 'Internet' }))
  const drawer = await screen.findByRole('dialog', { name: 'Internet' })
  expect(drawer).toHaveTextContent(/relógio/)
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
  expect(modal).toHaveTextContent('A partir de 1 de março de 2027: R$ 109,90 (até lá, nada muda)')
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
  expect(modal).toHaveTextContent('Os lançamentos pagos ficam')
  await userEvent.click(await within(modal).findByRole('button', { name: /apagar 1 pendente/ }))
  expect(api.recurrences.remove).toHaveBeenCalledWith(1, true)
  await userEvent.click(await screen.findByRole('button', { name: 'Desfazer' }))
  await waitFor(() => expect(api.recurrences.restore).toHaveBeenCalledWith(removal))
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
    'Ao salvar, “Internet” é encerrada: nada mais é cobrado por ela depois de 7 de dezembro, e o que já foi lançado continua. Uma nova, com estes dados, começa a cobrar em 20 de dezembro.'
  )
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(api.recurrences.end).toHaveBeenCalledWith(1, '2026-12-07')
  expect(api.recurrences.create).toHaveBeenCalledWith(
    expect.objectContaining({
      description: 'Internet', amountCents: 9_990, accountId: 1, cardId: null, categoryId: 5, startDate: '2026-12-20', auto: false
    })
  )
  expect(api.recurrences.end.mock.invocationCallOrder[0]).toBeLessThan(api.recurrences.create.mock.invocationCallOrder[0])
  expect(await screen.findByText('“Internet” agora cobra a partir de 20 de dezembro')).toBeInTheDocument()
})

test('mudar o dia: se a nova falha depois de encerrar a antiga, diz como ficou e completa ao tentar de novo', async () => {
  api.recurrences.create.mockResolvedValueOnce({ ok: false, error: 'Não foi possível salvar.' })
  renderScreen()
  const drawer = await openBill('Internet')
  await userEvent.click(within(drawer).getByRole('button', { name: /Mudar o dia ou onde cobra/ }))
  const form = await screen.findByRole('dialog', { name: 'Mudar o dia ou onde cobra' })
  await userEvent.clear(within(form).getByLabelText('Dia da cobrança'))
  await userEvent.type(within(form).getByLabelText('Dia da cobrança'), '20')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  const alert = await within(form).findByRole('alert')
  expect(alert).toHaveTextContent('“Internet” já foi encerrada (nada mais é cobrado por ela depois de 7 de dezembro), mas a nova ainda não foi criada: Não foi possível salvar. Até criar a nova, nada é cobrado.')
  await userEvent.click(within(alert).getByRole('button', { name: 'Criar a nova agora' }))
  await waitFor(() => expect(api.recurrences.create).toHaveBeenCalledTimes(2))
  expect(api.recurrences.end).toHaveBeenCalledTimes(1)
  expect(await screen.findByText('“Internet” agora cobra a partir de 20 de dezembro')).toBeInTheDocument()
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
  expect(movePlan(internet, '2026-12-08')).toEqual({ charged: true, chargedToday: false, lastDate: '2026-12-07', floor: '2026-12-08' })
  // Dia 8 e a de hoje já entrou: a antiga fica com a de hoje e a nova só começa amanhã.
  const today = bill({ startDate: '2026-10-08', amounts: [{ fromDate: '2026-10-08', amountCents: 9_990 }] })
  expect(movePlan(today, '2026-12-08')).toEqual({ charged: true, chargedToday: true, lastDate: '2026-12-08', floor: '2026-12-09' })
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
    .toEqual({ start: '2027-01-25', earlier: null })
  // Dia 25 → dia 5, no dia 12/12, com 25/11 cobrada e 25/12 por vir: dezembro pode entrar agora (05/12) ou ficar sem.
  const twentyFive = { startDate: '2026-10-25', nextDate: '2026-12-25' }
  expect(moveStart(twentyFive, 5, '2026-12-12')).toEqual({ start: '2027-01-05', earlier: '2026-12-05' })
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
  expect(now).toHaveTextContent('Entra agora, com data de 5 de dezembro: R$ 99,90, pendente para você confirmar.')
  expect(within(form).getByRole('radio', { name: /^Começar em 5 de janeiro de 2027/ })).toHaveTextContent('Dezembro fica sem cobrança.')
  expect(form).toHaveTextContent('Uma nova, com estes dados, começa com a cobrança de 5 de dezembro, que entra agora.')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(api.recurrences.create).toHaveBeenCalledWith(expect.objectContaining({ startDate: '2026-12-05', amountCents: 9_990 }))
})

test('dia 25 → dia 5: escolhe começar em janeiro, e dezembro fica sem cobrança', async () => {
  api.recurrences.list.mockResolvedValue([day25])
  renderScreen()
  const form = await moveTo('5')
  await userEvent.click(within(form).getByRole('radio', { name: /^Começar em 5 de janeiro de 2027/ }))
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(api.recurrences.create).toHaveBeenCalledWith(expect.objectContaining({ startDate: '2027-01-05' }))
})

test('dia 13 → dia 25: o mês da próxima já recebe a nova, sem pergunta', async () => {
  renderScreen()
  const form = await moveTo('25')
  expect(within(form).queryByRole('radio', { name: /também/ })).toBeNull()
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(api.recurrences.create).toHaveBeenCalledWith(expect.objectContaining({ startDate: '2026-12-25' }))
})

const withStep = bill({
  amounts: [{ fromDate: '2026-10-13', amountCents: 9_990 }, { fromDate: '2027-02-16', amountCents: 10_990 }], endDate: '2027-06-30'
})

test('mudar o dia mantém a mudança de valor marcada e a data final', async () => {
  api.recurrences.list.mockResolvedValue([withStep])
  api.recurrences.create.mockResolvedValue(ok(asRecurrence(bill({ id: 9 }))))
  renderScreen()
  const form = await moveTo('20')
  expect(form).toHaveTextContent(
    'começa a cobrar em 20 de dezembro e mantém a mudança de valor marcada para 16 de fevereiro de 2027 (R$ 109,90) e termina, como a antiga, depois de 30 de junho de 2027.'
  )
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.recurrences.changeAmount).toHaveBeenCalledWith(9, '2027-02-16', 10_990))
  expect(api.recurrences.create).toHaveBeenCalledWith(expect.objectContaining({ endDate: '2027-06-30', amountCents: 9_990, startDate: '2026-12-20' }))
})

test('mudar o dia: a mudança de valor falha depois de criar a nova; tentar de novo só passa a mudança', async () => {
  api.recurrences.list.mockResolvedValue([withStep])
  api.recurrences.create.mockResolvedValue(ok(asRecurrence(bill({ id: 9 }))))
  api.recurrences.changeAmount.mockResolvedValueOnce({ ok: false, error: 'Falhou.' })
  renderScreen()
  const form = await moveTo('20')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  const alert = await within(form).findByRole('alert')
  expect(alert).toHaveTextContent(
    'A nova “Internet” já cobra a partir de 20 de dezembro, mas a mudança de valor marcada para 16 de fevereiro de 2027 (R$ 109,90) ainda não passou para ela: Falhou.'
  )
  await userEvent.click(within(alert).getByRole('button', { name: 'Passar a mudança de valor agora' }))
  await waitFor(() => expect(api.recurrences.changeAmount).toHaveBeenCalledTimes(2))
  expect(api.recurrences.end).toHaveBeenCalledTimes(1)
  expect(api.recurrences.create).toHaveBeenCalledTimes(1)
  expect(await screen.findByText('“Internet” agora cobra a partir de 20 de dezembro')).toBeInTheDocument()
})

test('mudar o dia: se encerrar a antiga falha, nada muda e a nova não é criada', async () => {
  api.recurrences.end.mockResolvedValueOnce({ ok: false, error: 'Não deu para encerrar.' })
  renderScreen()
  const form = await moveTo('20')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  expect(await screen.findByText('Não deu para encerrar.')).toBeInTheDocument()
  expect(api.recurrences.create).not.toHaveBeenCalled()
  expect(within(form).queryByRole('alert')).toBeNull()
})

test('mudar o dia: fechar a gaveta com a nova por criar deixa um aviso que completa (uma vez só)', async () => {
  api.recurrences.create.mockResolvedValueOnce({ ok: false, error: 'Não foi possível salvar.' })
  renderScreen()
  const form = await moveTo('20')
  await userEvent.click(within(form).getByRole('button', { name: 'Salvar' }))
  await within(form).findByRole('alert')
  await userEvent.click(within(form).getByRole('button', { name: 'Cancelar' }))
  expect(await screen.findByText('“Internet” foi encerrada e a nova não foi criada')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Criar a nova' }))
  expect(await screen.findByText('“Internet” agora cobra a partir de 20 de dezembro')).toBeInTheDocument()
  expect(api.recurrences.create).toHaveBeenCalledTimes(2)
  expect(api.recurrences.end).toHaveBeenCalledTimes(1)
})
