import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openDb, type Db } from './db/connection'
import { APP_ID, ForeignDatabaseError, MIGRATIONS, MigrationError, NewerDatabaseError, assertMigrationList, migrate, type Migration } from './db/migrate'
import { runAutoBackup } from './backup/auto'
import { cleanTemp, freePath, stamp } from './backup/files'
import { copyLive } from './backup/import'

export type StartupFailure = 'corrompido' | 'ausente' | 'inacessivel' | 'migracao'

export type Startup =
  | { ok: true; db: Db }
  | { ok: false; reason: StartupFailure; detail: string; newerVersion?: boolean }

export const DB_FILE = 'grao.db'
export const BACKUPS_DIR = 'backups'

export const DETAIL = {
  damaged: 'O arquivo de dados está danificado e não pôde ser aberto.',
  notGrao: 'O arquivo de dados não é um banco do Grão.',
  missing: 'O arquivo de dados não foi encontrado na pasta dos dados, ou está vazio.',
  inaccessible:
    'O arquivo de dados não pôde ser aberto agora; talvez outro programa esteja usando o arquivo. Até onde o Grão consegue ver, não há nada de errado com os dados.',
  newer: 'O arquivo de dados foi feito por uma versão mais nova do Grão.',
  migration: 'Não foi possível atualizar os dados para esta versão do Grão. Eles continuam como estavam.',
  noSafetyCopy: 'Não foi possível guardar uma cópia dos dados antes de atualizá-los, então nada foi mudado.'
} as const

// Códigos primários do SQLite que querem dizer "o conteúdo está estragado". Qualquer outra falha ao
// abrir ou ler (BUSY, LOCKED, CANTOPEN, IOERR, PERM...) pode ser passageira: arquivo em uso, antivírus.
const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26

/** A falha diz que o conteúdo do arquivo está estragado (e não só que não deu para abrir agora). */
export function isDamage(e: unknown): boolean {
  const code = (e as { errcode?: number }).errcode
  return typeof code === 'number' && ((code & 0xff) === SQLITE_CORRUPT || (code & 0xff) === SQLITE_NOTADB)
}

type Probe =
  | { kind: 'novo' }
  | { kind: 'grao'; version: number }
  | { kind: 'falha'; reason: StartupFailure; detail: string; newerVersion?: boolean }

const unreadable = (e: unknown): Probe =>
  isDamage(e)
    ? { kind: 'falha', reason: 'corrompido', detail: DETAIL.damaged }
    : { kind: 'falha', reason: 'inacessivel', detail: DETAIL.inaccessible }

/** Há cópias ou arquivos guardados de lado: um banco que some não é uma primeira abertura. */
function hasKeptData(userDataDir: string, backupsDir: string): boolean {
  const any = (dir: string, re: RegExp) => {
    try {
      return readdirSync(dir).some((n) => re.test(n))
    } catch {
      return false // pasta que não existe (ou não é pasta)
    }
  }
  return any(backupsDir, /^(auto|pre-importacao|pre-migracao)-.*\.db$/) || any(userDataDir, /^(corrompido|anterior)-.*\.db$/)
}

/**
 * Olha o banco antes de abrir do jeito normal (que liga o WAL e migra): uma conexão comum, só com
 * leituras, não muda nenhum byte de um arquivo que não seja do Grão ou seja de versão mais nova.
 */
function probe(livePath: string, latest: number, missingOk: boolean): Probe {
  let size: number
  try {
    const st = existsSync(livePath) ? statSync(livePath) : null
    if (st && !st.isFile()) return { kind: 'falha', reason: 'inacessivel', detail: DETAIL.inaccessible }
    size = st ? st.size : -1
  } catch (e) {
    return unreadable(e)
  }
  if (size <= 0) return missingOk ? { kind: 'novo' } : { kind: 'falha', reason: 'ausente', detail: DETAIL.missing }
  let raw: DatabaseSync | null = null
  try {
    raw = new DatabaseSync(livePath)
    const read = (sql: string) => Number(Object.values(raw!.prepare(sql).get() ?? {})[0] ?? 0)
    const appId = read('PRAGMA application_id')
    const version = read('PRAGMA user_version')
    const empty = raw.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get() === undefined
    if (appId === 0 && empty) {
      return missingOk ? { kind: 'novo' } : { kind: 'falha', reason: 'ausente', detail: DETAIL.missing }
    }
    if (appId !== APP_ID) return { kind: 'falha', reason: 'corrompido', detail: DETAIL.notGrao }
    if (version > latest) return { kind: 'falha', reason: 'migracao', detail: DETAIL.newer, newerVersion: true }
    const check = raw.prepare('PRAGMA integrity_check(1)').all() as { integrity_check: string }[]
    if (check.length !== 1 || check[0].integrity_check !== 'ok') return { kind: 'falha', reason: 'corrompido', detail: DETAIL.damaged }
    return { kind: 'grao', version }
  } catch (e) {
    console.error('abertura: o banco não pôde ser lido', e)
    return unreadable(e)
  } finally {
    raw?.close()
  }
}

/** Hora da última mudança de um arquivo, ou `-Infinity` se ele não existe. */
function mtimeMs(path: string): number {
  try {
    return statSync(path).mtimeMs
  } catch {
    return -Infinity
  }
}

/** `AAAAMMDD-HHMMSS` (hora local) em milissegundos. */
const stampMs = (s: string) =>
  new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(9, 11), +s.slice(11, 13), +s.slice(13, 15)).getTime()

/**
 * Caminho da cópia antes de migrar da `version`: reaproveita a mais nova dessa versão só se ela é
 * mais nova que a última mudança do banco (mtime de grao.db e de grao.db-wal); senão um nome novo.
 * Uma migração que falha a cada abertura não gera uma cópia por vez, e uma cópia velha (o banco mudou
 * depois dela) nunca passa por cópia de agora. Reconhece também o nome antigo `pre-migracao-v<N>.db`.
 *
 * Na dúvida, cópia nova (uma a mais custa disco; uma velha custa dados): a cópia com hora depois de
 * `now` (relógio adiantado quando foi feita) nunca é reaproveitada, e no nome novo a hora do nome,
 * que é o registro de quando a cópia foi feita, também não pode ser depois de `now` nem antes da
 * última mudança do banco (comparada em segundos, a precisão do nome).
 */
export function preMigrationCopy(backupsDir: string, livePath: string, version: number, now: Date): { path: string; reuse: boolean } {
  const ofVersion = new RegExp(`^pre-migracao-v${version}(?:-(\\d{8}-\\d{6}))?(-\\d+)?\\.db$`)
  let newest: { path: string; at: number; named: number | null } | null = null
  let names: string[] = []
  try {
    names = readdirSync(backupsDir)
  } catch {
    // sem a pasta: nenhuma cópia ainda
  }
  for (const name of names) {
    const m = ofVersion.exec(name)
    if (!m) continue
    const path = join(backupsDir, name)
    const at = mtimeMs(path)
    if (!newest || at > newest.at) newest = { path, at, named: m[1] ? stampMs(m[1]) : null }
  }
  const changed = Math.max(mtimeMs(livePath), mtimeMs(`${livePath}-wal`))
  const reusable =
    newest !== null &&
    newest.at > changed &&
    newest.at <= now.getTime() &&
    (newest.named === null || (newest.named <= now.getTime() && newest.named >= Math.floor(changed / 1000) * 1000))
  if (reusable) return { path: newest!.path, reuse: true }
  return { path: freePath(backupsDir, `pre-migracao-v${version}-${stamp(now)}`), reuse: false }
}

export interface StartupOptions {
  /** Só nos testes. */
  migrations?: Migration[]
  /**
   * Cria um banco vazio mesmo se o arquivo sumiu e há cópias guardadas ("Começar do zero"). Sem
   * isso, um banco ausente só é criado na primeira abertura (sem nada guardado na pasta).
   */
  allowFresh?: boolean
}

/**
 * Abre `<userDataDir>/grao.db`, migrando se preciso, e faz a cópia automática do dia. Nunca apaga
 * nem sobrescreve o banco: se ele não abrir, devolve o motivo (as cópias guardadas, a tela de
 * recuperação lista pelo DataHost).
 */
export function startup(userDataDir: string, now: Date, options: StartupOptions = {}): Startup {
  const migrations = options.migrations ?? MIGRATIONS
  const fail = (reason: StartupFailure, detail: string, newerVersion?: boolean): Startup => ({
    ok: false, reason, detail, ...(newerVersion ? { newerVersion } : {})
  })
  // Lista de migrações inválida: recusada antes de escrever qualquer arquivo (nem a cópia de segurança).
  try {
    assertMigrationList(migrations)
  } catch (e) {
    console.error('abertura:', e)
    return fail('migracao', DETAIL.migration)
  }
  mkdirSync(userDataDir, { recursive: true })
  const livePath = join(userDataDir, DB_FILE)
  const backupsDir = join(userDataDir, BACKUPS_DIR)

  // Restos de uma importação ou cópia interrompida no meio.
  for (const dir of [userDataDir, backupsDir]) {
    try {
      cleanTemp(dir)
    } catch (e) {
      console.error('abertura: não foi possível limpar temporários', e)
    }
  }

  const latest = Math.max(...migrations.map((m) => m.version))
  const missingOk = options.allowFresh === true || !hasKeptData(userDataDir, backupsDir)
  const found = probe(livePath, latest, missingOk)
  if (found.kind === 'falha') return fail(found.reason, found.detail, found.newerVersion)

  if (found.kind === 'grao' && found.version >= 1 && found.version < latest) {
    try {
      const copy = preMigrationCopy(backupsDir, livePath, found.version, now)
      if (!copy.reuse) {
        mkdirSync(backupsDir, { recursive: true })
        copyLive(livePath, copy.path, now)
      }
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
    return isDamage(e) ? fail('corrompido', DETAIL.damaged) : fail('inacessivel', DETAIL.inaccessible)
  }
  try {
    migrate(db, migrations)
  } catch (e) {
    db.close()
    if (e instanceof NewerDatabaseError) return fail('migracao', DETAIL.newer, true)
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
