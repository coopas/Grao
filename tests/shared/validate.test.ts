import { describe, expect, test } from 'vitest'
import { validateAccount, validateTransaction } from '../../src/shared/validate'
import { MAX_CENTS } from '../../src/shared/money'
import { makeEnv } from '../main/repo/fixtures'

const { conta, arquivadaId, despesa, transf, salarioId, ctx: mkCtx } = makeEnv()
const ctx = mkCtx()

describe('validateTransaction', () => {
  test('transferência para a mesma conta', () => expect(validateTransaction({ ...transf, destAccountId: conta.id }, ctx)).toContain('destino'))
  test('despesa com categoria de receita', () => expect(validateTransaction({ ...despesa, categoryId: salarioId }, ctx)).toContain('categoria'))
  test('conta arquivada', () => expect(validateTransaction({ ...despesa, accountId: arquivadaId }, ctx)).toContain('conta'))
  test.each([0, -1, 1.5, MAX_CENTS + 1, NaN])('valor %s inválido', (v) => expect(validateTransaction({ ...despesa, amountCents: v }, ctx)).toContain('valor'))
  test('lançamento válido', () => expect(validateTransaction(despesa, ctx)).toEqual([]))
  test('sem conta e sem cartão', () => expect(validateTransaction({ ...despesa, accountId: null }, ctx)).toContain('conta'))
  test('no cartão, até o cartão existir na API, é recusado como conta', () => {
    expect(validateTransaction({ ...despesa, accountId: null, cardId: 1 }, ctx)).toContain('conta')
    expect(validateTransaction({ ...despesa, cardId: 1 }, ctx)).toContain('conta')
  })
  test('transferência válida', () => expect(validateTransaction(transf, ctx)).toEqual([]))
  test.each(['0001-01-01', '1899-12-31', '3000-01-01', '9999-12-31'])('data %s fora de 1900–2999', (d) =>
    expect(validateTransaction({ ...despesa, date: d }, ctx)).toContain('data'))
  test.each(['1900-01-01', '2999-12-31'])('data %s no limite vale', (d) => expect(validateTransaction({ ...despesa, date: d }, ctx)).toEqual([]))
  test('data inexistente', () => expect(validateTransaction({ ...despesa, date: '2026-02-30' }, ctx)).toContain('data'))
  test('transferência com categoria', () => expect(validateTransaction({ ...transf, categoryId: despesa.categoryId }, ctx)).toContain('categoria'))
  test('transferência sem destino ou com destino arquivado', () => {
    expect(validateTransaction({ ...transf, destAccountId: null }, ctx)).toContain('destino')
    expect(validateTransaction({ ...transf, destAccountId: arquivadaId }, ctx)).toContain('destino')
  })
  test('despesa com destino', () => expect(validateTransaction({ ...despesa, destAccountId: conta.id }, ctx)).toContain('destino'))
  test('despesa sem categoria', () => expect(validateTransaction({ ...despesa, categoryId: null }, ctx)).toContain('categoria'))
  test('descrição: 140 aparada vale, 141 não', () => {
    expect(validateTransaction({ ...despesa, description: ` ${'a'.repeat(140)} ` }, ctx)).toEqual([])
    expect(validateTransaction({ ...despesa, description: 'a'.repeat(141) }, ctx)).toContain('descricao')
  })
})

describe('validateTransaction com lançamento gravado', () => {
  test('conta arquivada igual à gravada é aceita; outra arquivada não', () => {
    const stored = { ...despesa, id: 1, accountId: arquivadaId, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null, recurrence: null }
    expect(validateTransaction({ ...stored }, { ...ctx, stored })).toEqual([])
    expect(validateTransaction({ ...despesa, accountId: arquivadaId }, ctx)).toContain('conta')
  })
})

describe('validateAccount', () => {
  const ok = { name: 'Nubank', type: 'corrente', initialBalanceCents: -500 }
  test('válida, com saldo negativo', () => expect(validateAccount(ok)).toEqual([]))
  test('nome vazio, só espaços ou com mais de 60', () => {
    for (const name of ['', '   ', 'a'.repeat(61)]) expect(validateAccount({ ...ok, name })).toContain('nome')
    expect(validateAccount({ ...ok, name: 'a'.repeat(60) })).toEqual([])
  })
  test('tipo desconhecido', () => expect(validateAccount({ ...ok, type: 'x' })).toContain('tipo'))
  test('saldo fora do limite ou fracionário', () => {
    expect(validateAccount({ ...ok, initialBalanceCents: MAX_CENTS + 1 })).toContain('saldo')
    expect(validateAccount({ ...ok, initialBalanceCents: -MAX_CENTS - 1 })).toContain('saldo')
    expect(validateAccount({ ...ok, initialBalanceCents: 1.5 })).toContain('saldo')
    expect(validateAccount({ ...ok, initialBalanceCents: -MAX_CENTS })).toEqual([])
  })
})
