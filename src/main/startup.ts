import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ISODate } from '@shared/dates'
import { openDb, type Db } from './db/connection'
import { migrate } from './db/migrate'

export type Startup =
  | { ok: true; db: Db }
  | { ok: false; reason: 'corrompido' | 'migracao'; detail: string; autoBackups: { path: string; date: ISODate }[] }

/** Abre `<userDataDir>/grao.db` e migra. Só o caminho de sucesso; a recuperação de falhas entra na Tarefa 13. */
export function startup(userDataDir: string, _now: Date): Startup {
  mkdirSync(userDataDir, { recursive: true })
  const db = openDb(join(userDataDir, 'grao.db'))
  try {
    migrate(db)
  } catch (e) {
    db.close()
    throw e
  }
  return { ok: true, db }
}
