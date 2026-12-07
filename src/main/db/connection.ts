import { DatabaseSync } from 'node:sqlite'
import type { SQLInputValue } from 'node:sqlite'

export interface Db {
  exec(sql: string): void
  run(sql: string, ...params: unknown[]): { changes: number; lastInsertRowid: number }
  get<T>(sql: string, ...params: unknown[]): T | undefined
  all<T>(sql: string, ...params: unknown[]): T[]
  transaction<T>(fn: () => T): T
  close(): void
}

const asParams = (params: unknown[]) => params as SQLInputValue[]

export function openDb(path: string): Db {
  const db = new DatabaseSync(path)
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')

  return {
    exec: (sql) => db.exec(sql),
    run: (sql, ...params) => {
      const r = db.prepare(sql).run(...asParams(params))
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }
    },
    get: <T>(sql: string, ...params: unknown[]) =>
      db.prepare(sql).get(...asParams(params)) as T | undefined,
    all: <T>(sql: string, ...params: unknown[]) =>
      db.prepare(sql).all(...asParams(params)) as T[],
    transaction: <T>(fn: () => T): T => {
      db.exec('BEGIN')
      try {
        const result = fn()
        db.exec('COMMIT')
        return result
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
    close: () => db.close()
  }
}
