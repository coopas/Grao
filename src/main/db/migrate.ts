import type { Db } from './connection'
import { migration001 } from './migrations/001-init'
import { migration002 } from './migrations/002-cartoes'

export const APP_ID = 0x4752414f // 'GRAO'

export interface Migration { version: number; up(db: Db): void }

/** Versões 1..N, sem repetição nem buraco, em qualquer ordem. Lança Error('Lista de migrações inválida: ...'). */
export function assertMigrationList(list: Migration[]): void {
  const fail = (why: string): never => {
    throw new Error(`Lista de migrações inválida: ${why}`)
  }
  if (list.length === 0) fail('vazia')
  const versions = list.map((m) => m.version)
  for (const v of versions) if (!Number.isInteger(v) || v < 1) fail(`versão ${v} não é um inteiro a partir de 1`)
  const seen = new Set<number>()
  for (const v of versions) {
    if (seen.has(v)) fail(`versão ${v} repetida`)
    seen.add(v)
  }
  for (let v = 1; v <= list.length; v++) if (!seen.has(v)) fail(`falta a versão ${v}`)
}

// As migrações em ./migrations/ — leia antes de mexer:
// - O texto de uma migração publicada fica congelado: nunca edite 001, 002…; mudança de esquema é sempre uma
//   migração nova, com o próximo número (os bancos já migrados nunca rodam a antiga de novo).
// - Apertar uma restrição (um CHECK, um NOT NULL, um tipo) exige consertar as linhas que não passam nela na
//   MESMA migração, antes de criar a restrição: um banco antigo com uma linha fora da regra não pode deixar de abrir.
// - Coluna nova também entra em `COLUMN_SPEC` (backup/columns.ts), o tipo que a importação confere.
export const MIGRATIONS: Migration[] = [migration001, migration002]
assertMigrationList(MIGRATIONS)
export const SCHEMA_VERSION: number = Math.max(...MIGRATIONS.map(m => m.version))

export class MigrationError extends Error {
  constructor(public version: number, cause: unknown) {
    super(`Falha na migração ${version}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    this.name = 'MigrationError'
  }
}

/** O arquivo foi gravado por uma versão mais nova do Grão: abrir e migrar poderia estragá-lo. */
export class NewerDatabaseError extends Error {
  constructor(public version: number) {
    super(`Banco na versão ${version}, mais nova que a deste app`)
    this.name = 'NewerDatabaseError'
  }
}

/** O arquivo é um SQLite com dados de outro programa: nada é criado nem carimbado nele. */
export class ForeignDatabaseError extends Error {
  constructor() {
    super('O arquivo não é um banco do Grão')
    this.name = 'ForeignDatabaseError'
  }
}

const currentVersion = (db: Db) => db.get<{ user_version: number }>('PRAGMA user_version')!.user_version
const applicationId = (db: Db) => db.get<{ application_id: number }>('PRAGMA application_id')!.application_id
const isEmpty = (db: Db) => db.get('SELECT 1 FROM sqlite_master LIMIT 1') === undefined

/**
 * Leva o banco à versão mais recente. Só mexe em banco novo (vazio, sem carimbo) ou já do Grão;
 * banco de versão mais nova é recusado antes de qualquer escrita. O carimbo do Grão
 * (`application_id`) entra na mesma transação da migração: se ela falha, nada fica carimbado.
 */
export function migrate(db: Db, migrations: Migration[] = MIGRATIONS): { from: number; to: number } {
  assertMigrationList(migrations)
  const from = currentVersion(db)
  const latest = Math.max(...migrations.map((m) => m.version))
  if (from > latest) throw new NewerDatabaseError(from)
  const appId = applicationId(db)
  const stamped = appId === APP_ID
  if (!stamped && (appId !== 0 || !isEmpty(db))) throw new ForeignDatabaseError()

  let to = from
  const pending = migrations.filter(m => m.version > from).sort((a, b) => a.version - b.version)
  for (const m of pending) {
    try {
      // user_version e application_id vivem no cabeçalho do arquivo e são revertidos junto com a transação.
      db.transaction(() => {
        m.up(db)
        db.exec(`PRAGMA user_version = ${m.version}`)
        if (!stamped) db.exec(`PRAGMA application_id = ${APP_ID}`)
      })
    } catch (e) {
      throw new MigrationError(m.version, e)
    }
    to = m.version
  }
  return { from, to }
}
