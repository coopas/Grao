import { describe, expect, test } from 'vitest'
import { accountArt, cardArt } from '../../../src/renderer/features/banks/bankArt'

const baixados = new Set(['nubank', 'inter'])

describe('accountArt', () => {
  test('banco escolhido e com logo baixado: o logo', () => {
    expect(accountArt({ type: 'corrente', bank: 'nubank' }, baixados)).toBe('bancos/nubank')
  })
  test('banco escolhido sem logo baixado: a arte do tipo', () => {
    expect(accountArt({ type: 'poupanca', bank: 'itau' }, baixados)).toBe('contas/poupanca')
  })
  test('banco fora da lista: a arte do tipo, mesmo com um arquivo de mesmo nome', () => {
    expect(accountArt({ type: 'carteira', bank: 'sumiu' }, new Set(['sumiu']))).toBe('contas/carteira')
  })
  test('sem banco: a arte do tipo', () => {
    expect(accountArt({ type: 'dinheiro' }, baixados)).toBe('contas/dinheiro')
  })
})

describe('cardArt', () => {
  test('logo de banco baixado: ele', () => {
    expect(cardArt('bancos/inter', baixados)).toBe('bancos/inter')
  })
  test('logo de banco não baixado: a arte padrão do cartão', () => {
    expect(cardArt('bancos/itau', baixados)).toBe('contas/corrente')
  })
  test('arte de conta escolhida: ela; nenhuma ou inválida: a padrão', () => {
    expect(cardArt('contas/poupanca', baixados)).toBe('contas/poupanca')
    expect(cardArt(null, baixados)).toBe('contas/corrente')
    expect(cardArt('categorias/mercado', baixados)).toBe('contas/corrente')
  })
})
