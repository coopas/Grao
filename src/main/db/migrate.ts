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

const currentVersion = (db: Db) => db.get<{ user_version: number }>('PRAGMA user_version')!.user_version

export function migrate(db: Db, migrations: Migration[] = MIGRATIONS): { from: number; to: number } {
  const from = currentVersion(db)
  let to = from
  const pending = migrations.filter(m => m.version > from).sort((a, b) => a.version - b.version)
  for (const m of pending) {
    try {
      // user_version vive no cabeçalho do arquivo e é revertido junto com a transação.
      db.transaction(() => {
        m.up(db)
        db.exec(`PRAGMA user_version = ${m.version}`)
      })
    } catch (e) {
      throw new MigrationError(m.version, e)
    }
    to = m.version
  }
  db.exec(`PRAGMA application_id = ${APP_ID}`)
  return { from, to }
}
