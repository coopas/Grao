// Autoconferência do gerador: refaz em TypeScript cada roteiro gravado e cada entrada do manifesto dos arquivos,
// do jeito que um replay conforme faz (conformance/README.md, "Replay conforme" e "Replay do manifesto"), e confere
// todo resultado e todo retrato. Roda no `npm run fixtures` e no
// `fixtures:check`: um retrato velho ou errado nunca chega a ser commitado.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { dumpFile, dumpWith, OUT, parseLocal, readJson, viaJson, type Dump } from './canon'
import { IMPORT_STAMP, setSqlClock, sqlClockOfStamp } from './clock'
import { IMPORT_NOW, importFailure, type ManifestEntry } from './record'
import { BackupRefusedError, DataAtRiskError, importBackup, inspectBackup, ReplaceUndoneError } from '../../src/main/backup/import'
import { ExpectedError } from '../../src/main/repo/errors'
import { openDb, type Db } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrate'
import { buildBackupHandlers, buildHandlers, type BackupUi } from '../../src/main/ipc'
import { createDataHost, type DataHost } from '../../src/main/data-host'
import { transactionsCsv } from '../../src/main/backup/csv'
import { applyTitleBar } from '../../src/main/title-bar'
import * as guard from '../../src/main/ipc-guards'

type Step = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
interface Transcript { name: string; source: string; steps: Step[] }

const FILES = join(OUT, 'files')
const transcripts = readdirSync(join(OUT, 'transcripts')).filter((n) => n.endsWith('.json')).sort()
  .map((n) => readJson<Transcript>(join(OUT, 'transcripts', n)))

/** Igualdade de JSON: objetos sem ordem de chave, listas em ordem, chave ausente ≠ null. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => same(x, (b as unknown[])[i]))
  const ka = Object.keys(a).sort()
  const kb = Object.keys(b).sort()
  return same(ka, kb) && ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

const dumpOf = (db: Db): Dump => dumpWith((sql) => db.all<Record<string, unknown>>(sql), false)

/** `load`: chaves estrangeiras desligadas, toda tabela esvaziada, as linhas do retrato com as colunas dele (rowid inclusive). */
function load(db: Db, d: Dump): void {
  db.exec('PRAGMA foreign_keys = OFF')
  try {
    for (const name of Object.keys(d.tables)) db.run(`DELETE FROM "${name}"`)
    for (const [name, t] of Object.entries(d.tables)) {
      const sql = `INSERT INTO "${name}" (${t.columns.map((c) => `"${c}"`).join(', ')}) VALUES (${t.columns.map(() => '?').join(', ')})`
      for (const row of t.rows) {
        db.run(sql, ...row.map((v) => (v && typeof v === 'object' && 'blob' in v ? Buffer.from(String((v as { blob: string }).blob), 'hex') : v)))
      }
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
}

/** Resultado de um passo `call`, como o canal entregaria pela ponte. */
async function invoke(fn: (...a: unknown[]) => unknown, args: unknown[]): Promise<{ result?: unknown; threw?: string }> {
  try {
    return { result: viaJson(await fn(...args)) }
  } catch (e) {
    return { threw: (e as Error).message }
  }
}

function differs(step: Step, got: { result?: unknown; threw?: string }): boolean {
  return 'threw' in step ? got.threw !== step.threw : !('result' in got) || !same(got.result, step.result)
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

/** Roteiros de canais de dados (escritos à mão, gravados das suítes e os de planilha). */
async function replayData(t: Transcript): Promise<string[]> {
  const problems: string[] = []
  const db = openDb(':memory:')
  migrate(db)
  let clock = '2026-12-08T12:00:00'
  const h = buildHandlers(() => db, () => parseLocal(clock))
  try {
    for (const [i, s] of t.steps.entries()) {
      if (s.op === 'load') load(db, s.tables)
      else if (s.op === 'sql') {
        setSqlClock(sqlClockOfStamp(s.now))
        try {
          db.exec(s.sql)
        } finally {
          setSqlClock(null)
        }
      } else if (s.op === 'call') {
        clock = s.now
        setSqlClock(sqlClockOfStamp(s.now))
        let got: { result?: unknown; threw?: string }
        try {
          got = await invoke(h[s.channel], s.args)
        } finally {
          setSqlClock(null)
        }
        if (differs(s, got)) problems.push(`${t.name} passo ${i} ${s.channel}: esperado ${JSON.stringify(s.result ?? s.threw).slice(0, 300)}, veio ${JSON.stringify(got).slice(0, 300)}`)
      } else if (s.op === 'dump') {
        if (!same(dumpOf(db), s.tables)) problems.push(`${t.name} passo ${i}: retrato diferente`)
      } else if (s.op === 'csv') {
        if (!Buffer.from(transactionsCsv(db), 'utf8').equals(readFileSync(join(FILES, 'csv', s.file)))) problems.push(`${t.name} passo ${i}: planilha ${s.file} diferente`)
      } else problems.push(`${t.name} passo ${i}: passo desconhecido ${s.op}`)
    }
  } finally {
    db.close()
  }
  return problems
}

class FakeUi implements BackupUi {
  nextSave: string | null = null
  nextOpen: string | null = null
  events: Record<string, unknown> = {}
  async chooseSavePath(kind: 'backup' | 'csv', name: string) { this.events.saveAsked = { kind, name }; return this.nextSave }
  async chooseBackupFile() { this.events.openAsked = true; return this.nextOpen }
  async openFolder(path: string) { this.events.opened = path }
  reload() { this.events.reloaded = true }
}

/** Fluxos de backup: pastas descartáveis no lugar de {{DATA}} e {{OUT}}, a BackupUi falsa e os passos de arquivo. */
async function replayFlow(t: Transcript): Promise<string[]> {
  const problems: string[] = []
  const root = mkdtempSync(join(tmpdir(), 'grao-replay-'))
  const data = join(root, 'dados')
  const out = join(root, 'fora')
  mkdirSync(data, { recursive: true })
  mkdirSync(out, { recursive: true })
  const sep = process.platform === 'win32' ? '\\' : '/'
  const path = (p: string) => p.replace('{{DATA}}', data).replace('{{OUT}}', out).replace('{{FILES}}', FILES).split('/').join(sep)
  const untok = (x: unknown): unknown =>
    typeof x === 'string' && x.includes('{{') ? path(x) : Array.isArray(x) ? x.map(untok) : x
  const tok = (x: unknown): unknown => {
    if (typeof x === 'string') {
      let s = x
      for (const [r, m] of [[data, '{{DATA}}'], [out, '{{OUT}}'], [FILES, '{{FILES}}']] as const) for (const f of [r, r.split('\\').join('/')]) s = s.split(f).join(m)
      return s.includes('{{') ? s.split('\\').join('/') : s
    }
    if (Array.isArray(x)) return x.map(tok)
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, tok(v)]))
    return x
  }
  let clock = '2026-12-08T12:00:00'
  const now = () => parseLocal(clock)
  const ui = new FakeUi()
  let host = null as DataHost | null
  let h: Record<string, (...a: unknown[]) => unknown> = {}
  const start = () => {
    host?.close()
    host = createDataHost(data, now)
    h = { ...buildHandlers(() => host!.db(), now), ...buildBackupHandlers(host, ui, now) }
    setSqlClock(sqlClockOfStamp(clock))
    try {
      host.start()
    } finally {
      setSqlClock(null)
    }
  }
  try {
    for (const [i, s] of t.steps.entries()) {
      const where = `${t.name} passo ${i}`
      if (s.op === 'start' || s.op === 'restart') {
        clock = s.now
        start()
      } else if (s.op === 'stop') {
        host?.close()
        host = null
      } else if (s.op === 'ui') {
        ui.nextSave = s.nextSave === null ? null : path(s.nextSave)
        ui.nextOpen = s.nextOpen === null ? null : path(s.nextOpen)
      } else if (s.op === 'fs') {
        if (s.copy) {
          mkdirSync(join(path(s.copy.to), '..'), { recursive: true })
          copyFileSync(path(s.copy.from), path(s.copy.to))
        } else if (s.touch) for (const p of s.touch) utimesSync(path(p), parseLocal(s.at), parseLocal(s.at))
        else if (s.write !== undefined) writeFileSync(path(s.write), s.text)
        else if (s.remove !== undefined) rmSync(path(s.remove), { force: true })
        else if (s.exists !== undefined) { if (existsSync(path(s.exists)) !== s.result) problems.push(`${where}: exists`) }
        else if (s.list !== undefined) {
          const names = existsSync(path(s.list)) ? readdirSync(path(s.list)).sort() : []
          if (!same(names, s.result)) problems.push(`${where}: list ${JSON.stringify(names)}`)
        }
      } else if (s.op === 'call') {
        clock = s.now
        ui.events = {}
        setSqlClock(sqlClockOfStamp(s.now))
        let got: { result?: unknown; threw?: string }
        try {
          got = await invoke(h[s.channel], untok(s.args) as unknown[])
        } finally {
          setSqlClock(null)
        }
        const mine = { ...(got.threw !== undefined ? { threw: tok(got.threw) } : { result: tok(got.result) }), ...(tok(ui.events) as object) }
        const theirs = Object.fromEntries(Object.entries(s).filter(([k]) => !['op', 'channel', 'args', 'now'].includes(k)))
        if (!same(mine, theirs)) problems.push(`${where} ${s.channel}: esperado ${JSON.stringify(theirs).slice(0, 300)}, veio ${JSON.stringify(mine).slice(0, 300)}`)
      } else if (s.op === 'dump') {
        if (!host || host.status() !== null || !same(dumpOf(host.db()), s.tables)) problems.push(`${where}: retrato diferente`)
      } else problems.push(`${where}: passo desconhecido ${s.op}`)
    }
  } finally {
    host?.close()
    rmSync(root, { recursive: true, force: true })
  }
  return problems
}

/** A barra de título: a guarda e o `plain` de registerIpc, com uma janela falsa. */
function replayTitleBar(t: Transcript): string[] {
  const win = { isDestroyed: () => false, setTitleBarOverlay: () => {} }
  return t.steps.flatMap((s, i) => {
    let got: { result?: unknown; threw?: string }
    try {
      applyTitleBar(win as never, guard.titleBarState(s.args[0]), 'win32')
      got = { result: null }
    } catch (e) {
      got = { threw: (e as Error).message }
    }
    return differs(s, got) ? [`${t.name} passo ${i}`] : []
  })
}

describe('replay em TypeScript de cada roteiro gravado', () => {
  test('há roteiros', () => expect(transcripts.length).toBeGreaterThan(100))
  test.each(transcripts.map((t) => [t.name, t] as const))('%s', async (_name, t) => {
    const problems = t.source === 'fluxo de backup' ? await replayFlow(t) : t.source === 'casca' ? replayTitleBar(t) : await replayData(t)
    expect(problems).toEqual([])
  })
})

/**
 * Uma entrada do manifesto: o arquivo (e os anexos) copiados para uma pasta nova com o mesmo nome; `inspectBackup`
 * igual a `inspect`; um banco vazio migrado como dados atuais; `importBackup` com agora e relógio do SQLite em
 * `IMPORT_STAMP`; o desfecho (como o `failure()` de ipc.ts) igual a `import` e, se deu certo, o retrato igual ao
 * `dump` gravado.
 */
function replayManifestEntry(e: ManifestEntry): string[] {
  const problems: string[] = []
  const box = mkdtempSync(join(tmpdir(), 'grao-manifesto-'))
  try {
    const src = join(box, 'origem')
    mkdirSync(src)
    const target = join(src, basename(e.file))
    for (const f of [e.file, ...e.sidecars]) copyFileSync(join(FILES, f), join(src, basename(f)))
    const inspected = viaJson(inspectBackup(target))
    if (!same(inspected, e.inspect)) problems.push(`${e.file} inspect: esperado ${JSON.stringify(e.inspect)}, veio ${JSON.stringify(inspected)}`)
    const livePath = join(box, 'grao.db')
    const fresh = openDb(livePath)
    migrate(fresh)
    fresh.close()
    let outcome: unknown
    setSqlClock(sqlClockOfStamp(IMPORT_STAMP))
    try {
      importBackup({ livePath, backupPath: target, backupsDir: join(box, 'backups'), now: IMPORT_NOW })
      outcome = { ok: true, dump: e.import.ok ? e.import.dump : '(nenhum)' }
      if (e.import.ok && !same(dumpFile(livePath), readJson(join(FILES, e.import.dump)))) problems.push(`${e.file}: retrato da importação diferente`)
    } catch (err) {
      outcome = importFailure({ BackupRefusedError, DataAtRiskError, ReplaceUndoneError, ExpectedError })(err)
    } finally {
      setSqlClock(null)
    }
    if (!same(viaJson(outcome), e.import)) problems.push(`${e.file} import: esperado ${JSON.stringify(e.import).slice(0, 300)}, veio ${JSON.stringify(outcome).slice(0, 300)}`)
  } finally {
    rmSync(box, { recursive: true, force: true })
  }
  return problems
}

const manifest = readJson<ManifestEntry[]>(join(FILES, 'manifest.json'))

describe('replay em TypeScript de cada entrada do manifesto dos arquivos', () => {
  test('há entradas', () => expect(manifest.length).toBeGreaterThan(50))
  test.each(manifest.map((e) => [e.file, e] as const))('%s', (_file, e) => {
    expect(replayManifestEntry(e)).toEqual([])
  })
})
