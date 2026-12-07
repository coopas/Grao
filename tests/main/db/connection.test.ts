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
test('transaction aninhada: falha interna capturada desfaz só o trabalho interno', () => {
  const db = openDb(':memory:'); db.exec('CREATE TABLE t (n TEXT)')
  db.transaction(() => {
    db.run('INSERT INTO t VALUES (?)', 'fora')
    try { db.transaction(() => { db.run('INSERT INTO t VALUES (?)', 'dentro'); throw new Error('boom') }) } catch { /* capturado */ }
  })
  expect(db.all('SELECT n FROM t')).toEqual([{ n: 'fora' }])
})
test('transaction aninhada: falha interna propagada desfaz tudo', () => {
  const db = openDb(':memory:'); db.exec('CREATE TABLE t (n TEXT)')
  expect(() => db.transaction(() => {
    db.run('INSERT INTO t VALUES (?)', 'fora')
    db.transaction(() => { db.run('INSERT INTO t VALUES (?)', 'dentro'); throw new Error('boom') })
  })).toThrow('boom')
  expect(db.all('SELECT * FROM t')).toEqual([])
})
test('transaction aninhada bem-sucedida confirma tudo', () => {
  const db = openDb(':memory:'); db.exec('CREATE TABLE t (n TEXT)')
  db.transaction(() => { db.run('INSERT INTO t VALUES (?)', 'a'); db.transaction(() => { db.run('INSERT INTO t VALUES (?)', 'b') }) })
  expect(db.all('SELECT n FROM t')).toEqual([{ n: 'a' }, { n: 'b' }])
})
test('falha no ROLLBACK não mascara o erro original', () => {
  const db = openDb(':memory:')
  expect(() => db.transaction(() => { db.exec('ROLLBACK'); throw new Error('original') })).toThrow('original')
})
