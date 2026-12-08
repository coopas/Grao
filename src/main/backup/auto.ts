import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { todayLocal, type ISODate } from '@shared/dates'
import { hasData, type AutoBackup } from '@shared/backup'
import type { Db } from '../db/connection'
import { writeVia } from './files'
import { inspectBackup } from './import'

/** Quantas cópias automáticas ficam guardadas. */
export const AUTO_KEEP = 7

const AUTO_NAME = /^auto-(\d{4}-\d{2}-\d{2})\.db$/

/** Cópias `auto-AAAA-MM-DD.db` pelo nome, da mais recente para a mais antiga, sem abrir nenhuma. */
function autoFiles(backupsDir: string): { path: string; date: ISODate }[] {
  if (!existsSync(backupsDir)) return []
  const list: { path: string; date: ISODate }[] = []
  for (const name of readdirSync(backupsDir)) {
    const m = AUTO_NAME.exec(name)
    if (m) list.push({ path: join(backupsDir, name), date: m[1] })
  }
  return list.sort((a, b) => b.date.localeCompare(a.date))
}

/**
 * Cópias automáticas conferidas (resumo de cada uma; as que não abrem vêm com o motivo), da mais
 * recente para a mais antiga. As com data depois de hoje vão para o fim, marcadas `future`.
 * As `pre-*` ficam de fora.
 */
export function listAutoBackups(backupsDir: string, now: Date = new Date()): AutoBackup[] {
  const today = todayLocal(now)
  const all = autoFiles(backupsDir).map((f): AutoBackup => {
    const b: AutoBackup = { ...f, check: inspectBackup(f.path) }
    if (f.date > today) b.future = true
    return b
  })
  return [...all.filter((b) => !b.future), ...all.filter((b) => b.future)]
}

const hasRows = (db: Db) =>
  db.get('SELECT 1 FROM accounts LIMIT 1') !== undefined || db.get('SELECT 1 FROM transactions LIMIT 1') !== undefined

/**
 * Uma cópia por dia (`auto-AAAA-MM-DD.db`, via `VACUUM INTO`). Devolve o caminho criado, ou `null`
 * se a de hoje já existe ou se o banco não tem nenhuma conta nem lançamento (uma cópia vazia só
 * empurraria uma boa para fora da rotação).
 */
export function runAutoBackup(db: Db, backupsDir: string, now: Date): string | null {
  const path = join(backupsDir, `auto-${todayLocal(now)}.db`)
  if (existsSync(path) || !hasRows(db)) return null
  mkdirSync(backupsDir, { recursive: true })
  writeVia(path, now, (temp) => db.run('VACUUM INTO ?', temp))
  pruneAutoBackups(backupsDir, now)
  return path
}

/**
 * Mantém as 7 cópias mais recentes. Exceções, para não perder a última cópia boa: uma cópia com
 * dados nunca sai se todas as mais novas forem vazias ou inutilizáveis; e as com data no futuro
 * não contam nem saem.
 */
export function pruneAutoBackups(backupsDir: string, now: Date): void {
  const list = listAutoBackups(backupsDir, now).filter((b) => !b.future)
  let newerHasData = false
  list.forEach((b, i) => {
    const good = hasData(b)
    if (i >= AUTO_KEEP && (newerHasData || !good)) rmSync(b.path, { force: true })
    if (good) newerHasData = true
  })
}

/** De quanto em quanto tempo o app aberto confere se falta a cópia do dia. */
export const AUTO_CHECK_MS = 60 * 60 * 1000

/**
 * Com o app aberto por dias (ou no primeiro uso, quando a abertura pulou o banco vazio), `check`
 * roda de hora em hora; ela mesma é barata quando a cópia do dia já existe. Devolve o "parar".
 */
export function startAutoBackupTimer(check: () => void, every = AUTO_CHECK_MS): () => void {
  const timer = setInterval(check, every)
  // Não segura o processo vivo só por causa do relógio.
  ;(timer as { unref?: () => void }).unref?.()
  return () => clearInterval(timer)
}
