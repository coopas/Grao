import { expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { openDb } from '../../../src/main/db/connection'
import { APP_ID, ForeignDatabaseError, MIGRATIONS, MigrationError, NewerDatabaseError, SCHEMA_VERSION, assertMigrationList, migrate } from '../../../src/main/db/migrate'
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
test('banco de versão mais nova é recusado antes de qualquer escrita', () => {
  const db = openDb(':memory:')
  db.exec(`PRAGMA application_id = ${APP_ID}; PRAGMA user_version = ${SCHEMA_VERSION + 1}`)
  expect(() => migrate(db)).toThrow(NewerDatabaseError)
  expect(db.get<{ user_version: number }>('PRAGMA user_version')!.user_version).toBe(SCHEMA_VERSION + 1)
})
test('banco de outro programa não é carimbado nem migrado', () => {
  const db = openDb(':memory:')
  db.exec('CREATE TABLE notas (a)')
  expect(() => migrate(db)).toThrow(ForeignDatabaseError)
  expect(db.get<{ application_id: number }>('PRAGMA application_id')!.application_id).toBe(0)
  expect(db.get("SELECT name FROM sqlite_master WHERE name='accounts'")).toBeUndefined()
  const other = openDb(':memory:')
  other.exec('PRAGMA application_id = 1234')
  expect(() => migrate(other)).toThrow(ForeignDatabaseError)
  expect(other.get<{ application_id: number }>('PRAGMA application_id')!.application_id).toBe(1234)
})
test('o carimbo do Grão entra junto com a primeira migração: se ela falha, nada fica carimbado', () => {
  const db = openDb(':memory:')
  const bad: Migration = { version: 1, up: () => { throw new Error('quebrou') } }
  expect(() => migrate(db, [bad])).toThrow(MigrationError)
  expect(db.get<{ application_id: number }>('PRAGMA application_id')!.application_id).toBe(0)
})
test('lista com versão repetida, buraco ou sem a 1 é recusada antes de tocar o banco', () => {
  const db = openDb(':memory:')
  const m = (version: number): Migration => ({ version, up: () => {} })
  for (const bad of [[m(1), m(1)], [m(1), m(3)], [m(2)], []]) expect(() => migrate(db, bad)).toThrow(/Lista de migrações inválida/)
  expect(db.get<{ user_version: number }>('PRAGMA user_version')!.user_version).toBe(0)
})
test('MIGRATIONS é válida', () => expect(() => assertMigrationList(MIGRATIONS)).not.toThrow())
test('a migração 1 tem a própria lista de categorias', () => {
  expect(readFileSync('src/main/db/migrations/001-init.ts', 'utf8')).not.toMatch(/from '\.\.\/seed'/)
})
test('banco do Grão já atualizado: migrar não escreve nada', () => {
  const db = openDb(':memory:'); migrate(db)
  const spy = vi.spyOn(db, 'exec')
  migrate(db)
  expect(spy).not.toHaveBeenCalled()
})
