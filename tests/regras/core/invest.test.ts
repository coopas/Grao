import { expect, test } from 'vitest'
import { freeAfterContribution, gainBp, monthsFrom, parseAnnual, requestId, shareBp, shortDate } from '@core/invest'
import type { MonthSummary } from '@shared/invest'

test('a parte de um todo, para o mais perto, sem base dá nulo', () => {
  expect(shareBp(1, 3)).toBe(3333)
  expect(shareBp(2, 3)).toBe(6667)
  expect(shareBp(-2, 3)).toBe(-6667)
  expect(shareBp(5, 0)).toBeNull()
  expect(gainBp({ grossCents: 101_000, principalCents: 100_000 })).toBe(100)
  expect(gainBp({ grossCents: 101_000, principalCents: null })).toBeNull()
})

const month = (patch: Partial<MonthSummary>): MonthSummary =>
  ({
    freeTodayCents: 100_000,
    cash: [{ accountId: 1, name: 'Conta', balanceCents: 200_000 }],
    contributions: [{ accountId: 9, remainingCents: 20_000 }],
    ...patch
  }) as unknown as MonthSummary

test('o aporte planejado não desconta de novo do livre; o que passa dele, sim', () => {
  expect(freeAfterContribution(month({}), 9, 1, 20_000)).toBe(100_000)
  expect(freeAfterContribution(month({}), 9, 1, 15_000)).toBe(100_000)
  expect(freeAfterContribution(month({}), 9, 1, 50_000)).toBe(70_000)
  // Outra caixinha, sem plano: sai tudo do livre.
  expect(freeAfterContribution(month({}), 8, 1, 50_000)).toBe(50_000)
  // Vindo de uma conta fora do dia a dia, o que faltava do plano volta a ser livre.
  expect(freeAfterContribution(month({}), 9, 5, 20_000)).toBe(120_000)
})

test('meses em sequência, taxa anual, data curta e identificador', () => {
  expect(monthsFrom('2026-11', 3)).toEqual(['2026-11', '2026-12', '2027-01'])
  expect(parseAnnual('13,65%')).toBe('13.65')
  expect(parseAnnual('14')).toBe('14')
  expect(parseAnnual('abc')).toBeNull()
  expect(parseAnnual('1.3.5')).toBeNull()
  expect(shortDate('2026-12-05', '2026-12-22')).toBe('05/12')
  expect(shortDate('2027-01-05', '2026-12-22')).toBe('05/01/2027')
  expect(requestId()).toMatch(/^[0-9a-f]{32}$/)
  expect(requestId()).not.toBe(requestId())
})
