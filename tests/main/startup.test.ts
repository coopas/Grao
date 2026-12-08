import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openDb, type Db } from '../../src/main/db/connection'
import { MIGRATIONS, SCHEMA_VERSION, type Migration } from '../../src/main/db/migrate'
import { accessFailure, DETAIL, startup } from '../../src/main/startup'
import { copyLive } from '../../src/main/backup/import'
import { listAutoBackups } from '../../src/main/backup/auto'
import { hash, makeSandbox, newerSql, rawSqlite, seedGraoFile } from './backup/helpers'
import { migrate } from '../../src/main/db/migrate'
import { createAccount } from '../../src/main/repo/accounts'
import { listCategories } from '../../src/main/repo/categories'
import { createRecurrence } from '../../src/main/repo/recurrences'

// A geração das recorrências pode ser forçada a falhar (para provar que a abertura não depende dela).
const generation = vi.hoisted(() => ({ fail: false }))
vi.mock('../../src/main/repo/recurrences', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/repo/recurrences')>()
  return {
    ...real,
    generateDue: (...args: Parameters<typeof real.generateDue>) => {
      if (generation.fail) throw new Error('falha forçada na geração')
      return real.generateDue(...args)
    }
  }
})

let box: ReturnType<typeof makeSandbox>
let dir: string
let live: string
const now = new Date(2026, 11, 7, 8, 15, 0)
const started: Db[] = []

function run(migrations?: Migration[], at: Date = now) {
  const s = startup(dir, at, { migrations })
  if (s.ok) started.push(s.db)
  return s
}

/** As cópias `backups/pre-migracao-*`, em ordem de nome. */
const preCopies = () =>
  readdirSync(join(dir, 'backups'))
    .filter((f) => f.startsWith('pre-migracao'))
    .sort()
    .map((f) => join(dir, 'backups', f))
/** Nomes das contas de um arquivo, lido só para leitura. */
function accountNames(path: string): string[] {
  const raw = new DatabaseSync(path, { readOnly: true })
  try {
    return (raw.prepare('SELECT name FROM accounts').all() as { name: string }[]).map((r) => r.name)
  } finally {
    raw.close()
  }
}

beforeEach(() => {
  box = makeSandbox()
  dir = box.dir
  live = join(dir, 'grao.db')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  generation.fail = false
  for (const db of started.splice(0)) db.close()
  box.cleanup()
  vi.restoreAllMocks()
})

describe('abertura com sucesso', () => {
  test('banco novo (primeira abertura): cria e migra, sem cópia de um banco vazio', () => {
    const s = run()
    expect(s.ok).toBe(true)
    expect(readdirSync(join(dir, 'backups'))).toEqual([])
  })
  test('banco com dados: faz a cópia automática do dia', () => {
    seedGraoFile(live)
    expect(run().ok).toBe(true)
    expect(readdirSync(join(dir, 'backups'))).toEqual(['auto-2026-12-07.db'])
  })
  test('falha na cópia automática não impede a abertura', () => {
    seedGraoFile(live)
    // "backups" ocupado por um arquivo: a pasta não pode ser criada.
    const backups = join(dir, 'backups')
    rmSync(backups, { recursive: true })
    writeFileSync(backups, 'não sou uma pasta')
    const s = run()
    expect(s.ok).toBe(true)
    expect(console.error).toHaveBeenCalled()
  })
  test('arquivos temporários deixados por uma tentativa interrompida são limpos', () => {
    seedGraoFile(live)
    for (const f of ['.grao-temp-20261206-101010-ab12.db', '.grao-temp-20261206-101010-ab12.db-wal']) writeFileSync(join(dir, f), 'resto')
    writeFileSync(join(dir, 'backups', '.grao-temp-20261206-101010-cd34.db'), 'resto')
    const s = run()
    expect(s.ok).toBe(true)
    expect(readdirSync(dir).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
    expect(readdirSync(join(dir, 'backups')).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
  })
  test('banco antigo é copiado antes de migrar', () => {
    seedGraoFile(live)
    const v2: Migration = { version: SCHEMA_VERSION + 1, up: (db) => db.exec('CREATE TABLE extra (a)') }
    const s = run([...MIGRATIONS, v2])
    expect(s.ok).toBe(true)
    expect(preCopies()).toHaveLength(1)
    const copy = preCopies()[0]
    expect(basename(copy)).toMatch(new RegExp(`^pre-migracao-v${SCHEMA_VERSION}-\\d{8}-\\d{6}\\.db$`))
    const raw = new DatabaseSync(copy, { readOnly: true })
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    expect(raw.prepare('SELECT COUNT(*) n FROM transactions').get()).toEqual({ n: 3 })
    raw.close()
  })
})

describe('banco ausente', () => {
  /** Um dia de uso: banco com dados e a cópia do dia. */
  function usedYesterday(): void {
    seedGraoFile(live)
    const s = startup(dir, new Date(2026, 11, 6, 9))
    if (!s.ok) throw new Error('devia abrir')
    s.db.close()
  }
  test('arquivo sumiu e há cópias: ausente, nada é criado e as cópias continuam', () => {
    usedYesterday()
    rmSync(live)
    const s = run()
    expect(s).toMatchObject({ ok: false, reason: 'ausente' })
    expect(listAutoBackups(join(dir, 'backups'), now).map((b) => b.date)).toEqual(['2026-12-06'])
    expect(existsSync(live)).toBe(false)
    expect(readdirSync(join(dir, 'backups'))).toEqual(['auto-2026-12-06.db'])
  })
  test('arquivo com zero bytes e há cópias: ausente, e o arquivo fica como está', () => {
    usedYesterday()
    writeFileSync(live, '')
    expect(run()).toMatchObject({ ok: false, reason: 'ausente' })
    expect(readFileSync(live).length).toBe(0)
  })
  test('só um arquivo guardado de lado (corrompido-*) também conta como dados guardados', () => {
    writeFileSync(join(dir, 'corrompido-20261206-101010.db'), 'x')
    expect(run()).toMatchObject({ ok: false, reason: 'ausente' })
  })
  test('com allowFresh ("Começar do zero") cria o banco vazio mesmo havendo cópias', () => {
    usedYesterday()
    rmSync(live)
    const s = startup(dir, now, { allowFresh: true })
    expect(s.ok).toBe(true)
    if (s.ok) s.db.close()
  })
})

describe('arquivo inacessível', () => {
  test('banco travado por outro programa: inacessivel (não corrompido), arquivo intacto, abre depois de liberado', () => {
    seedGraoFile(live)
    const other = new DatabaseSync(live)
    other.exec(`PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO accounts (name, type) VALUES ('x', 'corrente');`)
    try {
      const s = run()
      expect(s).toMatchObject({ ok: false, reason: 'inacessivel' })
      if (!s.ok) expect(s.detail).toMatch(/não pôde ser aberto agora/)
    } finally {
      other.exec('ROLLBACK')
      other.close()
    }
    expect(readdirSync(dir).filter((f) => f.startsWith('corrompido-'))).toEqual([])
    expect(run().ok).toBe(true)
  })
  test('uma pasta no lugar do arquivo: inacessivel', () => {
    mkdirSync(live)
    expect(run()).toMatchObject({ ok: false, reason: 'inacessivel' })
  })
})

describe('falhas', () => {
  test('banco corrompido: startup não apaga e as cópias continuam lá', () => {
    seedGraoFile(live)
    const ok = run()
    if (!ok.ok) throw new Error('devia abrir')
    ok.db.close(); started.pop()
    writeFileSync(join(dir, 'grao.db'), 'isto não é um banco')
    const s = startup(dir, now)
    expect(s).toMatchObject({ ok: false, reason: 'corrompido' })
    expect(readFileSync(join(dir, 'grao.db'), 'utf8')).toBe('isto não é um banco')
    expect(listAutoBackups(join(dir, 'backups'), now)).toEqual([
      { path: join(dir, 'backups', 'auto-2026-12-07.db'), date: '2026-12-07', check: { ok: true, info: expect.objectContaining({ transactions: 3 }) } }
    ])
  })
  test('banco com páginas estragadas é corrompido e fica intacto', () => {
    seedGraoFile(live)
    const db = box.open(live)
    for (let i = 0; i < 300; i++) db.run('INSERT INTO accounts (name, type) VALUES (?, ?)', `conta ${i} `.repeat(30), 'corrente')
    db.close()
    const bytes = readFileSync(live)
    for (let i = 4096 * 4; i < 4096 * 8; i++) bytes[i] = 0x41
    writeFileSync(live, bytes)
    const before = hash(live)
    expect(run()).toMatchObject({ ok: false, reason: 'corrompido' })
    expect(hash(live)).toBe(before)
  })
  test('banco feito por versão mais nova: migracao, arquivo idêntico', () => {
    rawSqlite(live, newerSql)
    const before = hash(live)
    const s = run()
    expect(s).toMatchObject({ ok: false, reason: 'migracao', newerVersion: true })
    if (!s.ok) expect(s.detail).toContain('feito por uma versão mais nova do Grão')
    expect(hash(live)).toBe(before)
  })
  test('sqlite de outro programa no lugar do banco: não é carimbado nem alterado', () => {
    rawSqlite(live, 'CREATE TABLE notas (id INTEGER PRIMARY KEY, texto TEXT); INSERT INTO notas (texto) VALUES (\'oi\');')
    const before = hash(live)
    const s = run()
    expect(s).toMatchObject({ ok: false, reason: 'corrompido' })
    if (!s.ok) expect(s.detail).toMatch(/não é um banco do Grão/)
    expect(hash(live)).toBe(before)
    const raw = new DatabaseSync(live, { readOnly: true })
    expect(raw.prepare('PRAGMA application_id').get()).toEqual({ application_id: 0 })
    raw.close()
  })
  test('migração que falha: migracao, banco intacto, cópia pré-migração guardada', () => {
    seedGraoFile(live)
    const bad: Migration = { version: SCHEMA_VERSION + 1, up: () => { throw new Error('quebrou') } }
    const s = run([...MIGRATIONS, bad])
    expect(s).toMatchObject({ ok: false, reason: 'migracao' })
    const raw = new DatabaseSync(live, { readOnly: true })
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    raw.close()
    expect(preCopies().map((p) => basename(p))).toEqual([`pre-migracao-v${SCHEMA_VERSION}-20261207-081500.db`])
    expect(s).not.toHaveProperty('newerVersion')
  })
  describe('cópia pré-migração conferida pelo conteúdo', () => {
    const bad: Migration = { version: SCHEMA_VERSION + 1, up: () => { throw new Error('quebrou') } }
    const at = (minutes: number) => new Date(2026, 11, 7, 8, 15 + minutes)
    const addAccount = (name: string) => {
      const db = openDb(live); db.run('INSERT INTO accounts (name, type) VALUES (?, ?)', name, 'corrente'); db.close()
    }

    test('VACUUM INTO do mesmo banco dá os mesmos bytes, também depois de uma migração que falha; com uma linha a mais, não', () => {
      seedGraoFile(live)
      const copy = (n: number) => {
        const path = join(dir, 'backups', `prova-${n}.db`)
        copyLive(live, path, now)
        return hash(path)
      }
      const first = copy(1)
      expect(copy(2)).toBe(first)
      expect(run([...MIGRATIONS, bad])).toMatchObject({ ok: false, reason: 'migracao' })
      expect(copy(3)).toBe(first)
      addAccount('Nova')
      expect(copy(4)).not.toBe(first)
    })
    test('migração que falha a cada abertura: depois de 5 aberturas, uma cópia só', () => {
      seedGraoFile(live)
      for (let i = 0; i < 5; i++) expect(run([...MIGRATIONS, bad], at(i))).toMatchObject({ ok: false, reason: 'migracao' })
      expect(preCopies().map((p) => basename(p))).toEqual([`pre-migracao-v${SCHEMA_VERSION}-20261207-081500.db`])
    })
    test('cópia com hora no futuro não muda isso: continua uma só', () => {
      seedGraoFile(live)
      run([...MIGRATIONS, bad], at(0))
      const [first] = preCopies()
      utimesSync(first, new Date(2031, 0, 1), new Date(2031, 0, 1))
      for (let i = 1; i < 5; i++) run([...MIGRATIONS, bad], at(i))
      expect(preCopies()).toEqual([first])
    })
    test('dados mudam entre duas aberturas que falham: duas cópias, e só a nova tem a mudança', () => {
      seedGraoFile(live)
      run([...MIGRATIONS, bad], at(0))
      addAccount('Nova')
      run([...MIGRATIONS, bad], at(60))
      const copies = preCopies()
      expect(copies.map((p) => basename(p))).toEqual([
        `pre-migracao-v${SCHEMA_VERSION}-20261207-081500.db`,
        `pre-migracao-v${SCHEMA_VERSION}-20261207-091500.db`
      ])
      expect(accountNames(copies[0])).not.toContain('Nova')
      expect(accountNames(copies[1])).toContain('Nova')
    })
    test('cópia com o nome antigo (pre-migracao-v<N>.db) e o mesmo conteúdo: a nova sai', () => {
      seedGraoFile(live)
      run([...MIGRATIONS, bad], at(0))
      const old = join(dir, 'backups', `pre-migracao-v${SCHEMA_VERSION}.db`)
      renameSync(preCopies()[0], old)
      run([...MIGRATIONS, bad], at(1))
      expect(preCopies()).toEqual([old])
    })
    test('cópia de conteúdo diferente ou que não dá para ler: a nova fica junto', () => {
      seedGraoFile(live)
      // Bytes crus do arquivo, não um VACUUM INTO: conteúdo diferente.
      copyFileSync(live, join(dir, 'backups', `pre-migracao-v${SCHEMA_VERSION}.db`))
      mkdirSync(join(dir, 'backups', `pre-migracao-v${SCHEMA_VERSION}-20261201-000000.db`))
      run([...MIGRATIONS, bad], at(0))
      expect(preCopies().map((p) => basename(p))).toEqual([
        `pre-migracao-v${SCHEMA_VERSION}-20261201-000000.db`,
        `pre-migracao-v${SCHEMA_VERSION}-20261207-081500.db`,
        `pre-migracao-v${SCHEMA_VERSION}.db`
      ])
    })
    test('cópia de outra versão nunca é usada como garantia', () => {
      seedGraoFile(live)
      run([...MIGRATIONS, bad], at(0))
      const other = join(dir, 'backups', `pre-migracao-v${SCHEMA_VERSION + 7}.db`)
      renameSync(preCopies()[0], other)
      run([...MIGRATIONS, bad], at(1))
      expect(preCopies()).toEqual([join(dir, 'backups', `pre-migracao-v${SCHEMA_VERSION}-20261207-081600.db`), other])
    })
    test('cópia que não pode ser gravada: migracao sem cópia, e o banco fica intacto', () => {
      seedGraoFile(live)
      const before = hash(live)
      const backups = join(dir, 'backups')
      rmSync(backups, { recursive: true })
      writeFileSync(backups, 'não sou uma pasta')
      const ok: Migration = { version: SCHEMA_VERSION + 1, up: (db) => db.exec('CREATE TABLE extra (a)') }
      const s = run([...MIGRATIONS, ok])
      expect(s).toMatchObject({ ok: false, reason: 'migracao' })
      if (!s.ok) expect(s.detail).toBe(DETAIL.noSafetyCopy)
      expect(hash(live)).toBe(before)
    })
  })
  test('lista de migrações inválida: migracao, nenhuma cópia e o banco intacto', () => {
    seedGraoFile(live)
    const before = hash(live)
    const m = (version: number): Migration => ({ version, up: () => {} })
    expect(run([m(1), m(1), m(SCHEMA_VERSION + 1)])).toMatchObject({ ok: false, reason: 'migracao' })
    expect(run([...MIGRATIONS, m(SCHEMA_VERSION + 2)])).toMatchObject({ ok: false, reason: 'migracao' })
    expect(readdirSync(join(dir, 'backups'))).toEqual([])
    expect(hash(live)).toBe(before)
  })
  test('arquivo vazio (zero bytes) vira banco novo', () => {
    writeFileSync(live, '')
    expect(run().ok).toBe(true)
  })
})

test('a pasta de dados é criada se faltar', () => {
  dir = join(box.dir, 'nova', 'pasta')
  expect(run().ok).toBe(true)
  expect(readdirSync(dir)).toContain('grao.db')
})

describe('recorrências na abertura', () => {
  /** Banco com uma conta fixa mensal criada em 01/11 (a de 01/11 já lançada). */
  function seedRecurrence(): void {
    const db = openDb(live)
    migrate(db)
    const conta = createAccount(db, { name: 'Conta', type: 'corrente', initialBalanceCents: 0 })
    const cat = listCategories(db).find((c) => c.name === 'Internet e telefone' && c.kind === 'despesa')!
    createRecurrence(db, {
      kind: 'despesa', accountId: conta.id, cardId: null, destAccountId: null, categoryId: cat.id, description: 'Internet',
      notes: '', unit: 'mes', every: 1, startDate: '2026-11-01', endDate: null, auto: true, amountCents: 9_990
    }, '2026-11-01')
    db.close()
  }
  const dates = (db: Db) => db.all<{ date: string }>('SELECT date FROM transactions WHERE recurrence_id IS NOT NULL ORDER BY date').map((r) => r.date)

  test('a abertura gera as cobranças devidas e uma falha nela não impede abrir', () => {
    seedRecurrence()
    const s = run()
    expect(s.ok).toBe(true)
    if (!s.ok) return
    expect(dates(s.db)).toEqual(['2026-11-01', '2026-12-01'])
    s.db.close()
    started.splice(0)

    generation.fail = true
    const again = run(undefined, new Date(2027, 0, 2, 9, 0, 0))
    expect(again.ok).toBe(true)
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('recorrências'), expect.any(Error))
    if (again.ok) expect(dates(again.db)).toEqual(['2026-11-01', '2026-12-01'])
  })
})

describe('arquivo que não abre: ocupado, pasta que não aceita gravação ou disco cheio', () => {
  test('o motivo de cada falha de acesso, sem confundir com "outro programa usando"', () => {
    const sqlite = (errcode: number) => Object.assign(new Error('x'), { code: 'ERR_SQLITE_ERROR', errcode })
    const fs = (code: string) => Object.assign(new Error('x'), { code })
    for (const e of [fs('EACCES'), fs('EPERM'), fs('EROFS'), sqlite(8), sqlite(8 | (1 << 8))]) {
      expect(accessFailure(e)).toEqual({ detail: DETAIL.readOnly, access: 'somente-leitura' })
    }
    for (const e of [fs('ENOSPC'), sqlite(13)]) expect(accessFailure(e)).toEqual({ detail: DETAIL.diskFull, access: 'disco-cheio' })
    for (const e of [sqlite(5), sqlite(6), sqlite(14), new Error('x')]) expect(accessFailure(e)).toEqual({ detail: DETAIL.inaccessible })
    expect(DETAIL.readOnly).toMatch(/^A pasta de dados não aceita gravação/)
    expect(DETAIL.diskFull).toMatch(/^O disco está cheio/)
  })

  test('pasta de dados que não dá para criar (sem permissão): recuperação com o motivo certo, sem lançar', () => {
    const box = makeSandbox()
    try {
      const blocked = join(box.dir, 'arquivo-no-caminho')
      writeFileSync(blocked, 'x') // um arquivo onde devia haver a pasta: mkdir falha
      const s = startup(join(blocked, 'dados'), new Date(2026, 11, 8, 10))
      expect(s).toMatchObject({ ok: false, reason: 'inacessivel' })
    } finally {
      box.cleanup()
    }
  })
})
