// Preparação do projeto `record` (só com GRAO_FIXTURES=1): troca, nos módulos de src, o que é gravado.
// Nada aqui muda o que as suítes conferem: os embrulhos chamam o original e devolvem o mesmo valor; o único
// efeito no banco é o `CURRENT_TIMESTAMP` do relógio dos passos (clock.ts, ligado por sqlite-clock.setup.ts;
// nenhuma regra nem teste lê `created_at`/`updated_at`).
import { afterAll, afterEach, beforeEach, vi } from 'vitest'
import { slug } from './canon'
import {
  endTranscript, flushParts, setFilesOn, setFreshFactory, setGoldenOn, sourceOf, startTranscript, testFile, watchModules
} from './record'
import * as accountsRepo from '../../src/main/repo/accounts'
import * as cardsRepo from '../../src/main/repo/cards'
import * as categoriesRepo from '../../src/main/repo/categories'
import * as recurrencesRepo from '../../src/main/repo/recurrences'
import * as settingsRepo from '../../src/main/repo/settings'
import * as tagsRepo from '../../src/main/repo/tags'
import * as transactionsRepo from '../../src/main/repo/transactions'
import * as views from '../../src/main/views'
import * as guards from '../../src/main/ipc-guards'
import * as balances from '../../src/core/balances'
import * as coreCards from '../../src/core/cards'
import * as cycle from '../../src/core/cycle'
import * as installments from '../../src/core/installments'
import * as recurrence from '../../src/core/recurrence'
import * as summary from '../../src/core/summary'
import * as dates from '../../src/shared/dates'
import * as validate from '../../src/shared/validate'
import * as sharedBackup from '../../src/shared/backup'
import * as backupAuto from '../../src/main/backup/auto'
import * as backupColumns from '../../src/main/backup/columns'
import * as backupCsv from '../../src/main/backup/csv'
import * as backupExport from '../../src/main/backup/export'
import * as backupFiles from '../../src/main/backup/files'
import * as backupImport from '../../src/main/backup/import'
import * as backupKept from '../../src/main/backup/kept'
import * as backupRebuild from '../../src/main/backup/rebuild'
import * as backupRecover from '../../src/main/backup/recover'
import { openDb } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrate'

vi.mock('../../src/main/db/connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/db/connection')>()
  const { rememberDb } = await import('./record')
  return { ...actual, openDb: (path: string) => rememberDb(actual.openDb(path)) }
})

vi.mock('../../src/main/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/ipc')>()
  const { wrapHandlers } = await import('./record')
  const buildHandlers: typeof actual.buildHandlers = (getDb, now) => wrapHandlers(actual.buildHandlers(getDb, now), getDb, now)
  return { ...actual, buildHandlers }
})

vi.mock('../../src/core/balances', async (o) => (await import('./record')).wrapModule('balances', await o<Record<string, unknown>>()))
vi.mock('../../src/core/cycle', async (o) => (await import('./record')).wrapModule('cycle', await o<Record<string, unknown>>()))
vi.mock('../../src/core/installments', async (o) => (await import('./record')).wrapModule('installments', await o<Record<string, unknown>>()))
vi.mock('../../src/core/cards', async (o) => (await import('./record')).wrapModule('cards', await o<Record<string, unknown>>()))
vi.mock('../../src/core/recurrence', async (o) => (await import('./record')).wrapModule('recurrence', await o<Record<string, unknown>>()))
vi.mock('../../src/core/summary', async (o) => (await import('./record')).wrapModule('summary', await o<Record<string, unknown>>()))
vi.mock('../../src/shared/dates', async (o) => (await import('./record')).wrapModule('dates', await o<Record<string, unknown>>()))
vi.mock('../../src/shared/validate', async (o) => (await import('./record')).wrapModule('validate', await o<Record<string, unknown>>()))
vi.mock('../../src/shared/backup', async (o) => (await import('./record')).wrapModule('backup', await o<Record<string, unknown>>()))

vi.mock('../../src/main/backup/import', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/backup/import')>()
  const rec = await import('./record')
  const { touchesLive } = await import('../../src/main/backup/files')
  const { openDb: open } = await import('../../src/main/db/connection')
  const { migrate: up } = await import('../../src/main/db/migrate')
  const { ExpectedError } = await import('../../src/main/repo/errors')
  rec.setFileTools({
    inspectBackup: actual.inspectBackup,
    importBackup: actual.importBackup,
    freshLive: (path) => {
      const db = open(path)
      up(db)
      db.close()
    },
    // `failure()` de ipc.ts para o que a importação lança (o mesmo que o replay do manifesto usa).
    failure: rec.importFailure({ ...actual, ExpectedError })
  })
  /**
   * Só o que a suíte chama direto vira fixture: as cópias automáticas que `listAutoBackups` e `listKeptCopies`
   * conferem por dentro são arquivos do mesmo tipo e só aumentariam a pasta.
   */
  const fromTest = () => {
    for (const line of (new Error().stack ?? '').split('\n').slice(1)) {
      const at = line.split('\\').join('/')
      if (at.includes('/tests/conformance/') || !/\/(src|tests)\//.test(at)) continue
      return at.includes('/tests/main/backup/')
    }
    return false
  }
  const inspectBackup: typeof actual.inspectBackup = (path) => {
    const result = actual.inspectBackup(path)
    if (rec.filesActive() && fromTest()) rec.captureFile(path, rec.sourceOf())
    return result
  }
  const importBackup: typeof actual.importBackup = (o) => {
    // Importar o próprio banco vivo é recusado pelo caminho, não pelo arquivo: numa pasta nova não se repete.
    if (rec.filesActive() && fromTest() && !touchesLive(o.backupPath, o.livePath)) rec.captureFile(o.backupPath, rec.sourceOf())
    return actual.importBackup(o)
  }
  return { ...actual, inspectBackup, importBackup }
})

vi.mock('../../src/main/backup/csv', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/backup/csv')>()
  const rec = await import('./record')
  const transactionsCsv: typeof actual.transactionsCsv = (db) => {
    const csv = actual.transactionsCsv(db)
    if (rec.filesActive()) rec.captureCsv(db, csv, rec.sourceOf())
    return csv
  }
  return { ...actual, transactionsCsv }
})

// Um teste que espione uma função destes módulos (o que os canais chamam: repositórios, visões, guardas, as
// regras de src/core e de shared, e os módulos de backup) faz a gravação falhar em voz alta.
watchModules({
  accountsRepo, cardsRepo, categoriesRepo, recurrencesRepo, settingsRepo, tagsRepo, transactionsRepo, views, guards,
  balances, coreCards, cycle, installments, recurrence, summary, dates, validate, sharedBackup,
  backupAuto, backupColumns, backupCsv, backupExport, backupFiles, backupImport, backupKept, backupRebuild, backupRecover
})

setFreshFactory(() => {
  const db = openDb(':memory:')
  migrate(db)
  return db
})

/** Suítes de canais gravadas inteiras: um roteiro por teste. */
const RECORDED = /^tests\/main\/(ipc|ipc-cards)\.test\.ts$/
let file = ''

beforeEach(() => {
  file = testFile()
  const sweep = file === 'tests/conformance/golden.gen.test.ts'
  setGoldenOn(/^tests\/(core|shared)\//.test(file) || sweep, !sweep)
  setFilesOn(/^tests\/main\/backup\/(backup|backup-v1|csv)\.test\.ts$/.test(file))
  const m = RECORDED.exec(file)
  if (m) startTranscript(`${m[1]}--${slug(sourceOf().split(' > ').slice(1).join(' '))}`, sourceOf())
})

afterEach(() => {
  if (RECORDED.test(file)) endTranscript()
  setGoldenOn(false)
  setFilesOn(false)
})

afterAll(() => flushParts(file))
