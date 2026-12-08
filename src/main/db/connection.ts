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
  try {
    if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA foreign_keys = ON')
  } catch (e) {
    // Arquivo que não é banco: sem fechar aqui, o Windows não deixa mover nem apagar o arquivo depois.
    db.close()
    throw e
  }
  let depth = 0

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
      const nested = depth > 0
      const savepoint = `sp_${depth}`
      db.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN')
      depth++
      try {
        const result = fn()
        db.exec(nested ? `RELEASE ${savepoint}` : 'COMMIT')
        depth--
        return result
      } catch (e) {
        depth--
        try {
          db.exec(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK')
        } catch {
          // o erro original é o que importa
        }
        throw e
      }
    },
    close: () => db.close()
  }
}
