import { expect, test } from 'vitest'
import { addMonths, isISODate, monthKey, periodRange, todayLocal, yesterdayLocal } from '@shared/dates'

test('o fuso dos testes é America/Sao_Paulo', () => {
  expect(process.env.TZ).toBe('America/Sao_Paulo')
  expect(new Date(2026, 11, 7, 12).getTimezoneOffset()).toBe(180)
})
test('todayLocal usa a data local perto da meia-noite', () => {
  expect(todayLocal(new Date(2026, 11, 7, 23, 30))).toBe('2026-12-07')
  expect(todayLocal(new Date(2027, 0, 1, 0, 5))).toBe('2027-01-01')
})
test('isISODate', () => {
  expect(isISODate('2028-02-29')).toBe(true)
  expect(isISODate('2026-02-30')).toBe(false)
  expect(isISODate('07/12/2026')).toBe(false)
})
test('addMonths prende ao último dia', () => {
  expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
  expect(addMonths('2026-12-15', 1)).toBe('2027-01-15')
  expect(addMonths('2026-03-31', -1)).toBe('2026-02-28')
})
test('periodRange', () => {
  expect(periodRange('dia', '2026-12-07')).toEqual({ from: '2026-12-07', to: '2026-12-07' })
  expect(periodRange('semana', '2026-12-09')).toEqual({ from: '2026-12-06', to: '2026-12-12' })
  expect(periodRange('mes', '2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' })
})
test('monthKey', () => {
  expect(monthKey('2026-12-07')).toBe('2026-12')
})

test('yesterdayLocal volta um dia local, virando mês e ano', () => {
  expect(yesterdayLocal(new Date(2026, 11, 7, 0, 5))).toBe('2026-12-06')
  expect(yesterdayLocal(new Date(2026, 2, 1, 23, 50))).toBe('2026-02-28')
  expect(yesterdayLocal(new Date(2027, 0, 1, 0, 0))).toBe('2026-12-31')
})
