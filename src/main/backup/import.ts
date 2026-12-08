import { closeSync, mkdirSync, openSync, readSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { REFUSAL_TEXT, type BackupInfo, type InspectReason, type InspectResult, type RefusalReason } from '@shared/backup'
import { openDb } from '../db/connection'
import { APP_ID, SCHEMA_VERSION, migrate } from '../db/migrate'
import { freePath, openReadOnly, removeWithSideFiles, renameRetrying, sideFiles, stamp, tempBeside, touchesLive, writeVia } from './files'

export type { BackupInfo, InspectResult } from '@shared/backup'

/** Arquivo recusado como backup; nada foi tocado. */
export class BackupRefusedError extends Error {
  constructor(public reason: RefusalReason) {
    super(REFUSAL_TEXT[reason])
    this.name = 'BackupRefusedError'
  }
}

/**
 * A troca falhou no meio e nem a volta automática deu certo: o banco vivo pode ter mudado. A mensagem
 * diz onde estão os dados guardados e precisa chegar à pessoa como está.
 */
export class DataAtRiskError extends Error {
  /**
   * `keptAt`: onde estão os dados de antes. `importacao`: a cópia de segurança feita logo antes
   * (aparece na lista de cópias); `recuperacao`: o arquivo que tinha sido guardado de lado.
   */
  constructor(public keptAt: string, cause: unknown, public stage: 'importacao' | 'recuperacao' = 'importacao') {
    super(
      `A troca dos dados não terminou e o Grão não conseguiu voltar sozinho ao estado anterior. ` +
        `Os seus dados de antes estão guardados em ${keptAt}. Não apague esse arquivo; feche o Grão e abra de novo.`,
      { cause }
    )
    this.name = 'DataAtRiskError'
  }
}

/** A troca falhou depois de começar, mas o estado anterior voltou: a mensagem diz isso à pessoa. */
export class ReplaceUndoneError extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause })
    this.name = 'ReplaceUndoneError'
  }
}

const SQLITE_MAGIC = 'SQLite format 3\0'
const SQLITE_CORRUPT = 11

/** Começa com o cabeçalho do SQLite? Lido direto do disco, sem abrir como banco. */
function looksLikeSqlite(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    const fd = openSync(path, 'r')
    try {
      const head = Buffer.alloc(100)
      return readSync(fd, head, 0, 100, 0) === 100 && head.toString('latin1', 0, 16) === SQLITE_MAGIC
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
}

function hasPendingWal(path: string): boolean {
  try {
    return statSync(`${path}-wal`).size > 0
  } catch {
    return false
  }
}

const errcode = (e: unknown) => (e as { errcode?: number }).errcode

function pragma(db: DatabaseSync, name: string): number {
  return Number(Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0] ?? 0)
}

function integrityOk(db: DatabaseSync): boolean {
  const rows = db.prepare('PRAGMA integrity_check(1)').all() as { integrity_check: string }[]
  return rows.length === 1 && rows[0].integrity_check === 'ok'
}

const hasTable = (db: DatabaseSync, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined

function summary(db: DatabaseSync, schemaVersion: number): BackupInfo {
  const count = (table: string) => (hasTable(db, table) ? Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n) : 0)
  const range = hasTable(db, 'transactions')
    ? (db.prepare('SELECT MIN(date) AS first, MAX(date) AS last FROM transactions').get() as { first: string | null; last: string | null })
    : { first: null, last: null }
  return { schemaVersion, transactions: count('transactions'), accounts: count('accounts'), firstDate: range.first, lastDate: range.last }
}

/**
 * Confere um arquivo antes de importar. Abre só para leitura, sem trava e sem WAL: não cria
 * nada ao lado do arquivo nem muda um byte dele. Nunca lança.
 */
export function inspectBackup(path: string): InspectResult {
  if (!looksLikeSqlite(path)) return { ok: false, reason: 'ilegivel' }
  // Cópia crua de um banco aberto: o que está no -wal ao lado não entraria (o arquivo é aberto imutável).
  if (hasPendingWal(path)) return { ok: false, reason: 'incompleto' }
  let db: DatabaseSync | null = null
  try {
    db = openReadOnly(path)
    if (pragma(db, 'application_id') !== APP_ID) return { ok: false, reason: 'nao-e-grao' }
    const version = pragma(db, 'user_version')
    if (version > SCHEMA_VERSION) return { ok: false, reason: 'versao-mais-nova' }
    if (!integrityOk(db)) return { ok: false, reason: 'corrompido' }
    return { ok: true, info: summary(db, version) }
  } catch (e) {
    // Cabeçalho do SQLite, mas o resto não se lê: páginas estragadas (CORRUPT) ou não é banco (NOTADB).
    const reason: InspectReason = errcode(e) === SQLITE_CORRUPT ? 'corrompido' : 'ilegivel'
    return { ok: false, reason }
  } finally {
    db?.close()
  }
}

/** Recusa (lançando) o que não pode ser importado sobre `livePath`. */
export function assertImportable(backupPath: string, livePath: string): void {
  if (touchesLive(backupPath, livePath)) throw new BackupRefusedError('banco-atual')
  const inspected = inspectBackup(backupPath)
  if (!inspected.ok) throw new BackupRefusedError(inspected.reason)
}

/**
 * Prepara o arquivo que vai entrar no lugar do banco: copia `sourcePath` (aberto só para leitura)
 * para um temporário na pasta do banco, confere carimbo, versão e integridade, e migra. Devolve o
 * temporário pronto; em qualquer falha apaga o temporário e lança. O banco vivo não é tocado.
 */
export function stageReplacement(sourcePath: string, livePath: string, now: Date): string {
  const temp = tempBeside(livePath, now)
  try {
    const source = openReadOnly(sourcePath)
    try {
      source.prepare('VACUUM INTO ?').run(temp)
    } finally {
      source.close()
    }
    const db = openDb(temp)
    try {
      const appId = db.get<{ application_id: number }>('PRAGMA application_id')!.application_id
      const version = db.get<{ user_version: number }>('PRAGMA user_version')!.user_version
      if (appId !== APP_ID) throw new BackupRefusedError('nao-e-grao')
      if (version > SCHEMA_VERSION) throw new BackupRefusedError('versao-mais-nova')
      const check = db.all<{ integrity_check: string }>('PRAGMA integrity_check(1)')
      if (check.length !== 1 || check[0].integrity_check !== 'ok') throw new BackupRefusedError('corrompido')
      migrate(db)
    } finally {
      db.close()
    }
    return temp
  } catch (e) {
    removeWithSideFiles(temp)
    throw e
  }
}

/**
 * Tira do caminho os anexos do banco antigo (aplicados ao arquivo novo, o estragariam). Nada com
 * conteúdo é apagado: um `-wal` ou `-journal` com dados é guardado de lado com o nome
 * `<prefixo>-AAAAMMDD-HHMMSS.db-wal`; o `-shm` (só um índice, refeito pelo SQLite) e anexos vazios saem.
 */
export function clearSideFiles(livePath: string, now: Date, prefix = 'anterior'): void {
  let base: string | null = null
  sideFiles(livePath).forEach((side, i) => {
    let size: number
    try {
      size = statSync(side).size
    } catch {
      return // não existe
    }
    if (size === 0 || side.endsWith('-shm')) return rmSync(side, { force: true })
    base ??= freePath(dirname(livePath), `${prefix}-${stamp(now)}`)
    renameRetrying(side, sideFiles(base)[i])
  })
}

/** Põe o temporário preparado no lugar do banco vivo (que precisa estar fechado). */
export function swapIn(temp: string, livePath: string, now: Date): void {
  clearSideFiles(livePath, now)
  renameRetrying(temp, livePath)
}

/** Abre o banco recém-trocado e confere que está inteiro. */
function checkLive(livePath: string): void {
  const db = openDb(livePath)
  try {
    migrate(db)
    const check = db.all<{ integrity_check: string }>('PRAGMA integrity_check(1)')
    if (check.length !== 1 || check[0].integrity_check !== 'ok') throw new Error('O banco trocado não passou na verificação')
  } finally {
    db.close()
  }
}

/**
 * Cópia de segurança do banco vivo (fechado pelo app) com `VACUUM INTO`. Abre com uma conexão
 * comum e sem mudar o modo do diário: o banco vivo já está em WAL e o WAL pendente entra na cópia.
 */
export function copyLive(livePath: string, dest: string, now: Date): void {
  writeVia(dest, now, (temp) => {
    const db = openDb(livePath)
    try {
      db.run('VACUUM INTO ?', temp)
    } finally {
      db.close()
    }
  })
}

/**
 * Troca o banco vivo (`livePath`, já fechado pelo app) pelo conteúdo do backup. Recusa sem tocar em
 * nada se o arquivo não servir. Guarda antes `pre-importacao-AAAAMMDD-HHMMSS.db` em `backupsDir`;
 * se algo falhar depois de começar a troca, volta essa cópia e lança.
 */
export function importBackup(opts: { livePath: string; backupPath: string; backupsDir: string; now: Date }): { safetyCopy: string } {
  const { livePath, backupPath, backupsDir, now } = opts
  assertImportable(backupPath, livePath)

  mkdirSync(backupsDir, { recursive: true })
  const safetyCopy = freePath(backupsDir, `pre-importacao-${stamp(now)}`)
  copyLive(livePath, safetyCopy, now)

  // Até aqui o banco vivo está intacto: uma falha só apaga o temporário.
  const temp = stageReplacement(backupPath, livePath, now)
  try {
    swapIn(temp, livePath, now)
    checkLive(livePath)
  } catch (e) {
    console.error('importação: a troca falhou, voltando a cópia de segurança', e)
    removeWithSideFiles(temp)
    restoreSafetyCopy(safetyCopy, livePath, now, e)
    throw new ReplaceUndoneError(
      `A troca dos dados não terminou e o Grão voltou os seus dados ao estado anterior. A cópia de segurança fica em ${safetyCopy}.`,
      e
    )
  }
  return { safetyCopy }
}

/** Volta a cópia de segurança para o lugar do banco. Se nem isso der, lança dizendo onde ela está. */
function restoreSafetyCopy(safetyCopy: string, livePath: string, now: Date, cause: unknown): void {
  try {
    swapIn(stageReplacement(safetyCopy, livePath, now), livePath, now)
    checkLive(livePath)
  } catch (e) {
    console.error('importação: não foi possível voltar a cópia de segurança', e, 'causa:', cause)
    throw new DataAtRiskError(safetyCopy, e)
  }
}
