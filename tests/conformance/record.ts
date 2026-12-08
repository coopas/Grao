// Gravadores do projeto `record` do Vitest (ver record.setup.ts): roteiros de canais, vetores dourados e
// arquivos de backup. Cada arquivo de teste roda num processo à parte; os vetores e as entradas do manifesto
// vão para pedaços em PARTS, juntados por coverage.gen.test.ts no fim.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'
import {
  bridgeArgs, dumpFile, dumpWith, format, formatDump, formatTranscript, normalizeWal, OUT, parseLocal, PARTS, repoRelative, sha12, slug, stampOf, viaJson,
  writeText, type Dump
} from './canon'
import type { Db } from '../../src/main/db/connection'
import { IMPORT_STAMP, setSqlClock, sqlClockOf, sqlClockOfStamp } from './clock'

// ---------------------------------------------------------------------------------------------------------
// Conexões: os métodos originais de cada `Db`, guardados ao abrir. O retrato usa estes, nunca os da conexão:
// um teste que espiona `db.all` (e confere que ele não foi chamado) não pode ver as consultas do gravador.

type Methods = Pick<Db, 'all' | 'run' | 'get' | 'exec' | 'transaction'>
const originals = new WeakMap<Db, Methods>()

export function rememberDb(db: Db): Db {
  originals.set(db, { all: db.all, run: db.run, get: db.get, exec: db.exec, transaction: db.transaction })
  return db
}

const allOf = (db: Db) => {
  const all = originals.get(db)?.all ?? db.all.bind(db)
  return (sql: string) => all<Record<string, unknown>>(sql)
}
/** Retrato canônico de um `Db`, sem máscara: `created_at`/`updated_at` saem como gravados. */
export const dumpDb = (db: Db): Dump => dumpWith(allOf(db), false)

/**
 * Um método da conexão foi trocado por uma implementação falsa (falha de disco simulada): o replay não teria como
 * repetir. `getMockImplementation()` do Vitest devolve a próxima a rodar: a de `mockImplementation`/`mockReturnValue`
 * ou a primeira ainda não usada de `mockImplementationOnce`/`mockReturnValueOnce`; numa espia simples, `undefined`
 * (ela chama o original, e a chamada é gravada normalmente). A chamada falsa não vira passo e força um `load`.
 */
function tampered(db: Db): boolean {
  const orig = originals.get(db)
  if (!orig) return false
  return (Object.keys(orig) as (keyof Methods)[]).some((k) => {
    const current = db[k] as unknown as { getMockImplementation?: () => unknown }
    return current !== orig[k] && typeof current.getMockImplementation === 'function' && current.getMockImplementation() !== undefined
  })
}

const isMock = (f: unknown): f is { getMockImplementation: () => unknown } =>
  typeof f === 'function' && (f as { _isMockFunction?: unknown })._isMockFunction === true

/** Módulos que os canais usam; uma espia numa função deles mudaria o que o canal faz sem o replay saber. */
let watched: Record<string, Record<string, unknown>> = {}
export function watchModules(modules: Record<string, Record<string, unknown>>): void { watched = modules }

/** Falha em voz alta (em vez de gravar) se algum teste espionou uma função de módulo que os canais usam. */
function assertNoModuleSpies(channel: string): void {
  for (const [module, exports] of Object.entries(watched)) {
    for (const [name, f] of Object.entries(exports)) {
      if (isMock(f)) throw new Error(`gravação: ${channel} com ${module}.${name} espionado; o replay não reproduziria esta chamada`)
    }
  }
}

// ---------------------------------------------------------------------------------------------------------
// Contexto do teste que está rodando.

/** O arquivo de teste que está rodando, relativo à raiz (`tests/main/ipc.test.ts`). */
export const testFile = (): string => repoRelative(expect.getState().testPath ?? '')
const testName = () => expect.getState().currentTestName ?? ''
export const sourceOf = () => `${testFile()} > ${testName()}`

// ---------------------------------------------------------------------------------------------------------
// Roteiros de canais.

export type Step = Record<string, unknown>
interface Transcript {
  name: string
  source: string
  steps: Step[]
  /** Retrato depois do último passo (JSON): o que o replay tem agora; o `dump` final sai dele. */
  last: string
  forceLoad: boolean
  /** Motivo para não gravar este roteiro (o replay não teria como reproduzir). */
  invalid: string | null
  /** Roteiro escrito à mão: nenhum passo pode ser pulado nem precisar de `load`. */
  strict: boolean
  /** Tamanho aproximado dos passos gravados; passando de `TRANSCRIPT_MAX`, o roteiro para ali (`full`). */
  size: number
  full: boolean
}

/** Um roteiro de suíte gravada para de crescer aqui (o resto do teste roda sem gravar). */
const TRANSCRIPT_MAX = 100_000

let fresh: { json: string } | null = null
let freshFactory: (() => Db) | null = null
/** Banco novo e migrado (de onde todo replay parte). */
export function setFreshFactory(f: () => Db): void { freshFactory = f }
function freshDump() {
  if (!fresh) {
    const db = freshFactory!()
    fresh = { json: JSON.stringify(dumpDb(db)) }
    db.close()
  }
  return fresh
}

let current: Transcript | null = null
const usedNames = new Set<string>()

export function startTranscript(name: string, source: string, strict = false): void {
  let unique = name
  for (let n = 2; usedNames.has(unique); n++) unique = `${name}-${n}`
  usedNames.add(unique)
  const f = freshDump()
  current = { name: unique, source, steps: [], last: f.json, forceLoad: false, invalid: null, strict, size: 0, full: false }
}

/** Grava o roteiro (com o retrato final) e devolve o nome; nada se não teve chamada ou não dá para reproduzir. */
export function endTranscript(): string | null {
  const t = current
  current = null
  if (!t) return null
  if (t.invalid) {
    if (t.strict) throw new Error(`roteiro ${t.name}: ${t.invalid}`)
    return null
  }
  if (!t.steps.some((s) => s.op === 'call')) return null
  if (t.steps[t.steps.length - 1].op !== 'dump') t.steps.push({ op: 'dump', tables: JSON.parse(t.last) })
  writeText(join(OUT, 'transcripts', `${t.name}.json`), formatTranscript({ name: t.name, source: t.source, steps: t.steps }))
  return t.name
}

export function pushStep(step: Step): void {
  current?.steps.push(step)
}

/** Depois de mudar o banco por fora dos canais num roteiro escrito à mão (`sql`): o retrato novo, sem `load`. */
export function noteChange(db: Db): void {
  const t = current
  if (!t) return
  const json = JSON.stringify(dumpDb(db))
  if (json !== t.last) {
    t.steps.push({ op: 'dump', tables: JSON.parse(json) })
    t.last = json
  }
}

type Handler = (...args: unknown[]) => unknown

/** Embrulha os canais de `buildHandlers`: cada chamada vira um passo do roteiro corrente. */
export function wrapHandlers(handlers: Record<string, Handler>, getDb: () => Db, now?: () => Date): Record<string, Handler> {
  const out: Record<string, Handler> = {}
  for (const [channel, fn] of Object.entries(handlers)) out[channel] = (...args) => recordCall(channel, fn, args, getDb, now)
  return out
}

function recordCall(channel: string, fn: Handler, args: unknown[], getDb: () => Db, now?: () => Date): unknown {
  const t = current
  if (!t || t.invalid || t.full) return fn(...args)
  if (!now) {
    t.invalid = `${channel} chamado sem relógio injetado`
    return fn(...args)
  }
  let db: Db | null = null
  try {
    db = getDb()
  } catch {
    db = null
  }
  const sent = bridgeArgs(args)
  if (!db || tampered(db) || sent === null) {
    if (t.strict) t.invalid = `${channel}: chamada que o replay não reproduz (${!db ? 'sem banco' : sent === null ? 'argumentos fora do JSON' : 'conexão falsa'})`
    t.forceLoad = true
    return fn(...args)
  }
  const before = JSON.stringify(dumpDb(db))
  if (t.forceLoad || before !== t.last) {
    if (t.strict) t.invalid = `${channel}: o banco mudou por fora dos canais`
    t.steps.push({ op: 'load', tables: JSON.parse(before) })
    t.last = before
    t.forceLoad = false
  }
  const at = now()
  const step: Step = { op: 'call', channel, args: sent, now: stampOf(at) }
  let result: unknown
  let error: unknown = null
  let failed = false
  assertNoModuleSpies(channel)
  setSqlClock(sqlClockOf(at))
  try {
    result = fn(...args)
  } catch (e) {
    failed = true
    error = e
  } finally {
    setSqlClock(null)
  }
  if (failed) step.threw = error instanceof Error ? error.message : String(error)
  else step.result = viaJson(result)
  t.steps.push(step)
  const after = JSON.stringify(dumpDb(db))
  t.size += JSON.stringify(step).length
  if (after !== before) {
    t.steps.push({ op: 'dump', tables: JSON.parse(after) })
    t.size += after.length
  }
  t.last = after
  if (!t.strict && t.size > TRANSCRIPT_MAX) t.full = true
  if (failed) throw error
  return result
}

// ---------------------------------------------------------------------------------------------------------
// Vetores dourados: cada função exportada de src/core e de shared/dates, validate e backup, embrulhada.

export interface Vector { fn: string; args: unknown[]; result?: unknown; threw?: string }
const vectors = new Map<string, Vector>()
const perFn = new Map<string, number>()
let goldenOn = false
/** Nas suítes (não nas varreduras): no máximo tantos vetores por função e por arquivo, com argumentos pequenos. */
let suiteLimits = true
const SUITE_PER_FN = 40
const SUITE_VECTOR_MAX = 2048
/** Os validadores levam o contexto inteiro (contas, categorias e cartões de `makeEnv`): mais espaço para eles. */
const VALIDATE_PER_FN = 100
const VALIDATE_VECTOR_MAX = 8192
/** Só a chamada de fora: o que uma regra chama dentro dela não vira vetor (o vetor de fora já prende o resultado). */
let depth = 0
export function setGoldenOn(on: boolean, limits = true): void {
  goldenOn = on
  suiteLimits = limits
}

const FAIL = Symbol('fora do JSON')

/** Valor no formato dos vetores: `Set` → { "$set": [...] }; NaN e infinitos → { "$num": "NaN" }; função, Date e Map não entram. */
export function encode(v: unknown): unknown {
  if (v === undefined) return FAIL
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v
  if (typeof v === 'number') return Number.isFinite(v) ? (Object.is(v, -0) ? 0 : v) : { $num: String(v) }
  if (typeof v !== 'object') return FAIL
  if (v instanceof Set) {
    const items = [...v].map(encode)
    return items.includes(FAIL) ? FAIL : { $set: items }
  }
  if (Array.isArray(v)) {
    const items = v.map(encode)
    return items.includes(FAIL) ? FAIL : items
  }
  if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) return FAIL
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v)) {
    if (x === undefined) continue
    const e = encode(x)
    if (e === FAIL) return FAIL
    out[k] = e
  }
  return out
}

export function encodeArgs(args: unknown[]): unknown[] | null {
  const list = [...args]
  while (list.length && list[list.length - 1] === undefined) list.pop()
  const out = list.map(encode)
  return out.includes(FAIL) ? null : out
}

/** Guarda um vetor (o primeiro de cada `fn` + `args`). */
export function pushVector(v: Vector): void {
  const key = JSON.stringify([v.fn, v.args])
  if (!vectors.has(key)) vectors.set(key, v)
}

function keep(v: Vector): void {
  const before = vectors.size
  pushVector(v)
  if (vectors.size > before) perFn.set(v.fn, (perFn.get(v.fn) ?? 0) + 1)
}

const isClass = (f: unknown) => typeof f === 'function' && /^class[\s{]/.test(Function.prototype.toString.call(f))

/** O módulo com cada função exportada embrulhada (classes e constantes ficam como estão). */
export function wrapModule<T extends Record<string, unknown>>(module: string, exports: T): T {
  const out: Record<string, unknown> = { ...exports }
  for (const [name, f] of Object.entries(exports)) {
    if (typeof f !== 'function' || isClass(f)) continue
    const fn = f as (...a: unknown[]) => unknown
    const id = `${module}.${name}`
    out[name] = function (this: unknown, ...args: unknown[]) {
      if (!goldenOn || depth > 0) return fn.apply(this, args)
      let enc = encodeArgs(args)
      const [perFnMax, vectorMax] = module === 'validate' ? [VALIDATE_PER_FN, VALIDATE_VECTOR_MAX] : [SUITE_PER_FN, SUITE_VECTOR_MAX]
      if (enc && suiteLimits && ((perFn.get(id) ?? 0) >= perFnMax || JSON.stringify(enc).length > vectorMax)) enc = null
      let result: unknown
      depth++
      try {
        result = fn.apply(this, args)
      } catch (e) {
        if (enc) keep({ fn: id, args: enc, threw: String(e) })
        throw e
      } finally {
        depth--
      }
      const r = result === undefined ? null : encode(result)
      const small = !suiteLimits || JSON.stringify(enc).length + (r === FAIL ? 0 : JSON.stringify(r).length) <= vectorMax
      if (enc && r !== FAIL && small) keep({ fn: id, args: enc, result: r })
      return result
    }
  }
  return out as T
}

// ---------------------------------------------------------------------------------------------------------
// Arquivos de backup: cada arquivo inspecionado ou importado nas suítes de backup vira uma fixture
// (conformance/files/rec/<sha12>.grao), com o resultado da inspeção e o desfecho de importá-lo numa pasta de
// dados nova (banco vazio migrado), como o Rust fará na Tarefa 12.

export interface ManifestEntry {
  file: string
  sidecars: string[]
  inspect: unknown
  import: { ok: true; dump: string } | { ok: false; error: string; codes?: string[] }
  source: string
}
const entries: ManifestEntry[] = []
const seenFiles = new Set<string>()
const seenCsv = new Set<string>()
let filesOn = false
export function setFilesOn(on: boolean): void { filesOn = on }
export const filesActive = () => filesOn

/** Acima disso o arquivo não vira fixture (o banco de 50 mil lançamentos). */
export const MAX_FIXTURE_BYTES = 512 * 1024

export interface FileTools {
  inspectBackup: (path: string) => unknown
  importBackup: (o: { livePath: string; backupPath: string; backupsDir: string; now: Date }) => unknown
  freshLive: (path: string) => void
  failure: (e: unknown) => { ok: false; error: string; codes?: string[] }
}
let tools: FileTools | null = null
export function setFileTools(t: FileTools): void { tools = t }

/**
 * Agora fixo das importações de conferência (nomeia a cópia de segurança, que não entra em nada); o relógio do
 * SQLite vale o mesmo texto durante a importação (clock.ts, `IMPORT_STAMP`).
 */
export const IMPORT_NOW = parseLocal(IMPORT_STAMP)

/** As classes de erro que `importBackup` lança (as de src/main/backup/import e o `ExpectedError` dos repositórios). */
export interface ImportErrors {
  BackupRefusedError: abstract new (...a: never[]) => Error & { reason: string }
  DataAtRiskError: abstract new (...a: never[]) => Error
  ReplaceUndoneError: abstract new (...a: never[]) => Error
  ExpectedError: abstract new (...a: never[]) => Error & { codes: string[] }
}

/** A frase do `failure()` de ipc.ts para um erro sem diagnóstico durante a troca. */
const REPLACE_UNKNOWN =
  'Algo deu errado durante a troca dos dados. Antes de trocar, o Grão guarda uma cópia na pasta backups; abra a pasta dos dados para conferir antes de continuar.'

/** `failure()` de ipc.ts (linhas 61-93) para o que a importação lança: o desfecho de uma entrada do manifesto. */
export const importFailure = (k: ImportErrors) => (e: unknown): { ok: false; error: string; codes?: string[] } => {
  if (e instanceof k.BackupRefusedError) return { ok: false, error: e.message, codes: [e.reason] }
  if (e instanceof k.DataAtRiskError) return { ok: false, error: e.message, codes: ['dados-em-risco'] }
  if (e instanceof k.ReplaceUndoneError) return { ok: false, error: e.message, codes: ['desfeito'] }
  if (e instanceof k.ExpectedError) return { ok: false, error: e.message, codes: e.codes }
  return { ok: false, error: REPLACE_UNKNOWN }
}

/**
 * Copia `path` (e o `-wal` ao lado, com o salt fixo) para `files/<dir>/<nome>`, inspeciona e importa a cópia
 * numa pasta nova, e guarda a entrada do manifesto. `name` ausente: o sha256 dos bytes (12 dígitos).
 */
export function captureFile(path: string, source: string, opts: { dir?: string; name?: string } = {}): ManifestEntry | null {
  let main: Buffer
  try {
    if (!statSync(path).isFile() || statSync(path).size > MAX_FIXTURE_BYTES) return null
    main = readFileSync(path)
  } catch {
    return null
  }
  const wal = existsSync(`${path}-wal`) ? normalizeWal(readFileSync(`${path}-wal`)) : null
  const dir = opts.dir ?? 'rec'
  const base = opts.name ?? `${sha12(main, ...(wal ? [wal] : []))}.grao`
  const file = `${dir}/${base}`
  if (seenFiles.has(file)) return null
  seenFiles.add(file)
  const target = join(OUT, 'files', dir, base)
  writeText(target, main)
  if (wal) writeText(`${target}-wal`, wal)
  const entry: ManifestEntry = {
    file, sidecars: wal ? [`${file}-wal`] : [], inspect: viaJson(tools!.inspectBackup(target)), import: importOutcome(target, file), source
  }
  entries.push(entry)
  return entry
}

function importOutcome(target: string, file: string): ManifestEntry['import'] {
  const box = mkdtempSync(join(tmpdir(), 'grao-fx-'))
  const livePath = join(box, 'grao.db')
  const quiet = console.error
  console.error = () => {}
  try {
    tools!.freshLive(livePath)
    setSqlClock(sqlClockOfStamp(IMPORT_STAMP))
    try {
      tools!.importBackup({ livePath, backupPath: target, backupsDir: join(box, 'backups'), now: IMPORT_NOW })
    } catch (e) {
      return tools!.failure(e)
    } finally {
      setSqlClock(null)
    }
    const dump = file.replace(/\.(grao|db)$/, '') + '.dump.json'
    writeText(join(OUT, 'files', dump), `${formatDump(dumpFile(livePath))}\n`)
    return { ok: true, dump }
  } finally {
    console.error = quiet
    rmSync(box, { recursive: true, force: true })
  }
}

/** `transactionsCsv(db)` numa suíte gravada: roteiro `load` + `csv`, e a planilha em files/csv/. */
export function captureCsv(db: Db, csv: string, source: string): void {
  if (Buffer.byteLength(csv) > MAX_FIXTURE_BYTES) return
  const tables = dumpDb(db)
  const name = `csv-${sha12(Buffer.from(JSON.stringify(tables)), Buffer.from(csv))}`
  if (seenCsv.has(name)) return
  seenCsv.add(name)
  writeText(join(OUT, 'files', 'csv', `${name}.csv`), Buffer.from(csv, 'utf8'))
  writeText(join(OUT, 'transcripts', `${name}.json`), formatTranscript({ name, source, steps: [{ op: 'load', tables }, { op: 'csv', file: `${name}.csv` }] }))
}

// ---------------------------------------------------------------------------------------------------------
// Pedaços de cada arquivo de teste.

export function flushParts(file: string): void {
  const key = slug(file || 'sem-arquivo', 200)
  if (vectors.size) writePart('golden', key, [...vectors.values()])
  if (entries.length) writePart('manifest', key, entries)
  vectors.clear()
  perFn.clear()
  entries.length = 0
}

function writePart(kind: string, key: string, value: unknown): void {
  mkdirSync(join(PARTS, kind), { recursive: true })
  writeText(join(PARTS, kind, `${key}.json`), format(value))
}
