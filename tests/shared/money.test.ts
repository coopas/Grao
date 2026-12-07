import { expect, test } from 'vitest'
import { formatBRL, parseBRL } from '@shared/money'

test.each([
  ['1.234,56', 123456], ['R$ 1.234,56', 123456], ['12', 1200], ['12,5', 1250],
  ['1234.56', 123456], ['1.234', 123400], ['0,01', 1], ['999.999.999,99', 99_999_999_999],
  [',50', 50], ['.5', 50], ['R$ ,05', 5], [',5', 50]
])('parseBRL(%s) = %i', (s, c) => expect(parseBRL(s)).toBe(c))

test.each(['', 'abc', '-5', '0', '0,00', '1,234', '12,3,4', '1.000.000.000,00', ',', '.', ',00', ',123', '.,5'])(
  'parseBRL(%s) é null', (s) => expect(parseBRL(s)).toBeNull())

test('formatBRL', () => {
  expect(formatBRL(123456)).toBe('R$ 1.234,56')
  expect(formatBRL(-500)).toBe('\u2212 R$ 5,00')
  expect(formatBRL(500, { sign: true })).toBe('+ R$ 5,00')
  expect(formatBRL(0)).toBe('R$ 0,00')
})
