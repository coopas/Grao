import { expect, test } from 'vitest'
import { bankHolidays, businessDayOf, easter, firstOnRule, isBusinessDay, ruleWords, validRule } from '../../../src/core/businessDays'

// Os mesmos vetores de `src-tauri/crates/grao-data/src/core/business_days/tests.rs`.

test('Páscoa por Meeus/Butcher', () => {
  const cases: [number, string][] = [
    [2000, '2000-04-23'], [2019, '2019-04-21'], [2024, '2024-03-31'], [2025, '2025-04-20'], [2026, '2026-04-05'],
    [2027, '2027-03-28'], [2038, '2038-04-25']
  ]
  for (const [year, want] of cases) expect(easter(year)).toBe(want)
})

test('feriados bancários de 2026; 20 de novembro só a partir de 2024', () => {
  expect(bankHolidays(2026)).toEqual([
    '2026-01-01', '2026-02-16', '2026-02-17', '2026-04-03', '2026-04-21', '2026-05-01', '2026-06-04',
    '2026-09-07', '2026-10-12', '2026-11-02', '2026-11-15', '2026-11-20', '2026-12-25', '2026-12-31'
  ])
  expect(bankHolidays(2023)).not.toContain('2023-11-20')
  expect(bankHolidays(2024)).toContain('2024-11-20')
})

test('dias úteis', () => {
  const cases: [string, boolean][] = [
    ['2026-01-01', false], ['2026-01-02', true], ['2026-01-03', false], ['2026-01-04', false], ['2026-02-17', false],
    ['2026-02-18', true], ['2026-04-03', false], ['2026-06-04', false], ['2026-12-31', false], ['2023-11-20', true]
  ]
  for (const [date, want] of cases) expect([date, isBusinessDay(date)]).toEqual([date, want])
})

test('N-ésimo e último dia útil', () => {
  const cases: [string, number, string][] = [
    ['2026-01', 5, '2026-01-08'], ['2026-02', 5, '2026-02-06'], ['2026-02', 12, '2026-02-19'], ['2026-02', 20, '2026-02-27'],
    ['2026-03', 5, '2026-03-06'], ['2026-05', -1, '2026-05-29'], ['2026-10', -1, '2026-10-30'], ['2026-11', 1, '2026-11-03'],
    ['2026-11', -1, '2026-11-30'], ['2026-12', -1, '2026-12-30']
  ]
  for (const [month, n, want] of cases) expect([month, n, businessDayOf(month, n)]).toEqual([month, n, want])
  expect(validRule(-1) && validRule(1) && validRule(20)).toBe(true)
  expect(validRule(0) || validRule(21) || validRule(-2) || validRule(1.5)).toBe(false)
})

test('a primeira cobrança pela regra e as palavras', () => {
  expect(firstOnRule('2026-01-20', 1, 5)).toBe('2026-02-06')
  expect(firstOnRule('2026-01-02', 1, -1)).toBe('2026-01-30')
  expect(firstOnRule('2026-01-08', 1, 5)).toBe('2026-01-08')
  expect(firstOnRule('2026-01-20', 3, 5)).toBe('2026-04-08')
  expect(ruleWords(5)).toBe('5º dia útil')
  expect(ruleWords(-1)).toBe('último dia útil')
})
