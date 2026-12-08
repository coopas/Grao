import { expect, test } from 'vitest'
import { formatBRL, parseBRL } from '@shared/money'

/** O valor em dinheiro como `formatBRL` escreve (espaços que não quebram dentro do valor). */
const brl = (s: string): string => s.replace(/([−+]) R\$ /g, '$1\u00a0R$\u00a0').replace(/R\$ /g, 'R$\u00a0')


test.each([
  ['1.234,56', 123456], ['R$ 1.234,56', 123456], ['12', 1200], ['12,5', 1250],
  ['1234.56', 123456], ['1.234', 123400], ['0,01', 1], ['999.999.999,99', 99_999_999_999],
  [',50', 50], ['.5', 50], ['R$ ,05', 5], [',5', 50],
  ['1.5', 150], ['12.3', 1230], ['1.234.567', 123456700],
  ['R$ 1.234,56', 123456], ['\t1.234,56\t', 123456], ['1 234,56', 123456]
])('parseBRL(%s) = %i', (s, c) => expect(parseBRL(s)).toBe(c))

test.each(['', 'abc', '-5', '0', '0,00', '1,234', '12,3,4', '1.000.000.000,00', ',', '.', ',00', ',123', '.,5',
  '1.234.56', '1.23,45', '1.2.3', '1,234.56', 'R$', 'R$ ', '12.34.567,00', '1234.567,00'])(
  'parseBRL(%s) é null', (s) => expect(parseBRL(s)).toBeNull())

test('formatBRL', () => {
  expect(formatBRL(123456)).toBe(brl('R$ 1.234,56'))
  expect(formatBRL(-500)).toBe(brl('− R$ 5,00'))
  expect(formatBRL(500, { sign: true })).toBe(brl('+ R$ 5,00'))
  expect(formatBRL(0)).toBe(brl('R$ 0,00'))
  // Nenhum espaço comum dentro do valor: ele nunca quebra entre linhas.
  expect(formatBRL(-123456)).not.toMatch(/ /)
})
