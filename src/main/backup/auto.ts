import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { todayLocal, type ISODate } from '@shared/dates'
import type { AutoBackup } from '@shared/backup'
import type { Db } from '../db/connection'
import { writeVia } from './files'

/** Quantas cópias automáticas ficam guardadas. */
export const AUTO_KEEP = 7

const AUTO_NAME = /^auto-(\d{4}-\d{2}-\d{2})\.db$/

/** Cópias `auto-AAAA-MM-DD.db`, da mais recente para a mais antiga. As `pre-*` ficam de fora. */
export function listAutoBackups(backupsDir: string): { path: string; date: ISODate }[] {
  if (!existsSync(backupsDir)) return []
  const list: AutoBackup[] = []
  for (const name of readdirSync(backupsDir)) {
    const m = AUTO_NAME.exec(name)
    if (m) list.push({ path: join(backupsDir, name), date: m[1] })
  }
  return list.sort((a, b) => b.date.localeCompare(a.date))
}

/**
 * Uma cópia por dia (`auto-AAAA-MM-DD.db`, via `VACUUM INTO`), mantendo as 7 mais recentes.
 * Devolve o caminho criado, ou `null` se a de hoje já existe.
 */
export function runAutoBackup(db: Db, backupsDir: string, now: Date): string | null {
  mkdirSync(backupsDir, { recursive: true })
  const path = join(backupsDir, `auto-${todayLocal(now)}.db`)
  if (existsSync(path)) return null
  writeVia(path, now, (temp) => db.run('VACUUM INTO ?', temp))
  for (const old of listAutoBackups(backupsDir).slice(AUTO_KEEP)) rmSync(old.path, { force: true })
  return path
}
