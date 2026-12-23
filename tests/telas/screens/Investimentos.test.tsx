import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import type { InvestDetail, InvestOverview, MonthSummary, Occurrence, Position, Simulation } from '@shared/invest'

vi.setConfig({ testTimeout: 30_000 })

const api = vi.hoisted(() => {
  const fn = () => vi.fn()
  return {
    accounts: { list: fn() },
    settings: { get: fn(), set: fn() },
    investments: {
      overview: fn(), detail: fn(), curve: fn(), previewLink: fn(), link: fn(), edit: fn(), toManual: fn(), unlink: fn(), setClosed: fn(),
      contribute: fn(), simulate: fn(), redeem: fn(), settle: fn(), reconcile: fn(), revert: fn(), check: fn(), changeRate: fn(),
      simulateGoal: fn(), alerts: fn(), dismissAlert: fn()
    },
    contributions: { list: fn(), save: fn(), setMonth: fn(), postpone: fn(), remove: fn() },
    month: { summary: fn(), simulatePurchase: fn() },
    rates: { status: fn(), list: fn(), refresh: fn() }
  }
})
vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = api
})

import { MyMonth } from '../../../src/renderer/features/home/MyMonth'
import { closeInvestment, openInvestment } from '../../../src/renderer/nav'
import { queryClient } from '../../../src/renderer/queries'
import { Investimentos } from '../../../src/renderer/screens/Investimentos'
import { ToastProvider } from '../../../src/renderer/ui/Toast'

const ok = <T,>(value: T) => ({ ok: true as const, value })
const conta = { id: 1, name: 'Conta', type: 'corrente', initialBalanceCents: 0, archived: false, balanceCents: 200_000 }

const cdb: Position = {
  accountId: 9, mode: 'cdi', product: 'cdb', institution: 'Banco Um', objective: 'Reserva', liquidity: 'diaria', settleDays: 0, partial: true,
  cdiBp: 11_000, graceDays: null, maturity: null, cutDate: '2026-01-05', state: 'ativa', taxRule: 'pf-rf', version: 4, name: 'Reserva', bank: null,
  archived: false, saved: true, reserve: true, principalCents: 100_000, bookCents: 100_000, grossCents: 104_000, netCents: 103_200, netReason: null,
  iofCents: 0, irCents: 800, availableCents: 103_200, blockedCents: 0, inTransitCents: 0, inTransitOn: null, toReconcile: false, valueKind: 'estimado',
  positionDate: '2026-12-11', lastRateDate: '2026-12-10', missingDates: [], status: 'em-dia', monthYieldCents: 350, versusCdiCents: 364,
  goalCents: null, goalDate: null, goalArt: null, goalPercent: null, goalBasis: null, unlinkedCents: 0, lastCheck: null, lots: []
}
const manual: Position = {
  ...cdb, accountId: 8, mode: 'manual', product: 'manual', institution: 'Banco Dois', objective: 'Viagem', cdiBp: null, name: 'Viagem', principalCents: null,
  bookCents: 50_000, grossCents: 50_000, netCents: 50_000, iofCents: null, irCents: null, availableCents: 50_000, valueKind: 'conferido', status: 'manual',
  versusCdiCents: null, monthYieldCents: 0, reserve: false
}
function overview(patch: Partial<InvestOverview> = {}): InvestOverview {
  return {
    date: '2026-12-11', positions: [cdb, manual], closed: [], loose: [], plans: [],
    totals: {
      principalCents: 100_000, grossCents: 154_000, netCents: 153_200, withoutNetCents: 0, withoutNetCount: 0, availableCents: 153_200, blockedCents: 0,
      inTransitCents: 0, inTransitOn: null, monthYieldCents: 350, incomplete: false
    },
    reserve: { accessibleCents: 103_200, unknownCount: 0, monthlyCents: 50_000, monthlySource: 'informado', tenths: 20 },
    rates: {
      series: 4389, unit: '% a.a.', source: 'BCB', calendarVersion: '1', needed: true, firstNeeded: '2026-01-05', lastRateDate: '2026-12-10', lastRatePct: '13.65',
      fetchedAt: null, missingDates: []
    },
    ...patch
  } as InvestOverview
}
function detail(patch: Partial<InvestDetail> = {}): InvestDetail {
  return { position: cdb, plan: null, schedule: [], events: [], eventsTotal: 0, checks: [], unlinked: [], ...patch } as InvestDetail
}
const sim: Simulation = {
  accountId: 9, date: '2026-12-11', want: 'total',
  lots: [{ lotId: 1, acquiredOn: '2026-12-01', ageDays: 10, costCents: 100_000, bookCents: 100_000, grossCents: 101_000, iofCents: 660, irCents: 77, netCents: 100_263, whole: true }],
  grossCents: 101_000, costCents: 100_000, bookCents: 100_000, gainCents: 1_000, iofCents: 660, irCents: 77, netCents: 100_263, creditOn: '2026-12-11',
  remainingGrossCents: 0, remainingPrincipalCents: 0, complete: true, gaps: [], assumedRate: false, order: 'mais-antigos',
  later: { date: '2026-12-31', netCents: 101_500 }
} as unknown as Simulation
const mes: MonthSummary = {
  month: '2026-12', until: '2026-12-31', cashSettledCents: 200_000, cash: [{ accountId: 1, name: 'Conta', balanceCents: 200_000 }],
  billsTotalCents: 80_000, billsPendingCents: 30_000, bills: [{ date: '2026-12-15', description: 'Internet', amountCents: 30_000, paid: false, overdue: false }],
  plannedContributionCents: 50_000, confirmedContributionCents: 30_000, remainingContributionCents: 20_000,
  contributions: [{ accountId: 9, name: 'Reserva', month: '2026-12', date: '2026-12-15', targetCents: 50_000, confirmedCents: 30_000, remainingCents: 20_000, state: 'parcial', sourceAccountId: 1 }],
  marginCents: 0, freeTodayCents: 150_000, expectedIncomeCents: 0, monthEndCents: 150_000, nextMonthBillsCents: 0, inTransitCents: 0, status: 'parcial'
} as unknown as MonthSummary

function show(ui = <Investimentos />) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 11, 12))
  queryClient.clear()
  closeInvestment()
  for (const group of Object.values(api)) for (const f of Object.values(group)) f.mockReset().mockResolvedValue({ ok: false, error: 'sem resposta no teste' })
  api.accounts.list.mockResolvedValue([conta, { ...conta, id: 9, name: 'Reserva', type: 'investimento' }, { ...conta, id: 8, name: 'Viagem', type: 'poupanca' }])
  api.settings.get.mockResolvedValue(null)
  api.settings.set.mockResolvedValue(undefined)
  api.investments.alerts.mockResolvedValue(ok([]))
  api.investments.overview.mockResolvedValue(ok(overview()))
  api.investments.detail.mockResolvedValue(ok(detail()))
  api.month.summary.mockResolvedValue(ok(mes))
})
afterEach(() => {
  vi.useRealTimers()
})

const card = async (name: string) => (await screen.findByRole('button', { name })).closest('li') as HTMLElement

test('sem caixinhas: o vazio explica e oferece criar', async () => {
  api.investments.overview.mockResolvedValue(ok(overview({ positions: [] })))
  show()
  expect(await screen.findByText('Nenhuma caixinha ainda')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Nova caixinha' }))
  expect(await screen.findByRole('dialog', { name: 'Nova caixinha' })).toBeInTheDocument()
})

test('a lista: totais, cada caixinha com o valor, o contrato e a situação', async () => {
  show()
  const reserva = await card('Reserva')
  expect(within(reserva).getByText('R$ 1.032,00')).toBeInTheDocument()
  expect(within(reserva).getByText('líquido estimado')).toBeInTheDocument()
  expect(within(reserva).getByText('Banco Um · CDB · 110% do CDI')).toBeInTheDocument()
  expect(within(reserva).getByText('Em dia · CDI até 10/12')).toBeInTheDocument()
  expect(within(await card('Viagem')).getByText('saldo conferido')).toBeInTheDocument()
  expect(screen.getByText('Guardado, líquido estimado').nextSibling).toHaveTextContent('R$ 1.532,00')
  expect(screen.getByText('2 meses')).toBeInTheDocument()
  // Percentuais: o rendimento sobre o aplicado e a parte do total.
  await userEvent.click(screen.getByRole('radio', { name: 'Percentuais' }))
  expect(within(reserva).getByText('+4%')).toBeInTheDocument()
})

test('o que não se sabe é dito, nunca vira zero', async () => {
  const p = { ...cdb, netCents: null, irCents: null, iofCents: null, availableCents: null, netReason: 'falta-data' as const }
  api.investments.overview.mockResolvedValue(ok(overview({ positions: [p], totals: { ...overview().totals, netCents: 0, withoutNetCents: 104_000, withoutNetCount: 1 } })))
  api.investments.detail.mockResolvedValue(ok(detail({ position: p })))
  show()
  const reserva = await card('Reserva')
  expect(within(reserva).getByText('R$ 1.040,00')).toBeInTheDocument()
  expect(within(reserva).getByText('bruto estimado, sem descontar imposto')).toBeInTheDocument()
  expect(screen.getByText(/bruto em 1 caixinha sem estimativa de imposto/)).toBeInTheDocument()
  await userEvent.click(within(reserva).getByRole('button', { name: 'Reserva' }))
  expect(await screen.findByText('Falta a data de aplicação para estimar o imposto.')).toBeInTheDocument()
  expect(screen.getAllByText('sem estimativa').length).toBeGreaterThanOrEqual(3)
})

test('ocultar valores esconde os números e guarda a escolha; o leitor de tela ouve "valor oculto"', async () => {
  show()
  const reserva = await card('Reserva')
  await userEvent.click(screen.getByRole('button', { name: 'Ocultar valores' }))
  expect(within(reserva).queryByText('R$ 1.032,00')).toBeNull()
  expect(within(reserva).getByText('valor oculto')).toBeInTheDocument()
  expect(api.settings.set).toHaveBeenCalledWith('ocultarValores', 'sim')
  expect(screen.getByRole('button', { name: 'Mostrar valores' })).toBeInTheDocument()
})

test('atualizar o CDI sem rede conta até quando vai o cálculo', async () => {
  api.rates.refresh.mockResolvedValue({ state: 'sem-rede', added: 0, revised: 0 })
  show()
  expect(await screen.findByText(/CDI de 10\/12: 13,65% ao ano/)).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Atualizar agora' }))
  expect(await screen.findByText('Sem conexão · cálculo até 10/12')).toBeInTheDocument()
})

test('aporte já feito: grava com a origem, a versão e o identificador, e mostra o livre depois', async () => {
  api.investments.contribute.mockResolvedValue(ok({ event: { amountCents: 50_000 }, transactions: [], position: cdb, repeated: false }))
  show()
  await userEvent.click(within(await card('Reserva')).getByRole('button', { name: 'Aporte' }))
  const drawer = await screen.findByRole('dialog', { name: 'Registrar aporte' })
  await userEvent.type(within(drawer).getByLabelText('Valor'), '500,00')
  // R$ 200 já estavam reservados: só R$ 300 saem do livre.
  expect(await within(drawer).findByText('Livre para gastar depois deste aporte: R$ 1.200,00.')).toBeInTheDocument()
  await userEvent.click(within(drawer).getByRole('button', { name: 'Registrar aporte' }))
  await waitFor(() => expect(api.investments.contribute).toHaveBeenCalledTimes(1))
  expect(api.investments.contribute).toHaveBeenCalledWith({
    accountId: 9, sourceAccountId: 1, amountCents: 50_000, date: '2026-12-11', allowNegative: false, requestId: expect.stringMatching(/^[0-9a-f]{32}$/), expectedVersion: 4
  })
})

test('"Quero lembrar depois" só mexe no plano: nenhum aporte é gravado', async () => {
  api.contributions.save.mockResolvedValue(ok({}))
  show()
  await userEvent.click(within(await card('Reserva')).getByRole('button', { name: 'Aporte' }))
  const drawer = await screen.findByRole('dialog', { name: 'Registrar aporte' })
  await userEvent.click(within(drawer).getByRole('radio', { name: 'Quero lembrar depois' }))
  await userEvent.type(within(drawer).getByLabelText('Valor'), '100,00')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Deixar pendente' }))
  await waitFor(() => expect(api.contributions.save).toHaveBeenCalledTimes(1))
  expect(api.contributions.save).toHaveBeenCalledWith({
    accountId: 9, sourceAccountId: 1, day: 11, policy: 'antes', steps: [{ fromMonth: '2026-12', amountCents: 10_000 }, { fromMonth: '2027-01', amountCents: 0 }]
  })
  expect(api.investments.contribute).not.toHaveBeenCalled()
})

test('uma conta que ficaria negativa pede confirmação', async () => {
  show()
  await userEvent.click(within(await card('Reserva')).getByRole('button', { name: 'Aporte' }))
  const drawer = await screen.findByRole('dialog', { name: 'Registrar aporte' })
  await userEvent.type(within(drawer).getByLabelText('Valor'), '2.500,00')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Registrar aporte' }))
  expect(within(drawer).getByText(/Confirme que a conta pode ficar negativa/)).toBeInTheDocument()
  expect(api.investments.contribute).not.toHaveBeenCalled()
})

test('resgate: a simulação separa bruto, IOF, imposto e líquido; registrar usa o que foi simulado', async () => {
  api.investments.simulate.mockResolvedValue(ok(sim))
  api.investments.redeem.mockResolvedValue(ok({ event: { state: 'confirmado', amountCents: 100_263 }, transactions: [], position: cdb, repeated: false }))
  show()
  await userEvent.click(within(await card('Reserva')).getByRole('button', { name: 'Resgate' }))
  const drawer = await screen.findByRole('dialog', { name: 'Resgate de Reserva' })
  expect(await within(drawer).findByText('− R$ 6,60')).toBeInTheDocument()
  expect(within(drawer).getByText('Cai na conta em 11/12').nextSibling).toHaveTextContent('R$ 1.002,63')
  expect(within(drawer).getByText(/Esperando até 31\/12/)).toBeInTheDocument()
  expect(api.investments.redeem).not.toHaveBeenCalled()
  await userEvent.click(within(drawer).getByRole('button', { name: 'Registrar este resgate' }))
  await userEvent.click(within(drawer).getByRole('button', { name: 'Registrar resgate' }))
  await waitFor(() => expect(api.investments.redeem).toHaveBeenCalledTimes(1))
  expect(api.investments.redeem).toHaveBeenCalledWith({
    accountId: 9, destAccountId: 1, requestId: expect.any(String), expectedVersion: 4, date: '2026-12-11', want: 'total', settledOn: '2026-12-11'
  })
})

test('uma simulação sem o imposto diz que está incompleta', async () => {
  api.investments.simulate.mockResolvedValue(ok({ ...sim, iofCents: null, irCents: null, netCents: null, complete: false, gaps: ['falta-data'], later: null }))
  show()
  await userEvent.click(within(await card('Reserva')).getByRole('button', { name: 'Resgate' }))
  expect(await screen.findByText(/Simulação incompleta: falta a data de aplicação/)).toBeInTheDocument()
  expect(screen.getAllByText('não dá para estimar')).toHaveLength(3)
})

test('conferir com o banco compara antes e só depois guarda', async () => {
  api.investments.check.mockResolvedValue(ok({ expectedCents: 104_000, differenceCents: 7, partial: false, review: true, snapshot: null, position: cdb }))
  openInvestment(9, 'conferir')
  show()
  const drawer = await screen.findByRole('dialog', { name: 'Conferir Reserva com o banco' })
  await userEvent.type(within(drawer).getByLabelText('Saldo no extrato'), '1.040,07')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Comparar' }))
  expect(await within(drawer).findByText('Seu extrato mostra R$ 0,07 a mais.')).toBeInTheDocument()
  expect(api.investments.check).toHaveBeenLastCalledWith({ accountId: 9, date: '2026-12-11', basis: 'bruto', valueCents: 104_007, dry: true })
  await userEvent.click(within(drawer).getByRole('button', { name: 'Guardar conferência' }))
  await waitFor(() => expect(api.investments.check).toHaveBeenLastCalledWith({ accountId: 9, date: '2026-12-11', basis: 'bruto', valueCents: 104_007, reason: '' }))
})

test('vincular uma conta: a prévia aparece antes de gravar', async () => {
  api.accounts.list.mockResolvedValue([conta, { ...conta, id: 5, name: 'Guardado', type: 'poupanca', balanceCents: 100_000 }])
  api.investments.overview.mockResolvedValue(ok(overview({ loose: [{ accountId: 5, name: 'Guardado', balanceCents: 100_000 }] as InvestOverview['loose'] })))
  api.investments.previewLink.mockResolvedValue(
    ok({ bookBeforeCents: 100_000, bookAfterCents: 100_000, everydayBeforeCents: 200_000, everydayAfterCents: 200_000, recognizedCents: 0, position: { ...cdb, accountId: 5, name: 'Guardado' } })
  )
  api.investments.link.mockResolvedValue(ok({ ...cdb, accountId: 5, name: 'Guardado' }))
  show()
  await userEvent.click(await screen.findByRole('button', { name: 'Vincular' }))
  const drawer = await screen.findByRole('dialog', { name: 'Vincular conta' })
  await userEvent.clear(within(drawer).getByLabelText('Percentual do CDI contratado'))
  await userEvent.type(within(drawer).getByLabelText('Percentual do CDI contratado'), '102,5')
  await userEvent.click(within(drawer).getByRole('radio', { name: 'Só o saldo' }))
  await userEvent.type(within(drawer).getByLabelText('Saldo no extrato'), '1.040,00')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Ver prévia' }))
  expect(await within(drawer).findByText('Contas do dia a dia')).toBeInTheDocument()
  expect(api.investments.link).not.toHaveBeenCalled()
  await userEvent.click(within(drawer).getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(api.investments.link).toHaveBeenCalledTimes(1))
  expect(api.investments.link.mock.calls[0][0]).toMatchObject({
    accountId: 5, saved: true, profile: { product: 'cdb', cdiBp: 10_250, liquidity: 'diaria' }, verified: { date: '2026-12-11', basis: 'bruto', valueCents: 104_000 }
  })
})

test('no detalhe, reverter explica o que muda e manda a versão; o gráfico só é pedido ao abrir', async () => {
  const event = { id: 77, accountId: 9, kind: 'aporte', state: 'confirmado', requestedOn: '2026-12-01', settledOn: '2026-12-01', amountCents: 50_000, iofCents: null, irCents: null, note: '', reason: '' }
  api.investments.detail.mockResolvedValue(ok(detail({ events: [event] as unknown as InvestDetail['events'], eventsTotal: 1 })))
  api.investments.revert.mockResolvedValue(ok({ event, transactions: [], position: cdb, repeated: false }))
  api.investments.curve.mockResolvedValue(
    ok({ points: [{ date: '2026-12-01', principalCents: 100_000, grossCents: 100_000 }, { date: '2026-12-10', principalCents: 100_000, grossCents: 104_000 }], flows: [], partial: false })
  )
  openInvestment(9)
  show()
  expect(await screen.findByRole('heading', { name: 'Reserva', level: 1 })).toBeInTheDocument()
  expect(api.investments.curve).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Ver gráfico' }))
  expect(await screen.findByRole('slider', { name: 'Principal e bruto no tempo' })).toHaveAttribute('aria-valuetext', expect.stringMatching(/^10\/12: bruto R\$\s1\.040,00, principal R\$\s1\.000,00$/))
  await userEvent.click(screen.getByRole('button', { name: /^Reverter aporte de R\$\s500,00$/ }))
  const modal = await screen.findByRole('dialog', { name: 'Reverter o movimento?' })
  await userEvent.click(within(modal).getByRole('button', { name: 'Reverter' }))
  await waitFor(() => expect(api.investments.revert).toHaveBeenCalledWith(77, '', 4))
})

test('Meu mês: o que foi guardado fora do plano não conta como parte dele', async () => {
  api.month.summary.mockResolvedValue(ok({ ...mes, confirmedContributionCents: 270_000 }))
  show(<MyMonth />)
  const line = await screen.findByText(/guardados · faltam/)
  expect(line).toHaveTextContent('R$ 300,00 de R$ 500,00 guardados · faltam R$ 200,00. Fora do plano, você guardou mais R$ 2.400,00.')
})

test('Meu mês: três números, o que falta do aporte e "Rever aporte" quando falta dinheiro', async () => {
  const view = show(<MyMonth />)
  expect(await screen.findByRole('button', { name: /Contas do mês/ })).toHaveTextContent('R$ 800,00')
  expect(screen.getByRole('button', { name: /Para a caixinha/ })).toHaveTextContent('R$ 500,00')
  const free = screen.getByRole('button', { name: /Livre para gastar/ })
  expect(free).toHaveTextContent('R$ 1.500,00')
  expect(screen.getByText(/guardados · faltam/)).toBeInTheDocument()
  await userEvent.click(free)
  expect(screen.getByText('Contas a pagar até 31/12').nextSibling).toHaveTextContent('− R$ 300,00')
  expect(screen.queryByRole('button', { name: 'Rever aporte' })).toBeNull()
  view.unmount()

  queryClient.clear()
  api.month.summary.mockResolvedValue(ok({ ...mes, freeTodayCents: -12_000 }))
  show(<MyMonth />)
  expect(await screen.findByRole('button', { name: /^Faltam/ })).toHaveTextContent('R$ 120,00')
  await userEvent.click(screen.getByRole('button', { name: 'Rever aporte' }))
  const drawer = await screen.findByRole('dialog', { name: 'Rever aporte' })
  api.contributions.postpone.mockResolvedValue(ok({} as Occurrence))
  await userEvent.click(within(drawer).getByRole('button', { name: /^Adiar R\$\s200,00$/ }))
  await waitFor(() => expect(api.contributions.postpone).toHaveBeenCalledWith(9, '2026-12'))
})
