import { beforeEach, describe, expect, test } from 'vitest'
import {
  allTransactions, createTransaction, listTags, listTransactions, removeTransaction, restoreTransaction, updateTransaction
} from '../../../src/main/repo/transactions'
import { createCategory, updateCategory } from '../../../src/main/repo/categories'
import { updateAccount } from '../../../src/main/repo/accounts'
import { ValidationError } from '../../../src/shared/validate'
import { makeEnv } from './fixtures'

let env: ReturnType<typeof makeEnv>
beforeEach(() => { env = makeEnv() })

test('create devolve com id e etiquetas', () =>
  expect(createTransaction(env.db, { ...env.despesa, tags: ['Casa', 'casa', 'mês'] }).tags).toEqual(['Casa', 'mês']))
test('create inválido lança e não grava', () => {
  expect(() => createTransaction(env.db, { ...env.despesa, amountCents: 0 })).toThrow(ValidationError)
  expect(listTransactions(env.db).total).toBe(0)
  expect(listTags(env.db)).toEqual([])
})
test('paginação: 1.200 lançamentos, página de 100, total certo', () => {
  const { db, despesa } = env
  db.transaction(() => { for (let i = 0; i < 1200; i++) createTransaction(db, { ...despesa, description: `n${i}` }) })
  const p = listTransactions(db, { limit: 100, offset: 1100 })
  expect(p.total).toBe(1200); expect(p.rows).toHaveLength(100)
})
test('limit acima do máximo é reduzido a 500', () => {
  const { db, despesa } = env
  db.transaction(() => { for (let i = 0; i < 600; i++) createTransaction(db, { ...despesa, description: `n${i}` }) })
  expect(listTransactions(db, { limit: 9999 }).rows).toHaveLength(500)
  expect(listTransactions(db).rows).toHaveLength(100)
})
describe('busca', () => {
  test('ignora maiúsculas e casa notas', () => {
    const { db, despesa } = env
    createTransaction(db, despesa)
    createTransaction(db, { ...despesa, description: 'Outro', notes: 'comprei na padaria' })
    createTransaction(db, { ...despesa, description: 'Cinema' })
    expect(listTransactions(db, { search: 'PADARIA' }).total).toBe(2)
  })
  test('ignora maiúsculas acentuadas', () => {
    const { db, despesa } = env
    createTransaction(db, { ...despesa, description: 'ÁGUA e luz' })
    expect(listTransactions(db, { search: 'água' }).total).toBe(1)
  })
  test('% e _ casam literalmente', () => {
    const { db, despesa } = env
    createTransaction(db, { ...despesa, description: 'desconto 10%' })
    createTransaction(db, { ...despesa, description: 'a_b' })
    createTransaction(db, { ...despesa, description: 'axb' })
    expect(listTransactions(db, { search: '%' }).rows.map((r) => r.description)).toEqual(['desconto 10%'])
    expect(listTransactions(db, { search: 'a_b' }).rows.map((r) => r.description)).toEqual(['a_b'])
  })
  test('paginação com busca mantém o total', () => {
    const { db, despesa } = env
    for (let i = 0; i < 5; i++) createTransaction(db, { ...despesa, description: `luz ${i}` })
    const p = listTransactions(db, { search: 'luz', limit: 2, offset: 4 })
    expect(p.total).toBe(5); expect(p.rows).toHaveLength(1)
  })
})
test('filtro por conta casa origem e destino de transferência', () => {
  const { db, transf, destino } = env
  createTransaction(db, transf)
  expect(listTransactions(db, { accountId: destino.id }).total).toBe(1)
})
test('ordena por data decrescente e depois por id decrescente', () => {
  const { db, despesa } = env
  const a = createTransaction(db, { ...despesa, date: '2026-12-01' })
  const b = createTransaction(db, { ...despesa, date: '2026-12-05' })
  const c = createTransaction(db, { ...despesa, date: '2026-12-01' })
  expect(listTransactions(db).rows.map((r) => r.id)).toEqual([b.id, c.id, a.id])
  expect(allTransactions(db).map((r) => r.id)).toEqual([b.id, c.id, a.id])
})
describe('filtros', () => {
  test('categoryId de categoria-mãe inclui as filhas', () => {
    const { db, despesa, mercado } = env
    const filha = createCategory(db, { name: 'Feira', kind: 'despesa', parentId: mercado.id, artKey: null })
    createTransaction(db, despesa)
    createTransaction(db, { ...despesa, categoryId: filha.id })
    createTransaction(db, { ...despesa, categoryId: env.restaurante.id })
    expect(listTransactions(db, { categoryId: mercado.id }).total).toBe(2)
    expect(listTransactions(db, { categoryId: filha.id }).total).toBe(1)
  })
  test('período, tipo, status e etiqueta (sem diferenciar maiúsculas)', () => {
    const { db, despesa, transf } = env
    createTransaction(db, { ...despesa, date: '2026-11-30', tags: ['Casa'] })
    createTransaction(db, { ...despesa, date: '2026-12-10', status: 'pendente' })
    createTransaction(db, transf)
    expect(listTransactions(db, { from: '2026-12-01' }).total).toBe(2)
    expect(listTransactions(db, { to: '2026-12-01' }).total).toBe(1)
    expect(listTransactions(db, { kind: 'transferencia' }).total).toBe(1)
    expect(listTransactions(db, { status: 'pendente' }).total).toBe(1)
    expect(listTransactions(db, { tag: 'CASA' }).total).toBe(1)
    expect(listTransactions(db, { tag: 'nenhuma' }).total).toBe(0)
  })
})
describe('update', () => {
  test('substitui campos e etiquetas', () => {
    const { db, despesa } = env
    const t = createTransaction(db, { ...despesa, tags: ['a', 'b'] })
    const u = updateTransaction(db, t.id, { ...despesa, amountCents: 999, tags: ['b', 'C'] })
    expect(u).toMatchObject({ id: t.id, amountCents: 999, tags: ['b', 'C'] })
    expect(listTags(db)).toEqual(['b', 'C'])
  })
  test('inválido lança e não altera', () => {
    const { db, despesa } = env
    const t = createTransaction(db, { ...despesa, tags: ['a'] })
    expect(() => updateTransaction(db, t.id, { ...despesa, amountCents: -5, tags: [] })).toThrow(ValidationError)
    expect(listTransactions(db).rows[0]).toEqual(t)
  })
  describe('referências arquivadas depois do lançamento', () => {
    test('editar descrição com a conta arquivada funciona', () => {
      const { db, despesa, conta } = env
      const t = createTransaction(db, { ...despesa, status: 'pendente' })
      updateAccount(db, conta.id, { archived: true })
      expect(updateTransaction(db, t.id, { ...despesa, status: 'pago', description: 'nova' })).toMatchObject({ description: 'nova', status: 'pago' })
    })
    test('editar descrição com a categoria arquivada funciona', () => {
      const { db, despesa, mercado } = env
      const t = createTransaction(db, despesa)
      updateCategory(db, mercado.id, { archived: true })
      expect(updateTransaction(db, t.id, { ...despesa, description: 'nova' }).description).toBe('nova')
    })
    test('trocar para outra conta arquivada falha com conta', () => {
      const { db, despesa, arquivadaId } = env
      const t = createTransaction(db, despesa)
      try { updateTransaction(db, t.id, { ...despesa, accountId: arquivadaId }); expect.unreachable() }
      catch (e) { expect((e as ValidationError).codes).toContain('conta') }
      expect(listTransactions(db).rows[0]).toEqual(t)
    })
    test('create em conta arquivada continua falhando', () => {
      const { db, despesa, arquivadaId } = env
      expect(() => createTransaction(db, { ...despesa, accountId: arquivadaId })).toThrow(ValidationError)
    })
  })
  test('inexistente lança', () => expect(() => updateTransaction(env.db, 999, env.despesa)).toThrow())
})
test('remover e recriar com o devolvido restaura o lançamento', () => {
  const { db, despesa } = env
  const t = createTransaction(db, { ...despesa, tags: ['x'] })
  const { id, ...rest } = removeTransaction(db, t.id)
  expect(listTransactions(db).total).toBe(0)
  expect(listTags(db)).toEqual([])
  expect(id).toBe(t.id)
  expect(createTransaction(db, rest)).toMatchObject(rest)
})
test('remover inexistente lança', () => expect(() => removeTransaction(env.db, 999)).toThrow())

describe('restaurar um lançamento excluído (Desfazer)', () => {
  test('com a conta arquivada depois de excluir, volta igual e com o mesmo id', () => {
    const { db, despesa, conta } = env
    const t = createTransaction(db, { ...despesa, tags: ['Casa'] })
    const removed = removeTransaction(db, t.id)
    updateAccount(db, conta.id, { archived: true })
    expect(restoreTransaction(db, removed)).toEqual(t)
    expect(listTransactions(db).rows).toEqual([t])
  })
  test('com a categoria arquivada e a conta de destino arquivada', () => {
    const { db, despesa, transf, mercado, destino } = env
    const a = createTransaction(db, despesa)
    const b = createTransaction(db, transf)
    const ra = removeTransaction(db, a.id)
    const rb = removeTransaction(db, b.id)
    updateCategory(db, mercado.id, { archived: true })
    updateAccount(db, destino.id, { archived: true })
    expect(restoreTransaction(db, ra)).toEqual(a)
    expect(restoreTransaction(db, rb)).toEqual(b)
  })
  test('id já ocupado: volta com um id novo', () => {
    const { db, despesa } = env
    const t = createTransaction(db, despesa)
    const other = createTransaction(db, { ...despesa, description: 'Outro' })
    const restored = restoreTransaction(db, { ...t, id: other.id, description: 'Volta' })
    expect(restored.id).not.toBe(other.id)
    expect(listTransactions(db).total).toBe(3)
  })
  test('conta que já não existe: recusa sem gravar', () => {
    const { db, despesa } = env
    const t = removeTransaction(db, createTransaction(db, despesa).id)
    expect(() => restoreTransaction(db, { ...t, accountId: 99_999 })).toThrow(ValidationError)
    expect(listTransactions(db).total).toBe(0)
  })
  test('o resto continua validado (arquivada só vale para a referência que o lançamento já tinha)', () => {
    const { db, despesa } = env
    const t = removeTransaction(db, createTransaction(db, despesa).id)
    expect(() => restoreTransaction(db, { ...t, amountCents: 0 })).toThrow(ValidationError)
    expect(() => restoreTransaction(db, { ...t, kind: 'receita' })).toThrow(ValidationError)
    expect(listTransactions(db).total).toBe(0)
  })
})
