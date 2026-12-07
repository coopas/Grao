import { beforeEach, describe, expect, test } from 'vitest'
import { CategoryInUseError, createCategory, listCategories, removeCategory, updateCategory } from '../../../src/main/repo/categories'
import { createTransaction, listTransactions } from '../../../src/main/repo/transactions'
import { InvalidDestinationError } from '../../../src/main/repo/errors'
import { ValidationError } from '../../../src/shared/validate'
import { makeEnv } from './fixtures'

let env: ReturnType<typeof makeEnv>
beforeEach(() => { env = makeEnv(); createTransaction(env.db, env.despesa) })

test('excluir categoria em uso sem destino lança e não apaga nada', () => {
  const { db, mercado } = env
  expect(() => removeCategory(db, mercado.id)).toThrow(CategoryInUseError)
  expect(listTransactions(db).total).toBe(1)
  expect(listCategories(db).find((c) => c.id === mercado.id)).toBeDefined()
})
test('excluir com destino move os lançamentos', () => {
  const { db, mercado, restaurante } = env
  removeCategory(db, mercado.id, restaurante.id)
  expect(listTransactions(db).rows[0].categoryId).toBe(restaurante.id)
  expect(listCategories(db).find((c) => c.id === mercado.id)).toBeUndefined()
})
test('categoria sem uso é apagada sem destino', () => {
  const c = createCategory(env.db, { name: 'Vazia', kind: 'despesa', parentId: null, artKey: null })
  removeCategory(env.db, c.id)
  expect(listCategories(env.db).find((x) => x.id === c.id)).toBeUndefined()
})
describe('com filhas', () => {
  test('sem destino lança com a contagem e nada muda', () => {
    const { db } = env
    const mae = createCategory(db, { name: 'Mãe', kind: 'despesa', parentId: null, artKey: null })
    createCategory(db, { name: 'Filha', kind: 'despesa', parentId: mae.id, artKey: null })
    const before = listCategories(db)
    expect(() => removeCategory(db, mae.id)).toThrow(CategoryInUseError)
    try { removeCategory(db, mae.id) } catch (e) { expect((e as CategoryInUseError).count).toBe(1) }
    expect(listCategories(db)).toEqual(before)
  })
  test('com destino as filhas passam para ele', () => {
    const { db, restaurante } = env
    const mae = createCategory(db, { name: 'Mãe', kind: 'despesa', parentId: null, artKey: null })
    const filha = createCategory(db, { name: 'Filha', kind: 'despesa', parentId: mae.id, artKey: null })
    removeCategory(db, mae.id, restaurante.id)
    expect(listCategories(db).find((c) => c.id === filha.id)!.parentId).toBe(restaurante.id)
  })
  test('destino que é subcategoria de outra é rejeitado (a árvore tem dois níveis) e nada muda', () => {
    const { db, restaurante } = env
    const mae = createCategory(db, { name: 'Mãe', kind: 'despesa', parentId: null, artKey: null })
    createCategory(db, { name: 'Filha', kind: 'despesa', parentId: mae.id, artKey: null })
    const sub = createCategory(db, { name: 'Sub de restaurante', kind: 'despesa', parentId: restaurante.id, artKey: null })
    const before = listCategories(db)
    expect(() => removeCategory(db, mae.id, sub.id)).toThrow(InvalidDestinationError)
    expect(listCategories(db)).toEqual(before)
  })
})
test('sem filhas, os lançamentos podem ir para uma subcategoria', () => {
  const { db, mercado, restaurante } = env
  const sub = createCategory(db, { name: 'Sub de restaurante', kind: 'despesa', parentId: restaurante.id, artKey: null })
  removeCategory(db, mercado.id, sub.id)
  expect(listTransactions(db).rows[0].categoryId).toBe(sub.id)
})
describe('destino inválido não muda nada', () => {
  test.each(['de outro tipo', 'a própria', 'inexistente'])('%s', (caso) => {
    const { db, mercado, salarioId } = env
    const alvo = caso === 'de outro tipo' ? salarioId : caso === 'a própria' ? mercado.id : 99999
    const before = listCategories(db)
    expect(() => removeCategory(db, mercado.id, alvo)).toThrow()
    expect(listCategories(db)).toEqual(before)
    expect(listTransactions(db).rows[0].categoryId).toBe(mercado.id)
  })
  test('destino que é filha da própria categoria', () => {
    const { db } = env
    const mae = createCategory(db, { name: 'Mãe', kind: 'despesa', parentId: null, artKey: null })
    const filha = createCategory(db, { name: 'Filha', kind: 'despesa', parentId: mae.id, artKey: null })
    expect(() => removeCategory(db, mae.id, filha.id)).toThrow()
    expect(listCategories(db).find((c) => c.id === filha.id)!.parentId).toBe(mae.id)
  })
})
test('destino que é neta da própria categoria é rejeitado e nada muda', () => {
  const { db } = env
  const mae = createCategory(db, { name: 'Mãe', kind: 'despesa', parentId: null, artKey: null })
  const filha = createCategory(db, { name: 'Filha', kind: 'despesa', parentId: mae.id, artKey: null })
  const neta = createCategory(db, { name: 'Neta', kind: 'despesa', parentId: filha.id, artKey: null })
  const before = listCategories(db)
  expect(() => removeCategory(db, mae.id, neta.id)).toThrow()
  expect(listCategories(db)).toEqual(before)
})
describe('create/update', () => {
  test('rejeita nome vazio, pai de outro tipo e ciclo', () => {
    const { db, mercado, salarioId } = env
    expect(() => createCategory(db, { name: ' ', kind: 'despesa', parentId: null, artKey: null })).toThrow(ValidationError)
    expect(() => createCategory(db, { name: 'x', kind: 'despesa', parentId: salarioId, artKey: null })).toThrow(ValidationError)
    expect(() => updateCategory(db, mercado.id, { parentId: mercado.id })).toThrow(ValidationError)
    const filha = createCategory(db, { name: 'Filha', kind: 'despesa', parentId: mercado.id, artKey: null })
    expect(() => updateCategory(db, mercado.id, { parentId: filha.id })).toThrow(ValidationError)
  })
  test('patch ignora kind e chaves desconhecidas', () => {
    const { db, mercado } = env
    const r = updateCategory(db, mercado.id, { name: 'Feira', kind: 'receita', id: 1, x: 1 } as never)
    expect(r).toEqual({ ...mercado, name: 'Feira' })
  })
  test('arquivar', () => expect(updateCategory(env.db, env.mercado.id, { archived: true }).archived).toBe(true))
})
