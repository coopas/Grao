import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Db } from '../../src/main/db/connection'
import { MIGRATIONS, SCHEMA_VERSION, type Migration } from '../../src/main/db/migrate'
import { startup } from '../../src/main/startup'
import { hash, makeSandbox, newerSql, rawSqlite, seedGraoFile } from './backup/helpers'

let box: ReturnType<typeof makeSandbox>
let dir: string
let live: string
const now = new Date(2026, 11, 7, 8, 15, 0)
const started: Db[] = []

function run(migrations?: Migration[]) {
  const s = startup(dir, now, migrations)
  if (s.ok) started.push(s.db)
  return s
}

beforeEach(() => {
  box = makeSandbox()
  dir = box.dir
  live = join(dir, 'grao.db')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  for (const db of started.splice(0)) db.close()
  box.cleanup()
  vi.restoreAllMocks()
})

describe('abertura com sucesso', () => {
  test('banco novo: cria, migra e faz a cópia automática do dia', () => {
    const s = run()
    expect(s.ok).toBe(true)
    expect(readdirSync(join(dir, 'backups'))).toEqual(['auto-2026-12-07.db'])
  })
  test('falha na cópia automática não impede a abertura', () => {
    // "backups" ocupado por um arquivo: a pasta não pode ser criada.
    const backups = join(dir, 'backups')
    rmSync(backups, { recursive: true })
    writeFileSync(backups, 'não sou uma pasta')
    const s = run()
    expect(s.ok).toBe(true)
    expect(console.error).toHaveBeenCalled()
  })
  test('arquivos temporários deixados por uma tentativa interrompida são limpos', () => {
    seedGraoFile(live)
    for (const f of ['.grao-temp-20261206-101010-ab12.db', '.grao-temp-20261206-101010-ab12.db-wal']) writeFileSync(join(dir, f), 'resto')
    writeFileSync(join(dir, 'backups', '.grao-temp-20261206-101010-cd34.db'), 'resto')
    const s = run()
    expect(s.ok).toBe(true)
    expect(readdirSync(dir).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
    expect(readdirSync(join(dir, 'backups')).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
  })
  test('banco antigo é copiado antes de migrar', () => {
    seedGraoFile(live)
    const v2: Migration = { version: SCHEMA_VERSION + 1, up: (db) => db.exec('CREATE TABLE extra (a)') }
    const s = run([...MIGRATIONS, v2])
    expect(s.ok).toBe(true)
    const copy = join(dir, 'backups', `pre-migracao-v${SCHEMA_VERSION}.db`)
    expect(existsSync(copy)).toBe(true)
    const raw = new DatabaseSync(copy, { readOnly: true })
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    expect(raw.prepare('SELECT COUNT(*) n FROM transactions').get()).toEqual({ n: 3 })
    raw.close()
  })
})

describe('falhas', () => {
  test('banco corrompido: startup não apaga e lista as cópias', () => {
    seedGraoFile(live)
    const ok = run()
    if (!ok.ok) throw new Error('devia abrir')
    ok.db.close(); started.pop()
    writeFileSync(join(dir, 'grao.db'), 'isto não é um banco')
    const s = startup(dir, now)
    expect(s).toMatchObject({ ok: false, reason: 'corrompido' })
    expect(readFileSync(join(dir, 'grao.db'), 'utf8')).toBe('isto não é um banco')
    if (s.ok) return
    expect(s.autoBackups).toEqual([{ path: join(dir, 'backups', 'auto-2026-12-07.db'), date: '2026-12-07' }])
  })
  test('banco com páginas estragadas é corrompido e fica intacto', () => {
    seedGraoFile(live)
    const db = box.open(live)
    for (let i = 0; i < 300; i++) db.run('INSERT INTO accounts (name, type) VALUES (?, ?)', `conta ${i} `.repeat(30), 'corrente')
    db.close()
    const bytes = readFileSync(live)
    for (let i = 4096 * 4; i < 4096 * 8; i++) bytes[i] = 0x41
    writeFileSync(live, bytes)
    const before = hash(live)
    expect(run()).toMatchObject({ ok: false, reason: 'corrompido' })
    expect(hash(live)).toBe(before)
  })
  test('banco feito por versão mais nova: migracao, arquivo idêntico', () => {
    rawSqlite(live, newerSql)
    const before = hash(live)
    const s = run()
    expect(s).toMatchObject({ ok: false, reason: 'migracao' })
    if (!s.ok) expect(s.detail).toContain('feito por uma versão mais nova do Grão')
    expect(hash(live)).toBe(before)
  })
  test('sqlite de outro programa no lugar do banco: não é carimbado nem alterado', () => {
    rawSqlite(live, 'CREATE TABLE notas (id INTEGER PRIMARY KEY, texto TEXT); INSERT INTO notas (texto) VALUES (\'oi\');')
    const before = hash(live)
    const s = run()
    expect(s).toMatchObject({ ok: false, reason: 'corrompido' })
    if (!s.ok) expect(s.detail).toMatch(/não é um banco do Grão/)
    expect(hash(live)).toBe(before)
    const raw = new DatabaseSync(live, { readOnly: true })
    expect(raw.prepare('PRAGMA application_id').get()).toEqual({ application_id: 0 })
    raw.close()
  })
  test('migração que falha: migracao, banco intacto, cópia pré-migração guardada', () => {
    seedGraoFile(live)
    const bad: Migration = { version: SCHEMA_VERSION + 1, up: () => { throw new Error('quebrou') } }
    const s = run([...MIGRATIONS, bad])
    expect(s).toMatchObject({ ok: false, reason: 'migracao' })
    const raw = new DatabaseSync(live, { readOnly: true })
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    raw.close()
    expect(existsSync(join(dir, 'backups', `pre-migracao-v${SCHEMA_VERSION}.db`))).toBe(true)
  })
  test('arquivo vazio (zero bytes) vira banco novo', () => {
    writeFileSync(live, '')
    expect(run().ok).toBe(true)
  })
})

test('a pasta de dados é criada se faltar', () => {
  dir = join(box.dir, 'nova', 'pasta')
  expect(run().ok).toBe(true)
  expect(readdirSync(dir)).toContain('grao.db')
})
