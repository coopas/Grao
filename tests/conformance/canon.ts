// Formato canônico das fixtures de conformidade (o mesmo que o Rust lê e escreve na Tarefa 5).
//
// Retrato (`Dump`): todas as tabelas de `sqlite_master` que não começam com `sqlite_`, em ordem alfabética;
// colunas na ordem de `PRAGMA table_xinfo` (sem as escondidas), precedidas de `rowid` nas tabelas sem
// `INTEGER PRIMARY KEY`; linhas em `ORDER BY rowid`; inteiro e real → número JSON, texto → string, NULL → null,
// blob → { "blob": "<hex>" }. Com `mask`, as colunas voláteis (`VOLATILE`) saem como "<ts>".
// Resultado gravado: o que a ponte do Tauri entregaria, `JSON.parse(JSON.stringify(x))`; `undefined` no topo vira null.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const ROOT = resolve(__dirname, '..', '..')
/** Fixtures versionadas. */
export const OUT = join(ROOT, 'conformance')
/** Pedaços gravados por cada arquivo de teste, juntados no fim (fora do Git). */
export const PARTS = join(ROOT, 'node_modules', '.grao-fixtures')
/** Relógio de todos os roteiros escritos à mão, salvo indicação. */
export const START = '2026-12-08T12:00:00'
/**
 * O `CURRENT_TIMESTAMP` do SQLite durante a gravação: sem isso, `created_at`/`updated_at` levariam a hora real
 * para os retratos `load` e para os bytes dos arquivos `.grao` (e cada geração sairia diferente).
 */
export const FIXED_TIMESTAMP = '2026-12-08 15:00:00'

export interface Table { columns: string[]; rows: unknown[][] }
export interface Dump { userVersion: number; applicationId: number; tables: Record<string, Table> }

/** Colunas cujo valor vem do relógio do SQLite (não injetado): mascaradas nos passos `dump`. */
export const VOLATILE: Record<string, readonly string[]> = {
  transactions: ['created_at', 'updated_at'],
  recurrences: ['created_at']
}

type All = (sql: string) => Record<string, unknown>[]

const quoteId = (name: string) => `"${name.replace(/"/g, '""')}"`
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')

function cell(v: unknown): unknown {
  if (v === null || v === undefined) return null
  if (typeof v === 'bigint') return Number(v)
  if (v instanceof Uint8Array) return { blob: hex(v) }
  return v
}

/** Retrato canônico a partir de uma função de consulta (a conexão de um `Db` ou um `DatabaseSync` cru). */
export function dumpWith(all: All, mask: boolean): Dump {
  const pragma = (name: string) => Number(Object.values(all(`PRAGMA ${name}`)[0] ?? {})[0] ?? 0)
  const names = all("SELECT name FROM sqlite_master WHERE type = 'table'")
    .map((r) => String(r.name))
    .filter((n) => !n.startsWith('sqlite_'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const tables: Record<string, Table> = {}
  for (const name of names) {
    const info = all(`PRAGMA table_xinfo(${quoteId(name)})`) as { name: string; type: string; pk: number; hidden: number }[]
    const visible = info.filter((c) => Number(c.hidden) === 0)
    const pks = info.filter((c) => Number(c.pk) > 0)
    const aliased = pks.length === 1 && String(pks[0].type).toUpperCase() === 'INTEGER'
    const columns = [...(aliased ? [] : ['rowid']), ...visible.map((c) => String(c.name))]
    const select = columns.map((c, i) => `${c === 'rowid' && i === 0 && !aliased ? 'rowid' : quoteId(c)} AS c${i}`).join(', ')
    const masked = mask ? new Set(VOLATILE[name] ?? []) : new Set<string>()
    const rows = all(`SELECT ${select} FROM ${quoteId(name)} ORDER BY rowid`).map((r) =>
      columns.map((c, i) => (masked.has(c) ? '<ts>' : cell(r[`c${i}`])))
    )
    tables[name] = { columns, rows }
  }
  return { userVersion: pragma('user_version'), applicationId: pragma('application_id'), tables }
}

/** Retrato de um arquivo, aberto só para leitura e sem trava (não cria -wal nem muda bytes). */
export function dumpFile(path: string, mask: boolean): Dump {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return dumpWith((sql) => db.prepare(sql).all() as Record<string, unknown>[], mask)
  } finally {
    db.close()
  }
}

/** Data e hora locais `AAAA-MM-DDTHH:MM:SS` (o `now` dos passos). */
export function stampOf(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${p(d.getFullYear(), 4)}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** O contrário de `stampOf`. */
export function parseLocal(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(s)
  if (!m) throw new Error(`hora local inválida: ${s}`)
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number)
  return new Date(y, mo - 1, d, h, mi, se)
}

/** O que atravessa a ponte (JSON). `undefined` no topo vira null (a ponte do Tauri devolve null para "nada"). */
export function viaJson(x: unknown): unknown {
  return x === undefined ? null : JSON.parse(JSON.stringify(x))
}

/** `x` sobrevive ao JSON sem mudar: nada de undefined (nem chave com undefined), NaN, Infinity, função, Date, Map ou Set. */
export function survivesJson(x: unknown): boolean {
  if (x === null || typeof x === 'string' || typeof x === 'boolean') return true
  if (typeof x === 'number') return Number.isFinite(x) && !Object.is(x, -0)
  if (Array.isArray(x)) return x.every(survivesJson)
  if (typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype) return Object.values(x as object).every(survivesJson)
  return false
}

/** Argumentos de um canal com os `undefined` do fim cortados (a ponte faz o mesmo); null se não sobrevivem ao JSON. */
export function bridgeArgs(args: unknown[]): unknown[] | null {
  const list = [...args]
  while (list.length && list[list.length - 1] === undefined) list.pop()
  return survivesJson(list) ? list : null
}

/**
 * JSON legível e estável: listas só de valores simples (as linhas de um retrato) e objetos curtos numa linha;
 * o resto com dois espaços. Mesma entrada → mesmos bytes (LF, sem espaço no fim, com quebra de linha final).
 */
export function format(value: unknown): string {
  return `${fmt(value, '')}\n`
}

function fmt(v: unknown, ind: string): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  const flat = JSON.stringify(v)
  if (Array.isArray(v)) {
    if (v.length === 0 || v.every((x) => x === null || typeof x !== 'object') || flat.length <= 120) return flat
    const inner = `${ind}  `
    return `[\n${v.map((x) => inner + fmt(x, inner)).join(',\n')}\n${ind}]`
  }
  const entries = Object.entries(v as object).filter(([, x]) => x !== undefined)
  if (entries.length === 0 || flat.length <= 120) return flat
  const inner = `${ind}  `
  return `{\n${entries.map(([k, x]) => `${inner}${JSON.stringify(k)}: ${fmt(x, inner)}`).join(',\n')}\n${ind}}`
}

/** Retrato com uma tabela por linha. */
export function formatDump(d: Dump): string {
  const tables = Object.entries(d.tables).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`)
  return `{"userVersion":${d.userVersion},"applicationId":${d.applicationId},"tables":{\n${tables.join(',\n')}\n}}`
}

/** Um passo por linha (o retrato de `dump`/`load` com uma tabela por linha): curto de ler e de guardar. */
export function formatTranscript(t: { name: string; source: string; steps: Record<string, unknown>[] }): string {
  const step = (s: Record<string, unknown>) =>
    s.op === 'dump' || s.op === 'load' ? `{"op":${JSON.stringify(s.op)},"tables":${formatDump(s.tables as Dump)}}` : JSON.stringify(s)
  return `{"name":${JSON.stringify(t.name)},"source":${JSON.stringify(t.source)},"steps":[\n${t.steps.map(step).join(',\n')}\n]}\n`
}

/** Lista com um item por linha (vetores dourados). */
export function formatLines(list: unknown[]): string {
  return list.length ? `[\n${list.map((x) => JSON.stringify(x)).join(',\n')}\n]\n` : '[]\n'
}

export function writeText(path: string, text: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

export function writeJson(path: string, value: unknown): void {
  writeText(path, format(value))
}

export function readJson<T = unknown>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

export const sha12 = (...parts: Uint8Array[]): string => {
  const h = createHash('sha256')
  for (const p of parts) h.update(p)
  return h.digest('hex').slice(0, 12)
}

/** Nome de arquivo a partir de um texto em português: sem acentos, minúsculas, hífens. */
export function slug(s: string, max = 90): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '')
}

/** Caminho relativo à raiz do repositório, com `/` (nunca um caminho absoluto dentro de uma fixture). */
export function repoRelative(path: string): string {
  const p = path.split('\\').join('/')
  const r = ROOT.split('\\').join('/')
  return p.toLowerCase().startsWith(`${r.toLowerCase()}/`) ? p.slice(r.length + 1) : p
}

// ---------------------------------------------------------------------------------------------------------
// WAL determinístico. O SQLite sorteia o "salt" do cabeçalho do -wal (e as somas de conferência dependem
// dele): dois -wal com as mesmas páginas sairiam com bytes diferentes a cada geração. Aqui o salt vira um
// valor fixo e as somas são refeitas (o mesmo algoritmo do SQLite), só para os quadros válidos; o que vem
// depois do último quadro válido é zerado. O conteúdo das páginas não muda.

const WAL_SALT = [0x47524130, 0x00000001] // 'GRA0', 1

function walChecksum(buf: Buffer, start: number, end: number, bigEndian: boolean, s: [number, number]): [number, number] {
  let [s0, s1] = s
  for (let i = start; i < end; i += 8) {
    const x0 = bigEndian ? buf.readUInt32BE(i) : buf.readUInt32LE(i)
    const x1 = bigEndian ? buf.readUInt32BE(i + 4) : buf.readUInt32LE(i + 4)
    s0 = (s0 + x0 + s1) >>> 0
    s1 = (s1 + x1 + s0) >>> 0
  }
  return [s0, s1]
}

export function normalizeWal(input: Uint8Array): Buffer {
  const buf = Buffer.from(input)
  if (buf.length < 32) return buf
  const magic = buf.readUInt32BE(0)
  if (magic !== 0x377f0682 && magic !== 0x377f0683) return buf
  const bigEndian = (magic & 1) === 1
  const pageSize = buf.readUInt32BE(8)
  const salt = [buf.readUInt32BE(16), buf.readUInt32BE(20)]
  // Quadros válidos pelo cabeçalho original (mesmo salt e somas encadeadas certas).
  let s = walChecksum(buf, 0, 24, bigEndian, [0, 0])
  if (s[0] !== buf.readUInt32BE(24) || s[1] !== buf.readUInt32BE(28)) return buf
  const frame = 24 + pageSize
  let valid = 0
  for (let off = 32; off + frame <= buf.length; off += frame) {
    if (buf.readUInt32BE(off + 8) !== salt[0] || buf.readUInt32BE(off + 12) !== salt[1]) break
    let c = walChecksum(buf, off, off + 8, bigEndian, s)
    c = walChecksum(buf, off + 24, off + frame, bigEndian, c)
    if (c[0] !== buf.readUInt32BE(off + 16) || c[1] !== buf.readUInt32BE(off + 20)) break
    s = c
    valid++
  }
  // Novo salt, somas refeitas na mesma ordem.
  buf.writeUInt32BE(WAL_SALT[0], 16)
  buf.writeUInt32BE(WAL_SALT[1], 20)
  s = walChecksum(buf, 0, 24, bigEndian, [0, 0])
  buf.writeUInt32BE(s[0], 24)
  buf.writeUInt32BE(s[1], 28)
  for (let k = 0; k < valid; k++) {
    const off = 32 + k * frame
    buf.writeUInt32BE(WAL_SALT[0], off + 8)
    buf.writeUInt32BE(WAL_SALT[1], off + 12)
    let c = walChecksum(buf, off, off + 8, bigEndian, s)
    c = walChecksum(buf, off + 24, off + frame, bigEndian, c)
    buf.writeUInt32BE(c[0], off + 16)
    buf.writeUInt32BE(c[1], off + 20)
    s = c
  }
  buf.fill(0, 32 + valid * frame)
  return buf
}
