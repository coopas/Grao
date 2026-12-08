import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { openDb, type Db } from './db/connection'
import { APP_ID, ForeignDatabaseError, MIGRATIONS, MigrationError, NewerDatabaseError, assertMigrationList, migrate, type Migration } from './db/migrate'
import { structureProblem } from './db/schema'
import { runAutoBackup } from './backup/auto'
import { cleanTemp, freePath, stamp } from './backup/files'
import { copyLive } from './backup/import'
import { generateDue } from './repo/recurrences'
import { todayLocal } from '@shared/dates'

export type StartupFailure = 'corrompido' | 'ausente' | 'inacessivel' | 'migracao'

/** Por que o arquivo não abriu, quando não é "ocupado": a pasta não aceita gravação, ou o disco está cheio. */
export type AccessProblem = 'somente-leitura' | 'disco-cheio'

export type Startup =
  | { ok: true; db: Db }
  | { ok: false; reason: StartupFailure; detail: string; newerVersion?: boolean; access?: AccessProblem }

export const DB_FILE = 'grao.db'
export const BACKUPS_DIR = 'backups'

export const DETAIL = {
  damaged: 'O arquivo de dados está danificado e não pôde ser aberto.',
  notGrao: 'O arquivo de dados não é um banco do Grão.',
  wrongShape:
    'O arquivo de dados tem o carimbo do Grão, mas não a forma dos dados que o Grão grava (tabelas faltando ou a mais). Ele não foi apagado nem mudado.',
  missing: 'O arquivo de dados não foi encontrado na pasta dos dados, ou está vazio.',
  inaccessible:
    'O arquivo de dados não pôde ser aberto agora; talvez outro programa esteja usando o arquivo. Até onde o Grão consegue ver, não há nada de errado com os dados.',
  readOnly:
    'A pasta de dados não aceita gravação (sem permissão, ou num disco só de leitura). O Grão precisa gravar nela para abrir os dados; nada foi mudado.',
  diskFull: 'O disco está cheio: o Grão não consegue gravar na pasta de dados. Nada foi mudado.',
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
  | { kind: 'falha'; reason: StartupFailure; detail: string; newerVersion?: boolean; access?: AccessProblem }

const SQLITE_READONLY = 8
const SQLITE_FULL = 13
const READ_ONLY_CODES = ['EACCES', 'EPERM', 'EROFS']

/**
 * Falha de acesso em palavras: a pasta que não aceita gravação (EACCES, EPERM, EROFS; SQLITE_READONLY) e o disco
 * cheio (ENOSPC; SQLITE_FULL) têm frase própria; o resto (BUSY, LOCKED, CANTOPEN…) é "talvez outro programa".
 */
export function accessFailure(e: unknown): { detail: string; access?: AccessProblem } {
  const { code, errcode } = (e ?? {}) as { code?: unknown; errcode?: unknown }
  const primary = typeof errcode === 'number' ? errcode & 0xff : null
  if (code === 'ENOSPC' || primary === SQLITE_FULL) return { detail: DETAIL.diskFull, access: 'disco-cheio' }
  if ((typeof code === 'string' && READ_ONLY_CODES.includes(code)) || primary === SQLITE_READONLY) {
    return { detail: DETAIL.readOnly, access: 'somente-leitura' }
  }
  return { detail: DETAIL.inaccessible }
}

const unreadable = (e: unknown): Probe =>
  isDamage(e) ? { kind: 'falha', reason: 'corrompido', detail: DETAIL.damaged } : { kind: 'falha', reason: 'inacessivel', ...accessFailure(e) }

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
function probe(livePath: string, migrations: Migration[], missingOk: boolean): Probe {
  const latest = Math.max(...migrations.map((m) => m.version))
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
    // Já na versão do app: a estrutura (não o texto, que nunca deixa a pessoa de fora) é conferida aqui, antes de abrir do jeito normal (que liga o WAL).
    if (version === latest) {
      const problem = structureProblem({ all: <T,>(sql: string, ...p: unknown[]) => raw!.prepare(sql).all(...(p as SQLInputValue[])) as T[] }, migrations)
      if (problem !== null) {
        console.error('abertura: o banco não tem a forma do Grão', problem)
        return { kind: 'falha', reason: 'corrompido', detail: DETAIL.wrongShape }
      }
    }
    return { kind: 'grao', version }
  } catch (e) {
    console.error('abertura: o banco não pôde ser lido', e)
    return unreadable(e)
  } finally {
    raw?.close()
  }
}

/** sha256 dos bytes do arquivo. */
const fileHash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

/**
 * Guarda a cópia de antes de migrar da `version` e devolve o caminho da cópia que fica. Nenhum
 * relógio entra na conta: sempre faz uma cópia nova (`VACUUM INTO`, nome datado só como rótulo);
 * se outra cópia pré-migração dessa versão (nome novo ou antigo `pre-migracao-v<N>.db`) tem
 * exatamente os mesmos bytes, a nova é apagada, porque a antiga já protege esses mesmos dados. Uma
 * migração que falha a cada abertura fica então com uma cópia só, e qualquer mudança nos dados
 * gera outra. Se a comparação não der para fazer, as duas ficam. Lança se a cópia nova falhar.
 */
export function takePreMigrationCopy(backupsDir: string, livePath: string, version: number, now: Date): string {
  mkdirSync(backupsDir, { recursive: true })
  const fresh = freePath(backupsDir, `pre-migracao-v${version}-${stamp(now)}`)
  copyLive(livePath, fresh, now)

  const ofVersion = new RegExp(`^pre-migracao-v${version}(-\\d{8}-\\d{6})?(-\\d+)?\\.db$`)
  try {
    const freshHash = fileHash(fresh)
    for (const name of readdirSync(backupsDir)) {
      const other = join(backupsDir, name)
      if (other === fresh || !ofVersion.test(name)) continue
      try {
        // Conferido aqui mesmo, logo antes de apagar: a nova só sai se existe outra idêntica.
        if (fileHash(other) !== freshHash) continue
      } catch {
        continue // não deu para ler: não serve de garantia
      }
      rmSync(fresh)
      return other
    }
  } catch (e) {
    console.error('abertura: não deu para comparar a cópia antes da migração; as duas ficam', e)
  }
  return fresh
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
  const fail = (reason: StartupFailure, detail: string, newerVersion?: boolean, access?: AccessProblem): Startup => ({
    ok: false, reason, detail, ...(newerVersion ? { newerVersion } : {}), ...(access ? { access } : {})
  })
  const inaccessible = (e: unknown): Startup => {
    const why = accessFailure(e)
    return fail('inacessivel', why.detail, undefined, why.access)
  }
  // Lista de migrações inválida: recusada antes de escrever qualquer arquivo (nem a cópia de segurança).
  try {
    assertMigrationList(migrations)
  } catch (e) {
    console.error('abertura:', e)
    return fail('migracao', DETAIL.migration)
  }
  try {
    mkdirSync(userDataDir, { recursive: true })
  } catch (e) {
    console.error('abertura: a pasta dos dados não pôde ser criada', e)
    return inaccessible(e)
  }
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
  const found = probe(livePath, migrations, missingOk)
  if (found.kind === 'falha') return fail(found.reason, found.detail, found.newerVersion, found.access)

  if (found.kind === 'grao' && found.version >= 1 && found.version < latest) {
    try {
      takePreMigrationCopy(backupsDir, livePath, found.version, now)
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
    return isDamage(e) ? fail('corrompido', DETAIL.damaged) : inaccessible(e)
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
  // Carimbo e versão certos não bastam: com outra forma, toda tela falharia; vai para a recuperação. (Um banco
  // já na versão do app foi conferido em `probe`; aqui, o que acabou de ser migrado.)
  const problem = structureProblem(db, migrations)
  if (problem !== null) {
    console.error('abertura: o banco não tem a forma do Grão', problem)
    db.close()
    return fail('corrompido', DETAIL.wrongShape)
  }

  // A cópia do dia nunca impede a abertura.
  try {
    runAutoBackup(db, backupsDir, now)
  } catch (e) {
    console.error('abertura: cópia automática falhou', e)
  }
  // As cobranças das recorrências que venceram com o app fechado (depois da cópia do dia, que guarda os
  // dados de antes). Nunca impede a abertura: a falha vai para o log e a próxima geração tenta de novo.
  try {
    generateDue(db, todayLocal(now))
  } catch (e) {
    console.error('abertura: a geração das recorrências falhou', e)
  }
  return { ok: true, db }
}
