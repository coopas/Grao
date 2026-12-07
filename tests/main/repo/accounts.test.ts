import { beforeEach, describe, expect, test } from 'vitest'
import { createAccount, listAccounts, updateAccount } from '../../../src/main/repo/accounts'
import { createTransaction, listTransactions } from '../../../src/main/repo/transactions'
import { ValidationError } from '../../../src/shared/validate'
import { makeEnv } from './fixtures'

let env: ReturnType<typeof makeEnv>
beforeEach(() => { env = makeEnv() })

test('arquivar conta mantém os lançamentos dela', () => {
  const { db, conta, despesa } = env
  createTransaction(db, despesa)
  updateAccount(db, conta.id, { archived: true })
  expect(listTransactions(db, { accountId: conta.id }).total).toBe(1)
})
test('create devolve a conta com id, nome aparado e não arquivada', () => {
  const a = createAccount(env.db, { name: '  Carteira  ', type: 'carteira', initialBalanceCents: -100 })
  expect(a).toMatchObject({ name: 'Carteira', type: 'carteira', initialBalanceCents: -100, archived: false })
  expect(listAccounts(env.db)).toContainEqual(a)
})
test('create rejeita nome ou tipo inválido e não grava', () => {
  const before = listAccounts(env.db).length
  expect(() => createAccount(env.db, { name: ' ', type: 'corrente', initialBalanceCents: 0 })).toThrow(ValidationError)
  expect(() => createAccount(env.db, { name: 'x', type: 'cofre' as never, initialBalanceCents: 0 })).toThrow(ValidationError)
  expect(listAccounts(env.db)).toHaveLength(before)
})
test('update rejeita nome ou tipo inválido e não altera', () => {
  const { db, conta } = env
  expect(() => updateAccount(db, conta.id, { name: '' })).toThrow(ValidationError)
  expect(() => updateAccount(db, conta.id, { type: 'cofre' as never })).toThrow(ValidationError)
  expect(listAccounts(db).find((a) => a.id === conta.id)).toEqual(conta)
})
describe('patch', () => {
  test('ignora chaves que não são colunas', () => {
    const { db, conta } = env
    const r = updateAccount(db, conta.id, { name: 'Nova', id: 999, hack: 'x; DROP TABLE accounts' } as never)
    expect(r).toEqual({ ...conta, name: 'Nova' })
  })
  test('conta inexistente lança', () => expect(() => updateAccount(env.db, 9999, { name: 'x' })).toThrow())
})
