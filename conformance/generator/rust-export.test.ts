// O sentido contrário da conformidade, enquanto o TypeScript existe: o `.grao` exportado pelo Rust
// (`conformance/files/rust/rust-export-v2.grao`, o estado final do roteiro `rico-v2` gravado por
// `cargo test -p grao-data --test files exporta_para_o_ts -- --ignored` com GRAO_WRITE_RUST_EXPORT=1) entra no TS
// com as mesmas linhas. Lê só o arquivo versionado: não depende de nada compilado em Rust.
import { afterEach, expect, test } from 'vitest'
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dumpWith, OUT, readJson, type Dump } from './canon'
import { importBackup, inspectBackup } from '../../src/main/backup/import'
import { openDb, type Db } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrate'
import { schemaProblem } from '../../src/main/db/schema'

const FILE = join(OUT, 'files', 'rust', 'rust-export-v2.grao')

/** O último retrato (`dump`) de um roteiro. */
function finalDumpOf(name: string): Dump {
  const steps = readJson<{ steps: { op: string; tables?: Dump }[] }>(join(OUT, 'transcripts', `${name}.json`)).steps
  const last = steps.filter((s) => s.op === 'dump').at(-1)
  if (!last?.tables) throw new Error(`${name}: sem dump`)
  return last.tables
}

const dump = (db: Db): Dump => dumpWith((sql) => db.all<Record<string, unknown>>(sql), false)

let box: string | null = null
const opened: Db[] = []
afterEach(() => {
  for (const db of opened.splice(0)) db.close()
  if (box) rmSync(box, { recursive: true, force: true })
  box = null
})

test('o backup exportado pelo Rust entra no TS com as mesmas linhas', () => {
  const bytes = readFileSync(FILE)
  expect(inspectBackup(FILE)).toMatchObject({ ok: true, info: { schemaVersion: 2, transactions: 35, accounts: 3 } })
  expect(readFileSync(FILE).equals(bytes)).toBe(true) // conferir não muda o arquivo

  box = mkdtempSync(join(tmpdir(), 'grao-rust-export-'))
  const livePath = join(box, 'grao.db')
  const fresh = openDb(livePath)
  migrate(fresh)
  fresh.close()
  const backupPath = join(box, 'rust-export-v2.grao')
  copyFileSync(FILE, backupPath)
  const backupsDir = join(box, 'backups')
  const { safetyCopy } = importBackup({ livePath, backupPath, backupsDir, now: new Date(2031, 6, 19, 21, 43, 17) })
  expect(readdirSync(backupsDir)).toEqual([safetyCopy.slice(backupsDir.length + 1)])

  const db = openDb(livePath)
  opened.push(db)
  expect(dump(db)).toEqual(finalDumpOf('rico-v2'))
  expect(schemaProblem(db)).toBeNull()
  expect(db.get<{ integrity_check: string }>('PRAGMA integrity_check')!.integrity_check).toBe('ok')
})
