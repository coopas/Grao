import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openDb, type Db } from '../../../src/main/db/connection'
import { APP_ID, migrate, SCHEMA_VERSION } from '../../../src/main/db/migrate'
import { migration001 } from '../../../src/main/db/migrations/001-init'
import { COLUMN_SPEC } from '../../../src/main/backup/columns'
import { exportBackup } from '../../../src/main/backup/export'
import { BackupRefusedError, importBackup, inspectBackup, NOT_GRAO_SHAPE } from '../../../src/main/backup/import'
import { recoverFromBackup } from '../../../src/main/backup/recover'
import { ExpectedError } from '../../../src/main/repo/errors'
import { referenceSchema, schemaOf, schemaProblem, structureProblem } from '../../../src/main/db/schema'
import { migration002AtCf61eab } from '../db/fixtures/migration-002-cf61eab'
import { createAccount, listAccounts } from '../../../src/main/repo/accounts'
import { createCard } from '../../../src/main/repo/cards'
import { createRecurrence, listRecurrences, removeRecurrence } from '../../../src/main/repo/recurrences'
import { DETAIL, startup } from '../../../src/main/startup'
import { listCategories } from '../../../src/main/repo/categories'
import { allTransactions, createTransaction } from '../../../src/main/repo/transactions'
import { accountBalance, totalBalance } from '../../../src/core/balances'
import { monthFigures, netWorthSeries, periodSummary, spendingByCategory } from '../../../src/core/summary'
import { periodRange } from '../../../src/shared/dates'
import { REFUSAL_TEXT } from '../../../src/shared/backup'
import type { Transaction } from '../../../src/shared/types'
import { hash, makeSandbox, rawSqlite, seedCardsDb } from './helpers'

// Compatibilidade entre versões do esquema, com arquivos de verdade: um backup feito pela primeira entrega
// (esquema 1) abre no app de hoje; um backup mais novo que o app é recusado sem tocar em nada.

let box: ReturnType<typeof makeSandbox>
let livePath: string
let v1File: string
const now = new Date(2026, 11, 8, 10, 0, 0)
const TODAY = '2026-12-08'

/**
 * O que a primeira entrega gravava (SQL direto, porque o código de hoje já escreve no esquema 2): contas
 * (uma arquivada, com saldo inicial negativo), subcategoria e categoria arquivada, despesas, receitas e
 * transferências pagas e pendentes, ids com buraco, etiquetas (uma sem uso) e uma preferência.
 */
function seedV1(db: Db): void {
  db.exec(`
    INSERT INTO accounts (id, name, type, initial_balance_cents, archived) VALUES
      (1, 'Conta A', 'corrente', 150000, 0), (2, 'Conta B', 'poupanca', 0, 0), (3, 'Antiga', 'dinheiro', -500, 1);
    INSERT INTO categories (id, name, kind, parent_id, art_key, archived) VALUES
      (33, 'Feira', 'despesa', 1, NULL, 0), (34, 'Velha', 'despesa', NULL, 'categorias/outros-despesa', 1);
    INSERT INTO tags (id, name) VALUES (1, 'Casa'), (2, 'Mercado'), (3, 'Viagem'), (4, 'sem uso');
    INSERT INTO settings (key, value) VALUES ('nino.silenciado', 'false'), ('movimento', 'reduzido');
    INSERT INTO transactions (id, kind, status, date, amount_cents, account_id, dest_account_id, category_id, description, notes, created_at, updated_at) VALUES
      (1, 'despesa', 'pago', '2026-11-03', 1500, 1, NULL, 1, 'Padaria', 'pão e leite', '2026-11-03 10:00:00', '2026-11-04 08:00:00'),
      (2, 'receita', 'pago', '2026-11-05', 500000, 1, NULL, 25, 'Salário', '', '2026-11-05 09:00:00', '2026-11-05 09:00:00'),
      (3, 'transferencia', 'pago', '2026-11-06', 20000, 1, 2, NULL, 'Reserva', '', '2026-11-06 09:00:00', '2026-11-06 09:00:00'),
      (5, 'despesa', 'pendente', '2026-12-20', 9900, 1, NULL, 33, 'Feira do mês', '', '2026-11-07 09:00:00', '2026-11-08 09:00:00'),
      (6, 'receita', 'pendente', '2026-12-25', 3000, 2, NULL, 26, 'Freela', 'nota', '2026-11-07 09:00:00', '2026-11-07 09:00:00'),
      (7, 'transferencia', 'pendente', '2026-12-26', 700, 2, 3, NULL, '', '', '2026-11-07 09:00:00', '2026-11-07 09:00:00'),
      (8, 'despesa', 'pago', '2026-10-01', 4200, 3, NULL, 34, 'Antiga', '', '2026-10-01 09:00:00', '2026-10-02 09:00:00'),
      (9, 'despesa', 'pendente', '2026-11-28', 2500, 3, NULL, 2, 'Pendente na arquivada', '', '2026-11-28 09:00:00', '2026-11-28 09:00:00'),
      (10, 'despesa', 'pago', '2026-11-10', 12345, 2, NULL, 2, 'Jantar', '', '2026-11-10 21:00:00', '2026-11-10 21:00:00'),
      (11, 'receita', 'pago', '2026-12-05', 480000, 1, NULL, 25, 'Salário', '', '2026-12-05 09:00:00', '2026-12-05 09:00:00'),
      (12, 'despesa', 'pago', '2026-12-06', 8640, 1, NULL, 33, 'Feira', '', '2026-12-06 09:00:00', '2026-12-06 09:00:00');
    INSERT INTO transaction_tags (transaction_id, tag_id) VALUES (1, 1), (1, 2), (5, 2), (8, 1), (8, 3), (10, 3), (12, 2);
  `)
}

/** Lançamentos de um banco v1 no formato de hoje (as colunas de cartão vazias), como a v1 os lia. */
function v1Transactions(db: Db): Transaction[] {
  const tags = new Map<number, string[]>()
  for (const r of db.all<{ id: number; name: string }>(
    'SELECT tt.transaction_id AS id, g.name FROM transaction_tags tt JOIN tags g ON g.id = tt.tag_id ORDER BY g.name'
  )) tags.set(r.id, [...(tags.get(r.id) ?? []), r.name])
  return db.all<{ id: number; kind: Transaction['kind']; status: Transaction['status']; date: string; amount_cents: number
    account_id: number; dest_account_id: number | null; category_id: number | null; description: string; notes: string }>(
    'SELECT * FROM transactions ORDER BY date DESC, id DESC'
  ).map((r) => ({
    id: r.id, kind: r.kind, status: r.status, date: r.date, amountCents: r.amount_cents, accountId: r.account_id, cardId: null,
    destAccountId: r.dest_account_id, destCardId: null, invoiceId: null, invoiceMoved: false, installment: null, recurrence: null,
    categoryId: r.category_id, description: r.description, notes: r.notes, tags: tags.get(r.id) ?? []
  }))
}

/** Saldos e números de cada mês pelas regras puras (as mesmas do Início), de outubro a janeiro. */
function figures(db: Db, txs: Transaction[]) {
  const accounts = listAccounts(db)
  const categories = listCategories(db)
  const hiddenAccounts = new Set(accounts.filter((a) => a.archived).map((a) => a.id))
  const days = ['2026-10-31', '2026-11-15', '2026-11-30', TODAY, '2026-12-31', '2027-01-31']
  return {
    balances: days.map((d) => [d, accounts.map((a) => accountBalance(a, txs, d)), totalBalance(accounts, txs, d)]),
    months: ['2026-10-15', '2026-11-15', '2026-12-15'].map((ref) => {
      const range = periodRange('mes', ref)
      return [ref, periodSummary(txs, range), spendingByCategory(txs, categories, range)]
    }),
    netWorth: netWorthSeries(accounts, txs, 6, TODAY),
    month: monthFigures({ txs, recurrences: [], invoices: [], today: TODAY, hiddenAccounts })
  }
}

const userVersion = (path: string) => {
  const raw = new DatabaseSync(path, { readOnly: true })
  try {
    return (raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
  } finally {
    raw.close()
  }
}

beforeEach(() => {
  box = makeSandbox()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  livePath = join(box.dir, 'grao.db')
  // O computador de hoje: dados v2, com cartão.
  const live = openDb(livePath)
  migrate(live)
  seedCardsDb(live)
  live.close()
  // O backup feito pela primeira entrega: banco só com a migração 1, exportado do mesmo jeito (VACUUM INTO).
  const oldDb = openDb(join(box.dir, 'grao-v1.db'))
  migrate(oldDb, [migration001])
  seedV1(oldDb)
  v1File = join(box.dir, 'grao-backup-2026-11-30.grao')
  exportBackup(oldDb, v1File)
  oldDb.close()
})
afterEach(() => {
  box.cleanup()
  vi.restoreAllMocks()
})

describe('backup da versão 1 no app de hoje', () => {
  test('backup da versão 1 com etiquetas importa e chega à 2 sem perder nada', () => {
    expect(inspectBackup(v1File)).toMatchObject({ ok: true, info: { schemaVersion: 1, transactions: 11, accounts: 3 } })
    // Lido numa cópia: abrir o próprio backup pelo app ligaria o WAL nele.
    const reading = join(box.dir, 'leitura-v1.db')
    writeFileSync(reading, readFileSync(v1File))
    const v1 = box.open(reading)
    const v1Rows = v1Transactions(v1)
    const before = {
      accounts: listAccounts(v1), categories: listCategories(v1),
      tags: v1.all('SELECT * FROM tags ORDER BY id'), settings: v1.all('SELECT * FROM settings ORDER BY key'),
      stamps: v1.all('SELECT id, created_at, updated_at FROM transactions ORDER BY id'),
      figures: figures(v1, v1Rows)
    }
    v1.close()

    const { safetyCopy } = importBackup({ livePath, backupPath: v1File, backupsDir: box.backupsDir, now })
    const db = box.open(livePath)
    expect(db.get<{ user_version: number }>('PRAGMA user_version')!.user_version).toBe(2)
    const after = allTransactions(db)
    expect(after.map((t) => [t.id, t.tags])).toEqual(v1Rows.map((t) => [t.id, t.tags]))
    expect(after).toEqual(v1Rows) // cada campo, e as colunas novas vazias
    expect(listAccounts(db)).toEqual(before.accounts)
    expect(listCategories(db)).toEqual(before.categories)
    expect(db.all('SELECT * FROM tags ORDER BY id')).toEqual(before.tags)
    expect(db.all('SELECT * FROM settings ORDER BY key')).toEqual(before.settings)
    expect(db.all('SELECT id, created_at, updated_at FROM transactions ORDER BY id')).toEqual(before.stamps)
    expect(db.all('SELECT * FROM cards')).toEqual([])
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
    expect(db.all('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }])
    // Cada saldo e cada número do mês iguais ao que a v1 mostrava.
    expect(figures(db, after)).toEqual(before.figures)
    expect(before.figures.month.toPayCents).toBeGreaterThan(0)
    expect(before.figures.months[1][1]).toEqual({ incomeCents: 500000, expenseCents: 1500 + 12345 })
    // A cópia de segurança guardou os dados v2 com cartão.
    expect(allTransactions(box.open(safetyCopy)).some((t) => t.cardId !== null)).toBe(true)
  })

  test('o arquivo do backup v1 não muda ao ser importado', () => {
    const before = hash(v1File)
    importBackup({ livePath, backupPath: v1File, backupsDir: box.backupsDir, now })
    expect(hash(v1File)).toBe(before)
    expect(userVersion(v1File)).toBe(1)
  })

  test('banco v1 aberto pelo app novo guarda a cópia pré-migração v1 e migra', () => {
    const dataDir = join(box.dir, 'pasta-v1')
    // A pasta de dados da primeira entrega: o próprio backup v1 no lugar do banco.
    mkdirSync(dataDir)
    writeFileSync(join(dataDir, 'grao.db'), readFileSync(v1File))
    const s = startup(dataDir, now)
    expect(s.ok).toBe(true)
    if (!s.ok) return
    try {
      expect(s.db.get('PRAGMA user_version')).toEqual({ user_version: 2 })
      expect(allTransactions(s.db)).toHaveLength(11)
    } finally {
      s.db.close()
    }
    const copies = readdirSync(join(dataDir, 'backups')).filter((f) => f.startsWith('pre-migracao-v1-'))
    expect(copies).toHaveLength(1)
    expect(userVersion(join(dataDir, 'backups', copies[0]))).toBe(1)
  })
})

describe('arquivos que não podem entrar: recusados sem tocar nos dados atuais', () => {
  /** Importa e devolve o erro; confere que o banco vivo ficou idêntico. */
  function refused(backupPath: string): unknown {
    const before = hash(livePath)
    let error: unknown = null
    try {
      importBackup({ livePath, backupPath, backupsDir: box.backupsDir, now })
    } catch (e) {
      error = e
    }
    expect(error).not.toBeNull()
    expect(hash(livePath)).toBe(before)
    expect(readdirSync(box.dir).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
    return error
  }

  test('backup feito numa versão mais nova (um v2 de verdade carimbado como 3): mensagem clara, nada muda', () => {
    const newer = join(box.dir, 'nova.grao')
    exportBackup(box.open(livePath), newer)
    const raw = new DatabaseSync(newer)
    raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`)
    raw.close()
    expect(inspectBackup(newer)).toEqual({ ok: false, reason: 'versao-mais-nova' })
    const e = refused(newer)
    expect(e).toBeInstanceOf(BackupRefusedError)
    expect((e as Error).message).toBe('Este backup foi feito numa versão mais nova do Grão. Atualize o app para abrir.')
    expect(REFUSAL_TEXT['versao-mais-nova']).toBe((e as Error).message)
    expect(readdirSync(box.backupsDir)).toEqual([])
  })

  test('backup com páginas estragadas: corrompido, nada muda', () => {
    const bad = join(box.dir, 'estragado.grao')
    const db = box.open(livePath)
    for (let i = 0; i < 300; i++) db.run('INSERT INTO tags (name) VALUES (?)', `etiqueta ${i} `.repeat(30))
    exportBackup(db, bad)
    db.close()
    const bytes = readFileSync(bad)
    for (let i = 4096 * 3; i < 4096 * 6; i++) bytes[i] = 0x41
    writeFileSync(bad, bytes)
    expect(inspectBackup(bad)).toEqual({ ok: false, reason: 'corrompido' })
    expect((refused(bad) as BackupRefusedError).reason).toBe('corrompido')
    expect(readdirSync(box.backupsDir)).toEqual([])
  })

  test('backup cortado no meio (cópia que não terminou): recusado, nada muda', () => {
    const cut = join(box.dir, 'cortado.grao')
    const db = box.open(livePath)
    for (let i = 0; i < 300; i++) db.run('INSERT INTO tags (name) VALUES (?)', `etiqueta ${i} `.repeat(30))
    exportBackup(db, join(box.dir, 'inteiro.grao'))
    db.close()
    const whole = readFileSync(join(box.dir, 'inteiro.grao'))
    writeFileSync(cut, whole.subarray(0, Math.floor(whole.length / 2)))
    const inspected = inspectBackup(cut)
    expect(inspected.ok).toBe(false)
    expect(refused(cut)).toBeInstanceOf(BackupRefusedError)
    expect(readdirSync(box.backupsDir)).toEqual([])
    // Só o cabeçalho também não passa.
    writeFileSync(cut, whole.subarray(0, 100))
    expect(inspectBackup(cut).ok).toBe(false)
    expect(refused(cut)).toBeInstanceOf(BackupRefusedError)
  })

  test('arquivo que não é um backup do Grão (texto, outro SQLite): recusado, nada muda', () => {
    const txt = join(box.dir, 'planilha.grao')
    writeFileSync(txt, 'data;valor\r\n01/12/2026;10,00\r\n')
    expect((refused(txt) as BackupRefusedError).reason).toBe('ilegivel')
    const other = join(box.dir, 'outro.sqlite')
    rawSqlite(other, 'CREATE TABLE notas (id INTEGER PRIMARY KEY, texto TEXT);')
    expect((refused(other) as BackupRefusedError).reason).toBe('nao-e-grao')
    expect(readdirSync(box.backupsDir)).toEqual([])
  })

  test('backup v1 cuja migração falha no meio: os dados atuais ficam iguais e a cópia de antes de importar existe', () => {
    // Um v1 mexido de fora: lançamento de uma conta que não existe. Passa na inspeção (é do Grão, íntegro),
    // mas a migração 2 quebra depois de já ter criado as tabelas novas.
    const broken = join(box.dir, 'quebrado.grao')
    const db = openDb(broken)
    migrate(db, [migration001])
    db.exec('PRAGMA foreign_keys = OFF')
    seedV1(db)
    db.run("INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id) VALUES ('despesa', 'pago', '2026-12-01', 100, 99, 1)")
    db.exec('PRAGMA journal_mode = DELETE')
    db.close()
    expect(inspectBackup(broken)).toMatchObject({ ok: true, info: { schemaVersion: 1 } })
    const reader = box.open(livePath)
    const liveBefore = allTransactions(reader)
    reader.close()
    const e = refused(broken)
    expect((e as Error).message).toMatch(/não foi possível atualizar este backup/i)
    expect((e as Error).message).toMatch(/não foram alterados/)
    expect(allTransactions(box.open(livePath))).toEqual(liveBefore)
    const copies = readdirSync(box.backupsDir).filter((f) => f.startsWith('pre-importacao-'))
    expect(copies).toEqual(['pre-importacao-20261208-100000.db'])
    expect(allTransactions(box.open(join(box.backupsDir, copies[0])))).toEqual(liveBefore)
    expect(userVersion(broken)).toBe(1)
  })

  test('recuperar de uma cópia v1 cuja migração falha: a frase da migração, com código, e o arquivo de dados fica como estava', () => {
    const broken = join(box.dir, 'quebrado-recuperacao.grao')
    const db = openDb(broken)
    migrate(db, [migration001])
    db.exec('PRAGMA foreign_keys = OFF')
    seedV1(db)
    db.run("INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id) VALUES ('despesa', 'pago', '2026-12-01', 100, 99, 1)")
    db.exec('PRAGMA journal_mode = DELETE')
    db.close()
    const before = hash(livePath)
    let error: unknown = null
    try {
      recoverFromBackup({ livePath, backupPath: broken, now, prefix: 'corrompido' })
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(ExpectedError)
    expect((error as ExpectedError).codes).toEqual(['migracao'])
    expect((error as Error).message).toBe('Não foi possível atualizar este backup para esta versão do Grão. Os seus dados atuais não foram alterados.')
    expect(hash(livePath)).toBe(before)
    expect(readdirSync(box.dir).some((f) => f.startsWith('corrompido-'))).toBe(false)
  })
})

test('banco de outra origem com o carimbo do Grão e versão 0 continua sendo migrado do zero', () => {
  const old = join(box.dir, 'zero.grao')
  rawSqlite(old, `PRAGMA application_id = ${APP_ID}; PRAGMA user_version = 0;`)
  importBackup({ livePath, backupPath: old, backupsDir: box.backupsDir, now })
  expect(userVersion(livePath)).toBe(SCHEMA_VERSION)
})

describe('forma do banco: carimbo e versão do Grão não bastam', () => {
  /** Um backup v2 de verdade, mexido de fora com `sql`. */
  function forged(name: string, sql: string): string {
    const path = join(box.dir, name)
    const db = box.open(livePath)
    exportBackup(db, path)
    db.close()
    rawSqlite(path, sql)
    return path
  }
  const cases: [string, () => string][] = [
    ['só uma tabela estranha (sem nenhuma do Grão)', () => {
      const path = join(box.dir, 'lixo.grao')
      rawSqlite(path, `PRAGMA application_id = ${APP_ID}; PRAGMA user_version = ${SCHEMA_VERSION}; CREATE TABLE lixo (x);`)
      return path
    }],
    ['uma tabela do Grão faltando', () => forged('sem-tabela.grao', 'DROP TABLE recurrence_amounts')],
    ['uma coluna faltando', () => forged('sem-coluna.grao', 'ALTER TABLE cards DROP COLUMN art_key')],
    ['um gatilho a mais', () => forged('gatilho.grao', 'CREATE TRIGGER evil AFTER INSERT ON tags BEGIN DELETE FROM transaction_tags; END')],
    ['uma visão a mais', () => forged('visao.grao', 'CREATE VIEW v AS SELECT * FROM accounts')],
    ['uma tabela a mais', () => forged('tabela.grao', 'CREATE TABLE extra (x)')],
    ['um índice a mais', () => forged('indice.grao', 'CREATE INDEX idx_extra ON tags (name)')]
  ]
  test.each(cases)('backup com %s é recusado e os dados atuais ficam iguais', (_, make) => {
    const path = make()
    const before = hash(livePath)
    let error: unknown = null
    try {
      importBackup({ livePath, backupPath: path, backupsDir: box.backupsDir, now })
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(BackupRefusedError)
    expect((error as BackupRefusedError).reason).toBe('nao-e-grao')
    expect((error as Error).message).toBe(NOT_GRAO_SHAPE)
    expect(hash(livePath)).toBe(before)
    expect(readdirSync(box.dir).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
  })

  test('backup v2 de verdade e backup v1 migrado têm a mesma forma do app', () => {
    const v2 = join(box.dir, 'v2.grao')
    const live = box.open(livePath)
    exportBackup(live, v2)
    live.close()
    expect(() => importBackup({ livePath, backupPath: v2, backupsDir: box.backupsDir, now })).not.toThrow()
    expect(() => importBackup({ livePath, backupPath: v1File, backupsDir: box.backupsDir, now: new Date(2026, 11, 8, 10, 0, 1) })).not.toThrow()
    const db = box.open(livePath)
    expect(schemaProblem(db)).toBeNull()
    expect(schemaOf(db)).toEqual(referenceSchema())
  })

  test.each([
    ['gatilho a mais', 'CREATE TRIGGER evil AFTER INSERT ON tags BEGIN DELETE FROM transaction_tags; END'],
    ['tabela faltando', 'DROP TABLE recurrence_amounts']
  ])('arquivo de dados com %s: a abertura vai para a recuperação, sem apagar nem mudar o arquivo', (_, sql) => {
    const dataDir = join(box.dir, 'pasta')
    mkdirSync(dataDir)
    const path = join(dataDir, 'grao.db')
    const live = box.open(livePath)
    exportBackup(live, path)
    live.close()
    rawSqlite(path, sql)
    const before = hash(path)
    const s = startup(dataDir, now)
    expect(s).toMatchObject({ ok: false, reason: 'corrompido', detail: DETAIL.wrongShape })
    expect(hash(path)).toBe(before)
  })

  test('arquivo de dados só com uma tabela estranha e o carimbo do Grão: recuperação, não um app que falha em toda tela', () => {
    const dataDir = join(box.dir, 'pasta-lixo')
    mkdirSync(dataDir)
    rawSqlite(join(dataDir, 'grao.db'), `PRAGMA application_id = ${APP_ID}; PRAGMA user_version = ${SCHEMA_VERSION}; CREATE TABLE lixo (x);`)
    expect(startup(dataDir, now)).toMatchObject({ ok: false, reason: 'corrompido' })
  })

  /** Gatilho com nome de objeto interno (`sqlite_evil`), posto direto em `sqlite_master` como faria um arquivo mexido. */
  const SQLITE_EVIL = `PRAGMA writable_schema = ON;
    INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql) VALUES ('trigger', 'sqlite_evil', 'tags', 0,
      'CREATE TRIGGER sqlite_evil AFTER INSERT ON tags BEGIN DELETE FROM transaction_tags; END');
    PRAGMA writable_schema = OFF;`

  test('gatilho com nome "sqlite_" posto pelo writable_schema: o backup é recusado e os dados atuais ficam iguais', () => {
    const path = forged('sqlite-evil.grao', SQLITE_EVIL)
    // O gatilho está mesmo no arquivo (e funcionaria se entrasse).
    const raw = new DatabaseSync(path, { readOnly: true })
    expect(raw.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all()).toEqual([{ name: 'sqlite_evil' }])
    raw.close()
    const before = hash(livePath)
    expect(() => importBackup({ livePath, backupPath: path, backupsDir: box.backupsDir, now })).toThrow(NOT_GRAO_SHAPE)
    expect(hash(livePath)).toBe(before)
  })

  test('arquivo de dados com o gatilho "sqlite_evil": a abertura vai para a recuperação', () => {
    const dataDir = join(box.dir, 'pasta-evil')
    mkdirSync(dataDir)
    const live = box.open(livePath)
    exportBackup(live, join(dataDir, 'grao.db'))
    live.close()
    rawSqlite(join(dataDir, 'grao.db'), SQLITE_EVIL)
    expect(startup(dataDir, now)).toMatchObject({ ok: false, reason: 'corrompido', detail: DETAIL.wrongShape })
  })

  describe('banco feito por uma versão de desenvolvimento com outro texto na migração 2 (cf61eab)', () => {
    /** Pasta com um banco migrado pelo texto antigo da migração 2, com dados de cartão. */
    function oldBuildFile(path: string): void {
      const db = openDb(path)
      migrate(db, [migration001, migration002AtCf61eab])
      const conta = createAccount(db, { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000 })
      const card = createCard(db, { name: 'Nubank', limitCents: 0, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
      createTransaction(db, {
        kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 9_000, accountId: null, cardId: card.id, destAccountId: null,
        categoryId: 1, description: 'Antiga', notes: '', tags: ['x'], installments: 3
      })
      db.close()
    }

    test('a estrutura é a do Grão; só o texto difere', () => {
      const path = join(box.dir, 'antigo.db')
      oldBuildFile(path)
      const db = box.open(path)
      expect(structureProblem(db)).toBeNull()
      expect(schemaProblem(db)).not.toBeNull()
    })

    test('a pasta de dados dessa versão abre normalmente', () => {
      const dataDir = join(box.dir, 'pasta-antiga')
      mkdirSync(dataDir)
      oldBuildFile(join(dataDir, 'grao.db'))
      const s = startup(dataDir, now)
      expect(s.ok).toBe(true)
      if (s.ok) {
        expect(allTransactions(s.db).filter((t) => t.installment)).toHaveLength(3)
        s.db.close()
      }
    })

    test('o backup dessa versão é importado e sai com as restrições de hoje (o esquema do app, texto igual)', () => {
      const path = join(box.dir, 'antigo.grao')
      oldBuildFile(path)
      importBackup({ livePath, backupPath: path, backupsDir: box.backupsDir, now })
      const db = box.open(livePath)
      expect(allTransactions(db).map((t) => t.description)).toEqual(['Antiga', 'Antiga', 'Antiga'])
      expect(schemaOf(db)).toEqual(referenceSchema())
    })
  })

  test('diferença só de espaços ou comentário no texto do esquema: abre e importa', () => {
    const path = forged('comentario.grao', `PRAGMA writable_schema = ON;
      UPDATE sqlite_master SET sql = replace(sql, 'name TEXT NOT NULL UNIQUE', 'name   TEXT /* nome da etiqueta */  NOT NULL UNIQUE')
        WHERE name = 'tags';
      PRAGMA writable_schema = OFF;`)
    const raw = new DatabaseSync(path, { readOnly: true })
    expect((raw.prepare("SELECT sql FROM sqlite_master WHERE name = 'tags'").get() as { sql: string }).sql).toContain('/* nome da etiqueta */')
    raw.close()
    const dataDir = join(box.dir, 'pasta-comentario')
    mkdirSync(dataDir)
    writeFileSync(join(dataDir, 'grao.db'), readFileSync(path))
    const s = startup(dataDir, now)
    expect(s.ok).toBe(true)
    if (s.ok) s.db.close()
    expect(() => importBackup({ livePath, backupPath: path, backupsDir: box.backupsDir, now })).not.toThrow()
  })
})

test('depois de importar um backup v1, o primeiro grupo de parcelas e a primeira conta fixa novos ficam acima de todo id', () => {
  importBackup({ livePath, backupPath: v1File, backupsDir: box.backupsDir, now })
  const db = box.open(livePath)
  expect(db.get("SELECT 1 FROM settings WHERE key LIKE 'interno.%'")).toBeUndefined()
  const maxTx = db.get<{ n: number }>('SELECT MAX(id) AS n FROM transactions')!.n
  const card = createCard(db, { name: 'Novo', limitCents: 0, closingDay: 10, dueDay: 20, payAccountId: 1, artKey: null })
  const compra = createTransaction(db, {
    kind: 'despesa', status: 'pago', date: '2026-12-08', amountCents: 3_000, accountId: null, cardId: card.id, destAccountId: null,
    categoryId: 1, description: 'Primeira parcelada', notes: '', tags: [], installments: 3
  })
  expect(compra.installment!.group).toBeGreaterThan(maxTx)
  const fixa = createRecurrence(db, {
    kind: 'despesa', accountId: 1, cardId: null, destAccountId: null, categoryId: 1, description: 'Primeira fixa', notes: '',
    unit: 'mes', every: 1, startDate: '2026-12-08', endDate: null, auto: true, amountCents: 100
  }, TODAY)
  expect(fixa.id).toBe(1) // nenhuma recorrência antes
  expect(Number(db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'interno.proximaRecorrencia'")!.value)).toBe(2)
})

describe('importar os dados, não o esquema: o arquivo mexido sai com as regras de hoje', () => {
  /** Um backup v2 de verdade (dos dados de agora), mexido de fora com `sql`; confere que a mexida pegou. */
  function tampered(name: string, sql: string, took?: (raw: DatabaseSync) => boolean): string {
    const path = join(box.dir, name)
    const db = box.open(livePath)
    exportBackup(db, path)
    db.close()
    rawSqlite(path, sql)
    if (took) {
      const raw = new DatabaseSync(path, { readOnly: true })
      try {
        expect(took(raw)).toBe(true)
      } finally {
        raw.close()
      }
    }
    return path
  }
  const sqlOf = (raw: DatabaseSync, name: string) => (raw.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(name) as { sql: string }).sql
  const importIt = (path: string) => importBackup({ livePath, backupPath: path, backupsDir: box.backupsDir, now })
  /** Importa e confere que foi recusado com a mensagem dos dados ilegíveis, sem mexer no banco vivo. */
  function refusedData(path: string, words: string): void {
    const before = hash(livePath)
    let error: unknown = null
    try {
      importIt(path)
    } catch (e) {
      error = e
    }
    expect((error as Error)?.message).toBe(`Este backup tem dados que o Grão não consegue ler (${words}). Os seus dados atuais não foram alterados.`)
    expect(hash(livePath)).toBe(before)
    expect(readdirSync(box.dir).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
  }
  const writable = (body: string) => `PRAGMA writable_schema = ON; ${body}; PRAGMA writable_schema = OFF;`

  test('backup legítimo: o banco que entra tem o esquema do app, texto igual, e as mesmas linhas', () => {
    const path = tampered('legitimo.grao', 'SELECT 1')
    const before = box.open(livePath)
    const rows = allTransactions(before)
    const settings = before.all('SELECT * FROM settings ORDER BY key')
    before.close()
    importIt(path)
    const db = box.open(livePath)
    expect(schemaOf(db)).toEqual(referenceSchema())
    expect(allTransactions(db)).toEqual(rows)
    expect(db.all('SELECT * FROM settings ORDER BY key')).toEqual(settings)
    expect(db.get<{ application_id: number }>('PRAGMA application_id')!.application_id).toBe(APP_ID)
  })

  test('(1) ON DELETE SET NULL trocado por CASCADE: volta SET NULL; excluir a conta fixa guarda as cobranças pagas', () => {
    const path = tampered('cascade.grao', writable("UPDATE sqlite_master SET sql = replace(sql, 'ON DELETE SET NULL', 'ON DELETE CASCADE') WHERE name = 'transactions'"),
      (raw) => sqlOf(raw, 'transactions').includes('ON DELETE CASCADE'))
    importIt(path)
    const db = box.open(livePath)
    expect(schemaOf(db)).toEqual(referenceSchema())
    const aluguel = listRecurrences(db, TODAY).find((r) => r.description === 'Aluguel')!
    const paid = allTransactions(db).filter((t) => t.recurrence?.id === aluguel.id && t.status === 'pago')
    expect(paid).toHaveLength(4)
    removeRecurrence(db, aluguel.id, false)
    const left = allTransactions(db).filter((t) => paid.some((p) => p.id === t.id))
    expect(left).toHaveLength(4)
    expect(left.every((t) => t.recurrence === null)).toBe(true)
  })

  test('(2) CHECK tirado e só linhas válidas: importa e o banco volta a ter o CHECK', () => {
    const path = tampered('sem-check.grao', writable("UPDATE sqlite_master SET sql = replace(sql, 'CHECK (archived IN (0, 1))', '') WHERE name = 'cards'"),
      (raw) => !sqlOf(raw, 'cards').includes('archived IN ('))
    importIt(path)
    const db = box.open(livePath)
    expect(schemaOf(db)).toEqual(referenceSchema())
    expect(() => db.run('UPDATE cards SET archived = 5')).toThrow(/CHECK/)
  })

  test('(2) CHECK tirado e uma linha que ele recusava: recusado com a mensagem, nada muda', () => {
    const path = tampered('check-violado.grao', writable("UPDATE sqlite_master SET sql = replace(sql, 'CHECK (archived IN (0, 1))', '') WHERE name = 'cards'") +
      ' PRAGMA ignore_check_constraints = ON; UPDATE cards SET archived = 5 WHERE id = 1;')
    refusedData(path, 'cartões')
  })

  test.each([
    ['lançamento com conta e cartão ao mesmo tempo', 'UPDATE transactions SET account_id = 1 WHERE id = (SELECT MIN(id) FROM transactions WHERE card_id IS NOT NULL)'],
    ['cobrança pendente no cartão', "UPDATE transactions SET status = 'pendente' WHERE id = (SELECT MIN(id) FROM transactions WHERE card_id IS NOT NULL)"],
    ['parcela 30 de 99', 'UPDATE transactions SET installment_number = 30, installment_count = 99 WHERE id = (SELECT MIN(id) FROM transactions WHERE installment_group IS NOT NULL)'],
    ['data que não existe', "UPDATE recurrences SET start_date = '2026-02-30' WHERE id = (SELECT MIN(id) FROM recurrences)"]
  ])('arquivo estragado com %s (o esquema dele não recusa mais): recusado com a mensagem', (what, sql) => {
    const path = tampered(`estragado-${what.length}.grao`, `PRAGMA ignore_check_constraints = ON; ${sql};`)
    refusedData(path, sql.includes('recurrences') ? 'contas fixas' : 'lançamentos')
  })

  // Revisão final: cada coluna de cada tabela tem um tipo declarado (texto, inteiro, data real, mês, conjunto de
  // valores, centavos); o que não bate recusa o backup inteiro antes da troca, mesmo que o esquema do arquivo
  // (afinidade de coluna, CHECK frouxo) o tenha aceitado.
  test.each([
    ['valor em texto', "UPDATE transactions SET amount_cents = 'abc' WHERE id = (SELECT MIN(id) FROM transactions)", 'lançamentos'],
    ['valor quebrado', 'UPDATE transactions SET amount_cents = 10.5 WHERE id = (SELECT MIN(id) FROM transactions)', 'lançamentos'],
    ['data que não é data', "UPDATE transactions SET date = 'zzz' WHERE id = (SELECT MIN(id) FROM transactions)", 'lançamentos'],
    ['data que não existe no calendário', "UPDATE transactions SET date = '2026-02-30' WHERE id = (SELECT MIN(id) FROM transactions)", 'lançamentos'],
    ['bytes na descrição', "UPDATE transactions SET description = X'00FF' WHERE id = (SELECT MIN(id) FROM transactions)", 'lançamentos'],
    ['bytes no nome da conta fixa', "UPDATE recurrences SET description = X'41' WHERE id = (SELECT MIN(id) FROM recurrences)", 'contas fixas'],
    ['saldo inicial em texto', "UPDATE accounts SET initial_balance_cents = 'xyz' WHERE id = 1", 'contas'],
    ['arquivada = 7', 'UPDATE accounts SET archived = 7 WHERE id = 1', 'contas'],
    ['categoria arquivada = 2', 'UPDATE categories SET archived = 2 WHERE id = 1', 'categorias'],
    ['fatura movida = 3', 'UPDATE transactions SET invoice_moved = 3 WHERE id = (SELECT MIN(id) FROM transactions WHERE invoice_id IS NOT NULL)', 'lançamentos'],
    ['valor de preferência em bytes', "UPDATE settings SET value = X'00' WHERE key = (SELECT MIN(key) FROM settings)", 'preferências'],
    ['categoria mãe de si mesma', 'UPDATE categories SET parent_id = id WHERE id = 1', 'categorias'],
    ['duas categorias mães uma da outra', 'UPDATE categories SET parent_id = 2 WHERE id = 1; UPDATE categories SET parent_id = 1 WHERE id = 2', 'categorias'],
    ['três níveis de categoria', 'UPDATE categories SET parent_id = NULL WHERE id = 1; UPDATE categories SET parent_id = 1 WHERE id = 2; UPDATE categories SET parent_id = 2 WHERE id = 3', 'categorias']
  ])('coluna fora do tipo declarado (%s): recusado com a mensagem, nada muda', (what, sql, words) => {
    refusedData(tampered(`tipo-${what.replace(/\W+/g, '-')}.grao`, `PRAGMA ignore_check_constraints = ON; ${sql};`), words)
  })

  test('inteiro além de 2^53 (o JavaScript não lê como número): recusado como dado ilegível, não como falha de disco', () => {
    refusedData(tampered('inteiro-gigante.grao', 'UPDATE transactions SET amount_cents = 1152921504606846976 WHERE id = (SELECT MIN(id) FROM transactions);'), 'lançamentos')
  })

  test('toda coluna de toda tabela do app tem o tipo declarado (e nada declarado sobra)', () => {
    const db = box.open(join(box.dir, 'referencia.db'))
    migrate(db)
    const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' ORDER BY name")
    const actual = Object.fromEntries(tables.map((t) => [t.name, db.all<{ name: string }>(`PRAGMA table_xinfo("${t.name}")`).map((c) => c.name).sort()]))
    const declared = Object.fromEntries(Object.entries(COLUMN_SPEC).map(([t, cols]) => [t, Object.keys(cols).sort()]))
    expect(declared).toEqual(actual)
  })

  test('limite negativo num cartão: recusado com a mensagem', () => {
    refusedData(tampered('limite.grao', 'PRAGMA ignore_check_constraints = ON; UPDATE cards SET limit_cents = -100 WHERE id = 1;'), 'cartões')
  })

  test('(3) etiquetas sem COLLATE NOCASE: volta NOCASE; com duas que só diferem na caixa, recusado', () => {
    const rebuildTags = `PRAGMA foreign_keys = OFF;
      CREATE TABLE tags_new (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
      INSERT INTO tags_new SELECT * FROM tags;
      DROP TABLE tags;
      ALTER TABLE tags_new RENAME TO tags;`
    const ok = tampered('binary.grao', rebuildTags, (raw) => !sqlOf(raw, 'tags').includes('NOCASE'))
    importIt(ok)
    const db = box.open(livePath)
    expect(schemaOf(db)).toEqual(referenceSchema())
    expect(() => db.run("INSERT INTO tags (name) VALUES ('CASA')")).toThrow(/UNIQUE/)
    db.close()
    refusedData(tampered('binary-dupla.grao', `${rebuildTags} INSERT INTO tags (name) VALUES ('CASA');`), 'etiquetas')
  })

  test('(4) padrão mudado: volta o padrão do app', () => {
    const path = tampered('padrao.grao', writable("UPDATE sqlite_master SET sql = replace(sql, 'limit_cents INTEGER NOT NULL DEFAULT 0', 'limit_cents INTEGER NOT NULL DEFAULT 999') WHERE name = 'cards'"),
      (raw) => sqlOf(raw, 'cards').includes('DEFAULT 999'))
    importIt(path)
    const db = box.open(livePath)
    expect(schemaOf(db)).toEqual(referenceSchema())
    db.run("INSERT INTO cards (name, closing_day, due_day) VALUES ('Sem limite', 1, 10)")
    expect(db.get<{ l: number }>("SELECT limit_cents AS l FROM cards WHERE name = 'Sem limite'")!.l).toBe(0)
  })

  test('(5) contas refeita com UNIQUE a mais e sem o CHECK do tipo: sai do jeito do app', () => {
    const path = tampered('unique.grao', `PRAGMA foreign_keys = OFF;
      CREATE TABLE accounts_new (id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL,
        initial_balance_cents INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, UNIQUE (name));
      INSERT INTO accounts_new SELECT * FROM accounts;
      DROP TABLE accounts;
      ALTER TABLE accounts_new RENAME TO accounts;`, (raw) => sqlOf(raw, 'accounts').includes('UNIQUE'))
    importIt(path)
    const db = box.open(livePath)
    expect(schemaOf(db)).toEqual(referenceSchema())
    db.run("INSERT INTO accounts (name, type) VALUES ('Conta', 'corrente')") // nome repetido: vale de novo
    expect(() => db.run("INSERT INTO accounts (name, type) VALUES ('X', 'cofre')")).toThrow(/CHECK/)
  })

  test('tabela desconhecida a mais ou coluna a mais: recusado (um backup do Grão não tem nenhuma)', () => {
    for (const [name, sql] of [['tabela-extra.grao', 'CREATE TABLE notas (x)'], ['coluna-extra.grao', 'ALTER TABLE cards ADD COLUMN apelido TEXT']]) {
      const path = tampered(name, sql)
      const before = hash(livePath)
      expect(() => importIt(path)).toThrow(NOT_GRAO_SHAPE)
      expect(hash(livePath)).toBe(before)
    }
  })

  test('50.000 lançamentos: importa dentro do limite, lendo linha por linha', () => {
    const big = join(box.dir, 'grande.db')
    const db = openDb(big)
    migrate(db)
    db.run("INSERT INTO accounts (name, type) VALUES ('Conta', 'corrente')")
    db.run("INSERT INTO tags (name) VALUES ('casa')")
    db.transaction(() => {
      for (let i = 0; i < 50_000; i++) {
        db.run(
          `INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id, description, notes)
           VALUES ('despesa', 'pago', ?, ?, 1, 1, 'Compra do dia com uma descrição comprida', '')`,
          `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`, 100 + (i % 997)
        )
        if (i % 5 === 0) db.run('INSERT INTO transaction_tags (transaction_id, tag_id) VALUES (?, 1)', i + 1)
      }
    })
    const file = join(box.dir, 'grande.grao')
    exportBackup(db, file)
    db.close()
    const t0 = performance.now()
    importIt(file)
    const ms = performance.now() - t0
    const live = box.open(livePath)
    expect(live.get<{ n: number }>('SELECT COUNT(*) AS n FROM transactions')!.n).toBe(50_000)
    expect(live.get<{ n: number }>('SELECT COUNT(*) AS n FROM transaction_tags')!.n).toBe(10_000)
    expect(ms).toBeLessThan(10_000)
  }, 60_000)
})
