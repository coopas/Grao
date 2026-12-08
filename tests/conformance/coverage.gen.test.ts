// Roda por último no `npm run fixtures` (projeto `record-coverage`, sem os embrulhos): junta os pedaços que
// cada arquivo gravou (vetores dourados e manifesto dos arquivos), grava conformance/coverage.json e confere
// que todo canal, todo código de erro e toda função exportada das regras têm fixture.
import { beforeAll, describe, expect, test } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { formatLines, OUT, PARTS, readJson, writeJson, writeText } from './canon'
import { buildBackupHandlers, buildHandlers, type BackupUi } from '../../src/main/ipc'
import type { DataHost } from '../../src/main/data-host'
import { openDb } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrate'
import type { ManifestEntry, Vector } from './record'
import * as balances from '../../src/core/balances'
import * as cards from '../../src/core/cards'
import * as cycle from '../../src/core/cycle'
import * as installments from '../../src/core/installments'
import * as recurrence from '../../src/core/recurrence'
import * as summary from '../../src/core/summary'
import * as dates from '../../src/shared/dates'
import * as validate from '../../src/shared/validate'
import * as backup from '../../src/shared/backup'

interface Coverage {
  channels: Record<string, { ok: number; fail: number }>
  codes: Record<string, number>
  goldenFns: Record<string, number>
}

const sorted = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')).sort() : [])
let coverage: Coverage
let manifest: ManifestEntry[]

/** Junta os vetores (o primeiro de cada `fn` + `args`, na ordem dos arquivos de teste) num arquivo por módulo. */
function mergeGolden(): Record<string, number> {
  const seen = new Set<string>()
  const byModule = new Map<string, Vector[]>()
  for (const name of sorted(join(PARTS, 'golden'))) {
    for (const v of readJson<Vector[]>(join(PARTS, 'golden', name))) {
      const key = JSON.stringify([v.fn, v.args])
      if (seen.has(key)) continue
      seen.add(key)
      const module = v.fn.split('.')[0]
      byModule.set(module, [...(byModule.get(module) ?? []), v])
    }
  }
  const counts: Record<string, number> = {}
  for (const module of [...byModule.keys()].sort()) {
    const list = byModule.get(module)!
    writeText(join(OUT, 'golden', `${module}.json`), formatLines(list))
    for (const v of list) counts[v.fn] = (counts[v.fn] ?? 0) + 1
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)))
}

/** Uma entrada por arquivo (a primeira gravada), em ordem de nome. */
function mergeManifest(): ManifestEntry[] {
  const byFile = new Map<string, ManifestEntry>()
  for (const name of sorted(join(PARTS, 'manifest'))) {
    for (const e of readJson<ManifestEntry[]>(join(PARTS, 'manifest', name))) if (!byFile.has(e.file)) byFile.set(e.file, e)
  }
  const list = [...byFile.values()].sort((a, b) => (a.file < b.file ? -1 : 1))
  writeJson(join(OUT, 'files', 'manifest.json'), list)
  return list
}

const isEnvelope = (r: unknown): r is { ok: boolean; codes?: string[] } =>
  typeof r === 'object' && r !== null && !Array.isArray(r) && typeof (r as { ok?: unknown }).ok === 'boolean'

function countTranscripts(): Pick<Coverage, 'channels' | 'codes'> {
  const channels: Coverage['channels'] = {}
  const codes: Coverage['codes'] = {}
  for (const name of sorted(join(OUT, 'transcripts'))) {
    const t = readJson<{ steps: { op: string; channel?: string; result?: unknown; threw?: string }[] }>(join(OUT, 'transcripts', name))
    for (const s of t.steps) {
      if (s.op !== 'call' || !s.channel) continue
      const c = (channels[s.channel] ??= { ok: 0, fail: 0 })
      const failed = s.threw !== undefined || (isEnvelope(s.result) && !s.result.ok)
      if (failed) c.fail++
      else c.ok++
      if (isEnvelope(s.result) && !s.result.ok) for (const code of s.result.codes ?? []) codes[code] = (codes[code] ?? 0) + 1
    }
  }
  const sortKeys = <T,>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)))
  return { channels: sortKeys(channels), codes: sortKeys(codes) }
}

beforeAll(() => {
  const goldenFns = mergeGolden()
  manifest = mergeManifest()
  coverage = { ...countTranscripts(), goldenFns }
  writeJson(join(OUT, 'coverage.json'), coverage)
})

/** Os 63 canais da ponte. */
function allChannels(): string[] {
  const db = openDb(':memory:')
  migrate(db)
  const host = {} as DataHost
  const ui = {} as BackupUi
  const list = [...Object.keys(buildHandlers(() => db)), ...Object.keys(buildBackupHandlers(host, ui)), 'grao:window.titleBar']
  db.close()
  return list
}

/** Canais que não têm como recusar (nem com o banco em manutenção: não usam o banco). */
const NEVER_FAIL = new Set([
  'grao:backup.pick', 'grao:backup.listAuto', 'grao:backup.otherCopies', 'grao:backup.folder', 'grao:backup.openFolder',
  'grao:recovery.status', 'grao:recovery.openFolder'
])

describe('cobertura das fixtures', () => {
  test('todo canal tem pelo menos um ok e, onde existe recusa, uma falha', () => {
    const channels = allChannels()
    expect(channels).toHaveLength(63)
    for (const c of channels) expect(coverage.channels[c]?.ok ?? 0, c).toBeGreaterThan(0)
    for (const c of channels.filter((x) => !NEVER_FAIL.has(x))) expect(coverage.channels[c]?.fail ?? 0, c).toBeGreaterThan(0)
    expect(Object.keys(coverage.channels).sort()).toEqual([...channels].sort())
  })

  test('todo código de CODE_TEXT aparece em alguma falha gravada', () => {
    // As chaves de CODE_TEXT (ipc.ts:43-55), lidas do fonte: a constante não é exportada.
    const source = readFileSync(join(__dirname, '..', '..', 'src', 'main', 'ipc.ts'), 'utf8')
    const block = /const CODE_TEXT: Record<string, string> = \{([\s\S]*?)\n\}/.exec(source)![1]
    const keys = [...block.matchAll(/(?:^|[\s,{])'?([a-z-]+)'?:\s*'/g)].map((m) => m[1])
    expect(keys.length).toBeGreaterThan(20)
    const EXCEPTIONS: Record<string, string> = {
      tipo: 'a guarda (oneOf em accountInput, accountPatch e categoryInput) recusa tipo de conta ou categoria fora da lista antes da validação; o código só aparece nos vetores de validateAccount',
      arquivado: 'a guarda de cardPatch (bool) recusa "arquivado" que não é booleano antes de updateCard'
    }
    for (const code of keys) {
      if (EXCEPTIONS[code]) continue
      expect(coverage.codes[code] ?? 0, code).toBeGreaterThan(0)
    }
    expect(Object.keys(EXCEPTIONS).every((k) => keys.includes(k))).toBe(true)
  })

  test('todo motivo de recusa de backup aparece nos arquivos ou nos fluxos', () => {
    const reasons = Object.keys(backup.REFUSAL_TEXT)
    const fromFiles = new Set(manifest.flatMap((e) => (e.import.ok ? [] : e.import.codes ?? [])))
    for (const r of reasons) expect(fromFiles.has(r) || (coverage.codes[r] ?? 0) > 0, r).toBe(true)
    for (const r of reasons.filter((x) => x !== 'banco-atual')) {
      expect(manifest.some((e) => !e.import.ok && e.import.codes?.includes(r)), r).toBe(true)
    }
  })

  test('as fixtures cabem no limite combinado (24 MB no disco; ~1 MB no pacote do Git)', () => {
    let total = 0
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else total += Math.ceil(statSync(p).size / 4096) * 4096 // em blocos, como o `du`
      }
    }
    walk(OUT)
    expect(total).toBeLessThan(24 * 1024 * 1024)
  })

  test('toda função exportada de src/core e de shared/dates, validate e backup tem vetor dourado', () => {
    const modules: Record<string, Record<string, unknown>> = { balances, cards, cycle, installments, recurrence, summary, dates, validate, backup }
    // Recebem ou devolvem Date (o relógio do computador): não há vetor que o Rust leia.
    const EXCEPTIONS = new Set(['dates.todayLocal', 'dates.yesterdayLocal', 'dates.localDate'])
    const isClass = (f: unknown) => /^class[\s{]/.test(Function.prototype.toString.call(f))
    const fns = Object.entries(modules).flatMap(([m, exports]) =>
      Object.entries(exports).filter(([, f]) => typeof f === 'function' && !isClass(f)).map(([name]) => `${m}.${name}`))
    for (const fn of fns) {
      if (EXCEPTIONS.has(fn)) continue
      expect(coverage.goldenFns[fn] ?? 0, fn).toBeGreaterThan(0)
    }
    for (const fn of EXCEPTIONS) expect(coverage.goldenFns[fn], fn).toBeUndefined()
  })
})
