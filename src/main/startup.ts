import { existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ISODate } from '@shared/dates'
import { openDb, type Db } from './db/connection'
import { APP_ID, ForeignDatabaseError, MIGRATIONS, MigrationError, NewerDatabaseError, migrate, type Migration } from './db/migrate'
import { listAutoBackups, runAutoBackup } from './backup/auto'
import { cleanTemp, freePath } from './backup/files'
import { copyLive } from './backup/import'

export type Startup =
  | { ok: true; db: Db }
  | { ok: false; reason: 'corrompido' | 'migracao'; detail: string; autoBackups: { path: string; date: ISODate }[] }

export const DB_FILE = 'grao.db'
export const BACKUPS_DIR = 'backups'

export const DETAIL = {
  damaged: 'O arquivo de dados está danificado e não pôde ser aberto.',
  notGrao: 'O arquivo de dados não é um banco do Grão.',
  newer: 'O arquivo de dados foi feito por uma versão mais nova do Grão. Atualize o app para abri-lo.',
  migration: 'Não foi possível atualizar os dados para esta versão do Grão. Eles continuam como estavam.',
  noSafetyCopy: 'Não foi possível guardar uma cópia dos dados antes de atualizá-los, então nada foi mudado.'
} as const

type Probe =
  | { kind: 'novo' }
  | { kind: 'grao'; version: number }
  | { kind: 'falha'; reason: 'corrompido' | 'migracao'; detail: string }

/**
 * Olha o banco antes de abrir do jeito normal (que liga o WAL e migra): uma conexão comum, só com
 * leituras, não muda nenhum byte de um arquivo que não seja do Grão ou seja de versão mais nova.
 */
function probe(livePath: string, latest: number): Probe {
  if (!existsSync(livePath) || statSync(livePath).size === 0) return { kind: 'novo' }
  let raw: DatabaseSync | null = null
  try {
    raw = new DatabaseSync(livePath)
    const read = (sql: string) => Number(Object.values(raw!.prepare(sql).get() ?? {})[0] ?? 0)
    const appId = read('PRAGMA application_id')
    const version = read('PRAGMA user_version')
    const empty = raw.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get() === undefined
    if (appId === 0 && empty) return { kind: 'novo' }
    if (appId !== APP_ID) return { kind: 'falha', reason: 'corrompido', detail: DETAIL.notGrao }
    if (version > latest) return { kind: 'falha', reason: 'migracao', detail: DETAIL.newer }
    const check = raw.prepare('PRAGMA integrity_check(1)').all() as { integrity_check: string }[]
    if (check.length !== 1 || check[0].integrity_check !== 'ok') return { kind: 'falha', reason: 'corrompido', detail: DETAIL.damaged }
    return { kind: 'grao', version }
  } catch (e) {
    console.error('abertura: o banco não pôde ser lido', e)
    return { kind: 'falha', reason: 'corrompido', detail: DETAIL.damaged }
  } finally {
    raw?.close()
  }
}

/**
 * Abre `<userDataDir>/grao.db`, migrando se preciso, e faz a cópia automática do dia. Nunca apaga
 * nem sobrescreve o banco: se ele não abrir, devolve o motivo e as cópias automáticas para a tela
 * de recuperação. `migrations` só muda nos testes.
 */
export function startup(userDataDir: string, now: Date, migrations: Migration[] = MIGRATIONS): Startup {
  mkdirSync(userDataDir, { recursive: true })
  const livePath = join(userDataDir, DB_FILE)
  const backupsDir = join(userDataDir, BACKUPS_DIR)
  const fail = (reason: 'corrompido' | 'migracao', detail: string): Startup => ({
    ok: false, reason, detail, autoBackups: safeList(backupsDir)
  })

  // Restos de uma importação ou cópia interrompida no meio.
  for (const dir of [userDataDir, backupsDir]) {
    try {
      cleanTemp(dir)
    } catch (e) {
      console.error('abertura: não foi possível limpar temporários', e)
    }
  }

  const latest = Math.max(...migrations.map((m) => m.version))
  const found = probe(livePath, latest)
  if (found.kind === 'falha') return fail(found.reason, found.detail)

  if (found.kind === 'grao' && found.version >= 1 && found.version < latest) {
    try {
      mkdirSync(backupsDir, { recursive: true })
      copyLive(livePath, freePath(backupsDir, `pre-migracao-v${found.version}`), now)
    } catch (e) {
      console.error('abertura: cópia antes da migração falhou', e)
      return fail('migracao', DETAIL.noSafetyCopy)
    }
  }

  let db: Db
  try {
    db = openDb(livePath)
  } catch (e) {
    console.error('abertura: o banco não abriu', e)
    return fail('corrompido', DETAIL.damaged)
  }
  try {
    migrate(db, migrations)
  } catch (e) {
    db.close()
    if (e instanceof NewerDatabaseError) return fail('migracao', DETAIL.newer)
    if (e instanceof ForeignDatabaseError) return fail('corrompido', DETAIL.notGrao)
    if (e instanceof MigrationError) {
      console.error('abertura:', e)
      return fail('migracao', DETAIL.migration)
    }
    throw e
  }

  // A cópia do dia nunca impede a abertura.
  try {
    runAutoBackup(db, backupsDir, now)
  } catch (e) {
    console.error('abertura: cópia automática falhou', e)
  }
  return { ok: true, db }
}

function safeList(backupsDir: string): { path: string; date: ISODate }[] {
  try {
    return listAutoBackups(backupsDir)
  } catch {
    return []
  }
}
