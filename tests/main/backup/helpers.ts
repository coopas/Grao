import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openDb, type Db } from '../../../src/main/db/connection'
import { APP_ID, SCHEMA_VERSION, migrate } from '../../../src/main/db/migrate'
import { createAccount } from '../../../src/main/repo/accounts'
import { listCategories } from '../../../src/main/repo/categories'
import { createTransaction } from '../../../src/main/repo/transactions'

/** Pasta temporária com rastreio das conexões abertas: no Windows não dá para apagar arquivo aberto. */
export function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'grao-bk-'))
  const opened: Db[] = []
  const open = (path: string): Db => {
    const db = openDb(path)
    opened.push(db)
    return db
  }
  const cleanup = () => {
    for (const db of opened.splice(0)) {
      try { db.close() } catch { /* já fechada */ }
    }
    rmSync(dir, { recursive: true, force: true })
  }
  const backupsDir = join(dir, 'backups')
  mkdirSync(backupsDir)
  return { dir, open, cleanup, backupsDir }
}

/** Banco do Grão em arquivo, migrado, com uma conta e três lançamentos; volta fechado. */
export function seedGraoFile(path: string): void {
  const db = openDb(path)
  migrate(db)
  const conta = createAccount(db, { name: 'Conta Corrente', type: 'corrente', initialBalanceCents: 100_000 })
  const cats = listCategories(db)
  const mercado = cats.find((c) => c.name === 'Mercado')!
  const salario = cats.find((c) => c.name === 'Salário')!
  createTransaction(db, {
    kind: 'despesa', status: 'pago', date: '2026-12-03', amountCents: 8_640, accountId: conta.id, cardId: null, destAccountId: null,
    categoryId: mercado.id, description: '=SOMA(A1);"teste"', notes: 'linha 1\nlinha 2', tags: ['casa', 'mês']
  })
  createTransaction(db, {
    kind: 'receita', status: 'pago', date: '2026-12-05', amountCents: 500_000, accountId: conta.id, cardId: null, destAccountId: null,
    categoryId: salario.id, description: 'Salário de dezembro', notes: '', tags: []
  })
  createTransaction(db, {
    kind: 'despesa', status: 'pendente', date: '2026-11-28', amountCents: 123_456, accountId: conta.id, cardId: null, destAccountId: null,
    categoryId: mercado.id, description: 'Feira açaí', notes: '', tags: []
  })
  db.close()
}

/** Banco do Grão vazio (migrado), fechado. */
export function emptyGraoFile(path: string): void {
  const db = openDb(path)
  migrate(db)
  db.close()
}

/** SQLite cru, sem passar pelo `openDb` (sem WAL), para montar arquivos de teste. */
export function rawSqlite(path: string, sql: string): void {
  const db = new DatabaseSync(path)
  db.exec(sql)
  db.close()
}

export const newerSql = `PRAGMA application_id = ${APP_ID}; PRAGMA user_version = ${SCHEMA_VERSION + 1}; CREATE TABLE x (a);`

export const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
