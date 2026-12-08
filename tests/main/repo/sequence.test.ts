import { afterEach, beforeEach, expect, test } from 'vitest'
import { openDb, type Db } from '../../../src/main/db/connection'
import { migrate } from '../../../src/main/db/migrate'
import { keepSequenceAbove, nextInSequence } from '../../../src/main/repo/sequence'
import { getSetting, setSetting } from '../../../src/main/repo/settings'

let db: Db
beforeEach(() => { db = openDb(':memory:'); migrate(db) })
afterEach(() => db.close())

const KEY = 'interno.teste'

test('sem a chave começa no piso e avança um a um', () => {
  expect(nextInSequence(db, KEY, () => 7)).toBe(7)
  expect(nextInSequence(db, KEY, () => 7)).toBe(8)
  expect(getSetting(db, KEY)).toBe('9')
})

test('nunca volta atrás quando o piso cai (algo foi excluído)', () => {
  let floor = 5
  expect(nextInSequence(db, KEY, () => floor)).toBe(5)
  floor = 1
  expect(nextInSequence(db, KEY, () => floor)).toBe(6)
})

test('contador atrás do piso (backup antigo, chave mexida) ou estragado: vale o piso', () => {
  setSetting(db, KEY, '2')
  expect(nextInSequence(db, KEY, () => 10)).toBe(10)
  setSetting(db, KEY, 'abc')
  expect(nextInSequence(db, KEY, () => 3)).toBe(3)
})

test('dentro de uma transação que falha, o avanço é desfeito', () => {
  nextInSequence(db, KEY, () => 1)
  expect(() => db.transaction(() => { nextInSequence(db, KEY, () => 1); throw new Error('falha') })).toThrow('falha')
  expect(getSetting(db, KEY)).toBe('2')
})

test('keepSequenceAbove só empurra para a frente', () => {
  keepSequenceAbove(db, KEY, 4)
  expect(getSetting(db, KEY)).toBe('5')
  keepSequenceAbove(db, KEY, 2)
  expect(getSetting(db, KEY)).toBe('5')
  expect(nextInSequence(db, KEY, () => 1)).toBe(5)
})
