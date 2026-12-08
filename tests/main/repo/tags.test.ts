import { beforeEach, expect, test } from 'vitest'
import { createTransaction, listTags, listTransactions, removeTransaction } from '../../../src/main/repo/transactions'
import { listTagsWithUsage, removeTag, renameTag, TagExistsError } from '../../../src/main/repo/tags'
import { NotFoundError } from '../../../src/main/repo/errors'
import { ValidationError } from '../../../src/shared/validate'
import { makeEnv } from './fixtures'

let env: ReturnType<typeof makeEnv>
beforeEach(() => { env = makeEnv() })
const add = (tags: string[]) => createTransaction(env.db, { ...env.despesa, tags })
const tagsOf = () => listTransactions(env.db).rows.map((t) => t.tags)

test('lista as etiquetas em uso com quantos lançamentos cada uma tem', () => {
  add(['casa', 'Viagem']); add(['casa']); add([])
  removeTransaction(env.db, add(['sobra']).id) // etiqueta sem uso não aparece
  expect(listTagsWithUsage(env.db)).toEqual([{ name: 'casa', count: 2 }, { name: 'Viagem', count: 1 }])
})

test('renomear troca o nome em todos os lançamentos (inclusive só maiúsculas)', () => {
  add(['casa']); add(['casa', 'mês'])
  expect(renameTag(env.db, 'CASA', 'Lar')).toEqual({ merged: false })
  expect(listTags(env.db)).toEqual(['Lar', 'mês'])
  expect(renameTag(env.db, 'lar', 'LAR')).toEqual({ merged: false })
  expect(listTagsWithUsage(env.db)).toEqual([{ name: 'LAR', count: 2 }, { name: 'mês', count: 1 }])
})

test('nome de outra etiqueta existente: só junta com a confirmação, sem repetir no mesmo lançamento', () => {
  add(['casa', 'lar']); add(['casa']); add(['lar'])
  expect(() => renameTag(env.db, 'casa', 'LAR')).toThrow(TagExistsError)
  expect(listTagsWithUsage(env.db)).toEqual([{ name: 'casa', count: 2 }, { name: 'lar', count: 2 }])
  expect(renameTag(env.db, 'casa', 'LAR', true)).toEqual({ merged: true })
  expect(listTagsWithUsage(env.db)).toEqual([{ name: 'lar', count: 3 }])
  expect(tagsOf()).toEqual([['lar'], ['lar'], ['lar']])
})

test('juntar ignora maiúsculas acentuadas', () => {
  add(['ação']); add(['Ações'])
  expect(() => renameTag(env.db, 'Ações', 'AÇÃO')).toThrow(TagExistsError)
})

test('excluir tira a etiqueta dos lançamentos (que continuam) e devolve quantos eram', () => {
  add(['casa', 'mês']); add(['casa'])
  expect(removeTag(env.db, 'Casa')).toEqual({ count: 2 })
  expect(listTransactions(env.db).total).toBe(2)
  expect(tagsOf()).toEqual([[], ['mês']])
  expect(listTagsWithUsage(env.db)).toEqual([{ name: 'mês', count: 1 }])
})

test('nome inválido e etiqueta que não existe', () => {
  add(['casa'])
  for (const bad of ['', '   ', 'x'.repeat(41)]) expect(() => renameTag(env.db, 'casa', bad)).toThrow(ValidationError)
  expect(() => renameTag(env.db, 'nada', 'algo')).toThrow(NotFoundError)
  expect(() => removeTag(env.db, 'nada')).toThrow(NotFoundError)
  expect(listTags(env.db)).toEqual(['casa'])
})
