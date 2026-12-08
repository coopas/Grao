import { describe, expect, test } from 'vitest'
import { planInstallments, splitInstallments } from '@core/installments'
import { INSTALLMENTS_MAX } from '@shared/limits'

test('limite de parcelas', () => expect(INSTALLMENTS_MAX).toBe(24))
test('100,00 em 3 = 33,34 + 33,33 + 33,33', () => expect(splitInstallments(10000, 3)).toEqual([3334, 3333, 3333]))
test('centavos que sobram ficam na primeira', () => expect(splitInstallments(10001, 3)).toEqual([3335, 3333, 3333]))
test('menos centavos que parcelas é recusado', () => expect(splitInstallments(2, 3)).toBeNull())
test('contagem inválida é recusada', () => {
  expect(splitInstallments(100, 0)).toBeNull(); expect(splitInstallments(100, -1)).toBeNull(); expect(splitInstallments(100, 1.5)).toBeNull()
})

describe('divisão para N de 1 a 24', () => {
  const counts = Array.from({ length: 24 }, (_, i) => i + 1)
  for (const total of [1, 99, 100, 10000, 99999, 123457]) {
    test.each(counts)(`${total} centavos em %i`, (n) => {
      const parts = splitInstallments(total, n)
      if (total < n) { expect(parts).toBeNull(); return }
      expect(parts).toHaveLength(n)
      expect(parts!.reduce((a, b) => a + b, 0)).toBe(total)
      // as demais partes são iguais; os centavos que sobram (resto da divisão) ficam todos na primeira
      const base = Math.floor(total / n)
      expect(parts!.slice(1).every((x) => x === base)).toBe(true)
      expect(parts![0]).toBe(base + (total % n))
      expect(parts![0]).toBe(Math.max(...parts!))
      expect(parts!.every((x) => x >= 1)).toBe(true)
    })
  }
})

test('parcelas a partir de 31 de janeiro: datas presas, faturas consecutivas', () => {
  expect(planInstallments({ date: '2027-01-31', totalCents: 10000, count: 3, firstMonth: '2027-02' })).toEqual([
    { number: 1, date: '2027-01-31', amountCents: 3334, closeMonth: '2027-02' },
    { number: 2, date: '2027-02-28', amountCents: 3333, closeMonth: '2027-03' },
    { number: 3, date: '2027-03-31', amountCents: 3333, closeMonth: '2027-04' }])
})
test('parcela no dia do fechamento não pula fatura', () => {
  expect(planInstallments({ date: '2027-01-30', totalCents: 2000, count: 2, firstMonth: '2027-01' }).map(p => [p.date, p.closeMonth]))
    .toEqual([['2027-01-30', '2027-01'], ['2027-02-28', '2027-02']])
})
test.each([
  ['2027-01-29', ['2027-01-29', '2027-02-28', '2027-03-29']],
  ['2027-01-30', ['2027-01-30', '2027-02-28', '2027-03-30']],
  ['2027-01-31', ['2027-01-31', '2027-02-28', '2027-03-31']],
  ['2028-01-29', ['2028-01-29', '2028-02-29', '2028-03-29']],
  ['2028-01-30', ['2028-01-30', '2028-02-29', '2028-03-30']],
  ['2028-01-31', ['2028-01-31', '2028-02-29', '2028-03-31']]
])('datas a partir de %s atravessando fevereiro', (date, expected) =>
  expect(planInstallments({ date, totalCents: 300, count: 3, firstMonth: date.slice(0, 7) }).map(p => p.date)).toEqual(expected))
test('virada de ano: datas e faturas', () => {
  const plan = planInstallments({ date: '2026-11-30', totalCents: 400, count: 4, firstMonth: '2026-12' })
  expect(plan.map(p => p.date)).toEqual(['2026-11-30', '2026-12-30', '2027-01-30', '2027-02-28'])
  expect(plan.map(p => p.closeMonth)).toEqual(['2026-12', '2027-01', '2027-02', '2027-03'])
  expect(plan.map(p => p.number)).toEqual([1, 2, 3, 4])
})
test('a data de cada parcela parte da data original, não da anterior', () =>
  expect(planInstallments({ date: '2027-01-31', totalCents: 500, count: 5, firstMonth: '2027-02' }).map(p => p.date))
    .toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']))
test('valor menor que as parcelas é recusado', () =>
  expect(() => planInstallments({ date: '2027-01-31', totalCents: 2, count: 3, firstMonth: '2027-02' })).toThrow())
