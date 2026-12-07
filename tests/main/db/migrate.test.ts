import { expect, test } from 'vitest'
import { openDb } from '../../../src/main/db/connection'
import { APP_ID, MIGRATIONS, MigrationError, SCHEMA_VERSION, migrate } from '../../../src/main/db/migrate'
import type { Migration } from '../../../src/main/db/migrate'

test('banco novo chega à versão atual com categorias padrão', () => {
  const db = openDb(':memory:')
  expect(migrate(db)).toEqual({ from: 0, to: SCHEMA_VERSION })
  expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM categories WHERE kind='despesa'")!.n).toBe(24)
  expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM categories WHERE kind='receita'")!.n).toBe(8)
  expect(db.get<{ application_id: number }>('PRAGMA application_id')!.application_id).toBe(APP_ID)
})
test('migrar de novo não faz nada', () => {
  const db = openDb(':memory:'); migrate(db)
  expect(migrate(db)).toEqual({ from: SCHEMA_VERSION, to: SCHEMA_VERSION })
  expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM categories')!.n).toBe(32)
})
test('migração que falha não deixa nada pela metade', () => {
  const db = openDb(':memory:'); migrate(db)
  const bad: Migration = { version: SCHEMA_VERSION + 1, up: d => { d.exec('CREATE TABLE x (a)'); throw new Error('quebrou') } }
  expect(() => migrate(db, [...MIGRATIONS, bad])).toThrow(MigrationError)
  expect(db.get<{ user_version: number }>('PRAGMA user_version')!.user_version).toBe(SCHEMA_VERSION)
  expect(db.get("SELECT name FROM sqlite_master WHERE name='x'")).toBeUndefined()
})
test('o banco recusa transferência para a mesma conta e despesa sem categoria', () => {
  const db = openDb(':memory:'); migrate(db)
  db.run("INSERT INTO accounts (name, type) VALUES ('A', 'corrente')")
  expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,account_id,dest_account_id) VALUES ('transferencia','pago','2026-12-07',100,1,1)")).toThrow()
  expect(() => db.run("INSERT INTO transactions (kind,status,date,amount_cents,account_id) VALUES ('despesa','pago','2026-12-07',100,1)")).toThrow()
})
