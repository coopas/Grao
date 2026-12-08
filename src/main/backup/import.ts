import { closeSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  copiesToPrune, REFUSAL_TEXT, type BackupInfo, type InspectReason, type InspectResult, type RefusalReason
} from '@shared/backup'
import { todayLocal } from '@shared/dates'
import { openDb } from '../db/connection'
import { APP_ID, SCHEMA_VERSION, MigrationError, migrate } from '../db/migrate'
import { structureProblem } from '../db/schema'
import { ExpectedError } from '../repo/errors'
import {
  freePath, openReadOnly, removeWithSideFiles, renameRetrying, samePath, sideFiles, stamp, syncDir, syncFile, tempBeside, touchesLive,
  writeVia
} from './files'
import { rebuildFromRows, unreadableData } from './rebuild'

export type { BackupInfo, InspectResult } from '@shared/backup'

/** Arquivo recusado como backup; nada foi tocado. */
export class BackupRefusedError extends Error {
  constructor(public reason: RefusalReason, message: string = REFUSAL_TEXT[reason]) {
    super(message)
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

/** Linha do `integrity_check` que fala de uma regra (CHECK ou NOT NULL) e não do arquivo: diz a tabela. */
const RULE_LINE = /^(?:CHECK constraint failed in|NULL value in) "?([A-Za-z_][\w]*)/

/**
 * O que o `integrity_check` achou: `ok`; só linhas que não passam numa regra (CHECK, NOT NULL), com a
 * primeira tabela (o arquivo está inteiro; os dados é que não servem, e a importação diz isso); ou estragado.
 */
export function integrityOf(rows: { integrity_check: string }[]): { kind: 'ok' } | { kind: 'regra'; table: string } | { kind: 'estragado' } {
  if (rows.length === 1 && rows[0].integrity_check === 'ok') return { kind: 'ok' }
  const tables = rows.map((r) => RULE_LINE.exec(r.integrity_check)?.[1])
  return rows.length > 0 && tables.every(Boolean) ? { kind: 'regra', table: tables[0]! } : { kind: 'estragado' }
}

/** Inteiro (linhas que só quebram uma regra contam como inteiro: a importação recusa depois, dizendo a tabela). */
function integrityOk(db: DatabaseSync): boolean {
  return integrityOf(db.prepare('PRAGMA integrity_check(100)').all() as { integrity_check: string }[]).kind !== 'estragado'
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
 * para um temporário na pasta do banco, confere carimbo, versão, integridade e que não há gatilho nem visão,
 * migra o temporário e confere a estrutura (tabelas e colunas do app, nada a mais). Com `rebuild` (o padrão),
 * o arquivo que volta é um banco NOVO, criado pelas migrações do app, com as linhas do backup copiadas para
 * ele (`rebuildFromRows`): o esquema do arquivo nunca entra. Sem `rebuild` (só para pôr de volta a cópia de
 * segurança que o próprio app acabou de fazer do banco vivo), volta o temporário migrado. Em qualquer falha
 * apaga os temporários e lança. O banco vivo não é tocado.
 */
export function stageReplacement(sourcePath: string, livePath: string, now: Date, options: { rebuild?: boolean } = {}): string {
  const temp = tempBeside(livePath, now)
  let fresh: string | null = null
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
      const integrity = integrityOf(db.all<{ integrity_check: string }>('PRAGMA integrity_check(100)'))
      if (integrity.kind === 'estragado') throw new BackupRefusedError('corrompido')
      if (integrity.kind === 'regra') throw unreadableData(integrity.table)
      // Nada do esquema do arquivo roda: gatilho ou visão (com qualquer nome) recusa antes de migrar.
      db.exec('PRAGMA trusted_schema = OFF')
      if (db.get("SELECT 1 AS x FROM sqlite_master WHERE type IN ('trigger', 'view')") !== undefined) {
        throw new BackupRefusedError('nao-e-grao', NOT_GRAO_SHAPE)
      }
      migrate(db)
      // Carimbo e versão do Grão não bastam: tabelas e colunas têm de ser as do app (nada a menos, nada a mais).
      const structure = structureProblem(db)
      if (structure !== null) {
        console.error('backup com a forma errada:', structure)
        throw new BackupRefusedError('nao-e-grao', NOT_GRAO_SHAPE)
      }
    } finally {
      db.close()
    }
    if (options.rebuild === false) {
      syncFile(temp)
      return temp
    }
    fresh = tempBeside(livePath, now)
    rebuildFromRows(temp, fresh)
    syncFile(fresh)
    removeWithSideFiles(temp)
    return fresh
  } catch (e) {
    removeWithSideFiles(temp)
    if (fresh) removeWithSideFiles(fresh)
    throw e
  }
}

/** Recusa de um arquivo com o carimbo e a versão do Grão, mas outra forma. */
export const NOT_GRAO_SHAPE =
  'Este arquivo não é um backup válido do Grão: ele tem o carimbo do Grão, mas não a forma dos dados que o Grão grava. Os seus dados atuais não foram alterados.'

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
  syncDir(dirname(livePath))
}

/** Abre o banco recém-trocado e confere que está inteiro. */
function checkLive(livePath: string): void {
  const db = openDb(livePath)
  try {
    migrate(db)
    const check = db.all<{ integrity_check: string }>('PRAGMA integrity_check(1)')
    if (check.length !== 1 || check[0].integrity_check !== 'ok') throw new Error('O banco trocado não passou na verificação')
    const problem = structureProblem(db)
    if (problem !== null) throw new Error(`O banco trocado não tem a forma do Grão: ${problem}`)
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

/** Quantas cópias de antes de importar ficam guardadas (o mesmo número das automáticas, `AUTO_KEEP`). */
export const PRE_IMPORT_KEEP = 7

const PRE_IMPORT_NAME = /^pre-importacao-(\d{8})-(\d{6})(?:-(\d+))?\.db$/

/**
 * Tem contas ou lançamentos? Conferência barata para a rotação (cabeçalho, carimbo e uma linha de cada
 * tabela, sem `integrity_check`): a cópia nova foi conferida por inteiro quando foi feita, e as antigas só
 * precisam ser separadas em "tem dados" e "vazia ou lixo". Nunca lança.
 */
function quickHasData(path: string): boolean {
  if (!looksLikeSqlite(path) || hasPendingWal(path)) return false
  let db: DatabaseSync | null = null
  try {
    db = openReadOnly(path)
    if (pragma(db, 'application_id') !== APP_ID) return false
    const row = db.prepare('SELECT EXISTS (SELECT 1 FROM accounts) OR EXISTS (SELECT 1 FROM transactions) AS x').get() as { x: number }
    return row.x === 1
  } catch {
    return false
  } finally {
    db?.close()
  }
}

/**
 * Rotação das cópias `pre-importacao-*` pela regra das automáticas (`copiesToPrune`): ficam as
 * `PRE_IMPORT_KEEP` mais novas (pelo nome; no mesmo segundo, a de sufixo maior é a mais nova), a última
 * com dados nunca sai, e as com data no futuro não contam nem saem. `keep`: arquivos que nunca saem (a
 * cópia que esta importação acabou de fazer e o arquivo de onde ela veio); contam entre as mantidas pelo
 * lugar delas, mesmo que o relógio tenha voltado e o nome delas pareça antigo.
 */
export function prunePreImportCopies(backupsDir: string, now: Date, keep: string[] = []): void {
  const today = todayLocal(now).replace(/-/g, '')
  const found: { path: string; key: string; day: string }[] = []
  for (const name of readdirSync(backupsDir)) {
    const m = PRE_IMPORT_NAME.exec(name)
    if (m) found.push({ path: join(backupsDir, name), key: `${m[1]}${m[2]}${(m[3] ?? '1').padStart(6, '0')}`, day: m[1] })
  }
  const kept = (path: string) => keep.some((k) => samePath(k, path))
  // As que nunca saem vão para a frente: ocupam um dos lugares das mantidas, e a mais velha das outras sai.
  const list = found
    .sort((a, b) => Number(kept(b.path)) - Number(kept(a.path)) || b.key.localeCompare(a.key))
    .map((f) => ({ path: f.path, hasData: quickHasData(f.path), ...(f.day > today && !kept(f.path) ? { future: true } : {}) }))
  for (const path of copiesToPrune(list, PRE_IMPORT_KEEP)) {
    if (!kept(path)) removeWithSideFiles(path)
  }
}

/** Falha antes da troca: o banco vivo não foi tocado, e a mensagem diz isso. */
const UNTOUCHED = 'Os seus dados atuais não foram alterados.'

/** O backup não migra para esta versão (importar ou recuperar): nada foi trocado. */
export function migrationRefused(): ExpectedError {
  return new ExpectedError(`Não foi possível atualizar este backup para esta versão do Grão. ${UNTOUCHED}`, ['migracao'])
}

/**
 * Troca o banco vivo (`livePath`, já fechado pelo app) pelo conteúdo do backup. Recusa sem tocar em
 * nada se o arquivo não servir. Guarda antes `pre-importacao-AAAAMMDD-HHMMSS.db` em `backupsDir` e
 * confere que ela abre (sem isso, nada é trocado); se algo falhar depois de começar a troca, volta essa
 * cópia e lança. Qualquer falha antes da troca chega como erro esperado que diz que os dados atuais não
 * mudaram. Com a cópia nova conferida, a rotação das cópias de antes de importar roda no fim, tenha a
 * importação dado certo ou não (menos quando os dados ficaram em risco); ela nunca apaga a cópia nova nem
 * o arquivo importado.
 */
export function importBackup(opts: { livePath: string; backupPath: string; backupsDir: string; now: Date }): { safetyCopy: string } {
  const { livePath, backupPath, backupsDir, now } = opts
  assertImportable(backupPath, livePath)

  const safetyCopy = takeSafetyCopy(livePath, backupsDir, now)
  const prune = () => {
    try {
      prunePreImportCopies(backupsDir, now, [safetyCopy, backupPath])
    } catch (e) {
      console.error('importação: não deu para apagar as cópias de antes de importar mais antigas', e)
    }
  }
  try {
    replaceWith(backupPath, livePath, safetyCopy, now)
  } catch (e) {
    // Dados em risco: nenhuma cópia sai até a pessoa resolver.
    if (!(e instanceof DataAtRiskError)) prune()
    throw e
  }
  prune()
  return { safetyCopy }
}

/** Faz e confere a cópia de segurança do banco vivo; qualquer falha vira erro esperado (nada foi trocado). */
function takeSafetyCopy(livePath: string, backupsDir: string, now: Date): string {
  const failed = (cause: unknown) => {
    console.error('importação: a cópia de segurança falhou', cause)
    return new ExpectedError(
      `Não foi possível guardar uma cópia de segurança dos dados atuais antes de importar (falta espaço no disco?), então nada foi trocado. ${UNTOUCHED}`,
      ['copia-de-seguranca']
    )
  }
  let safetyCopy: string
  try {
    mkdirSync(backupsDir, { recursive: true })
    safetyCopy = freePath(backupsDir, `pre-importacao-${stamp(now)}`)
    copyLive(livePath, safetyCopy, now)
  } catch (e) {
    throw failed(e)
  }
  // A cópia fica onde está se não passar (nada é apagado na dúvida); a rotação nunca roda sem uma cópia nova boa.
  const check = inspectBackup(safetyCopy)
  if (!check.ok) throw failed(new Error(`cópia ${safetyCopy}: ${check.reason}`))
  return safetyCopy
}

/** Prepara o backup e troca; antes da troca, as falhas viram erro esperado; depois, volta a cópia de segurança. */
function replaceWith(backupPath: string, livePath: string, safetyCopy: string, now: Date): void {
  let temp: string
  try {
    temp = stageReplacement(backupPath, livePath, now)
  } catch (e) {
    if (e instanceof BackupRefusedError || e instanceof ExpectedError) throw e
    console.error('importação: o backup não pôde ser preparado', e)
    if (e instanceof MigrationError) throw migrationRefused()
    throw new ExpectedError(
      `Não foi possível preparar este backup para entrar no lugar dos dados (falta espaço no disco, ou o arquivo não pôde ser lido até o fim). ${UNTOUCHED}`,
      ['preparo']
    )
  }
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
}

/** Volta a cópia de segurança para o lugar do banco. Se nem isso der, lança dizendo onde ela está. */
function restoreSafetyCopy(safetyCopy: string, livePath: string, now: Date, cause: unknown): void {
  try {
    // A cópia que o próprio app fez do banco vivo há instantes volta como era (sem refazer o banco).
    swapIn(stageReplacement(safetyCopy, livePath, now, { rebuild: false }), livePath, now)
    checkLive(livePath)
  } catch (e) {
    console.error('importação: não foi possível voltar a cópia de segurança', e, 'causa:', cause)
    throw new DataAtRiskError(safetyCopy, e)
  }
}
