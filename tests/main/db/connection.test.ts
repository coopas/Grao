import { expect, test } from 'vitest'
import { openDb } from '../../../src/main/db/connection'

test('openDb roda SQL e devolve linhas', () => {
  const db = openDb(':memory:')
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, n TEXT)')
  const r = db.run('INSERT INTO t (n) VALUES (?)', 'a')
  expect(r.lastInsertRowid).toBe(1)
  expect(db.all('SELECT n FROM t')).toEqual([{ n: 'a' }])
})
test('transaction desfaz tudo se a função lançar', () => {
  const db = openDb(':memory:'); db.exec('CREATE TABLE t (n TEXT)')
  expect(() => db.transaction(() => { db.run('INSERT INTO t VALUES (?)', 'x'); throw new Error('boom') })).toThrow('boom')
  expect(db.all('SELECT * FROM t')).toEqual([])
})
test('foreign_keys está ligado', () => {
  expect(openDb(':memory:').get<{ foreign_keys: number }>('PRAGMA foreign_keys')!.foreign_keys).toBe(1)
})
