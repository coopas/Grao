import type { Db } from './connection'
import { migration001 } from './migrations/001-init'

export const APP_ID = 0x4752414f // 'GRAO'

export interface Migration { version: number; up(db: Db): void }

export const MIGRATIONS: Migration[] = [migration001]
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
