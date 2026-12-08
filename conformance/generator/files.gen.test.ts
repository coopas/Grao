// Arquivos nomeados (conformance/files/named/), cada um com entrada no manifesto (inspeção e desfecho de
// importar numa pasta nova), e a pasta de dados como o 0.2 deixa (conformance/files/datadir-0.2/).
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dumpFile, formatDump, normalizeWal, OUT, writeText } from './canon'
import { captureFile, dumpDb, sourceOf } from './record'
import { setSqlClock } from './clock'
import { openDb, type Db } from '../../src/main/db/connection'
import { APP_ID, migrate } from '../../src/main/db/migrate'
import { migration001 } from '../../src/main/db/migrations/001-init'
import { exportBackup } from '../../src/main/backup/export'
import { importBackup, inspectBackup } from '../../src/main/backup/import'
import { COLUMN_SPEC, type ColumnType } from '../../src/main/backup/columns'
import { runAutoBackup } from '../../src/main/backup/auto'
import { startup } from '../../src/main/startup'
import { createAccount } from '../../src/main/repo/accounts'
import { createCard } from '../../src/main/repo/cards'
import { createTransaction } from '../../src/main/repo/transactions'
import { migration002AtCf61eab } from '../main/db/fixtures/migration-002-cf61eab'
import { seedCardsDb } from '../main/backup/helpers'
import { MAX_CENTS } from '../../src/shared/money'

let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'grao-named-'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterAll(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

/** SQLite cru, sem o modo defensivo, para mexer no arquivo como outro programa faria. */
function raw(path: string, sql: string): void {
  const db = new DatabaseSync(path, { defensive: false })
  try {
    db.exec(sql)
  } finally {
    db.close()
  }
}

/** Grava em `path` um banco montado por `build` e exportado como o app exporta (VACUUM INTO, um arquivo só). */
function exported(path: string, build: (db: Db) => void, migrations = undefined as Parameters<typeof migrate>[1]): string {
  const work = join(dir, `obra-${basename(path)}.db`)
  const db = openDb(work)
  migrate(db, migrations)
  build(db)
  exportBackup(db, path)
  db.close()
  return path
}

/** O texto de um CREATE sem comentários e sem nenhuma cláusula CHECK (de coluna ou de tabela). */
function withoutChecks(sql: string): string {
  let text = sql.replace(/--[^\n]*/g, '')
  for (;;) {
    const m = /\bCHECK\s*\(/i.exec(text)
    if (!m) break
    let depth = 0
    let end = m.index + m[0].length - 1
    let quote: string | null = null
    for (; end < text.length; end++) {
      const ch = text[end]
      if (quote) { if (ch === quote) quote = null; continue }
      if (ch === "'" || ch === '"') quote = ch
      else if (ch === '(') depth++
      else if (ch === ')' && --depth === 0) break
    }
    let start = m.index
    const before = text.slice(0, start).trimEnd()
    // De tabela: a vírgula antes sai junto.
    if (before.endsWith(',')) start = before.length - 1
    text = text.slice(0, start) + text.slice(end + 1)
  }
  return text
}

/**
 * E sem o que a conferência de forma da importação não olha (chaves estrangeiras, UNIQUE fora da chave primária,
 * COLLATE e DEFAULT): o texto do esquema fica menor e o arquivo, de páginas de 512 bytes, cabe em 16 KB.
 */
function bareSchema(sql: string): string {
  const action = String.raw`(\s+ON\s+(DELETE|UPDATE)\s+(SET\s+NULL|CASCADE|RESTRICT|NO\s+ACTION))*`
  if (!/^\s*CREATE\s+TABLE/i.test(sql)) return withoutChecks(sql).replace(/\s+/g, ' ')
  return withoutChecks(sql)
    .replace(new RegExp(String.raw`,\s*FOREIGN\s+KEY\s*\([^)]*\)\s*REFERENCES\s+\w+\s*\([^)]*\)` + action, 'gi'), '')
    .replace(new RegExp(String.raw`\s+REFERENCES\s+\w+\s*\([^)]*\)` + action, 'gi'), '')
    .replace(/,\s*UNIQUE\s*\([^)]*\)/gi, '')
    .replace(/\s+UNIQUE\b/gi, '')
    .replace(/\s+COLLATE\s+NOCASE/gi, '')
    .replace(/\s+DEFAULT\s+('[^']*'|[-\w.]+)/gi, '')
    .replace(/\s+/g, ' ')
}

const named = (name: string) => {
  const entry = captureFile(join(dir, name), sourceOf(), { dir: 'named', name })
  expect(entry, name).not.toBeNull()
  return entry!
}

/** O que a primeira entrega gravava (o `seedV1` de tests/main/backup/backup-v1.test.ts:41-60). */
const SEED_V1 = `
  INSERT INTO accounts (id, name, type, initial_balance_cents, archived) VALUES
    (1, 'Conta A', 'corrente', 150000, 0), (2, 'Conta B', 'poupanca', 0, 0), (3, 'Antiga', 'dinheiro', -500, 1);
  INSERT INTO categories (id, name, kind, parent_id, art_key, archived) VALUES
    (33, 'Feira', 'despesa', 1, NULL, 0), (34, 'Velha', 'despesa', NULL, 'categorias/outros-despesa', 1);
  INSERT INTO tags (id, name) VALUES (1, 'Casa'), (2, 'Mercado'), (3, 'Viagem'), (4, 'sem uso');
  INSERT INTO settings (key, value) VALUES ('nino.silenciado', 'false'), ('movimento', 'reduzido');
  INSERT INTO transactions (id, kind, status, date, amount_cents, account_id, dest_account_id, category_id, description, notes, created_at, updated_at) VALUES
    (1, 'despesa', 'pago', '2026-11-03', 1500, 1, NULL, 1, 'Padaria', 'pão e leite', '2026-11-03 10:00:00', '2026-11-04 08:00:00'),
    (2, 'receita', 'pago', '2026-11-05', 500000, 1, NULL, 25, 'Salário', '', '2026-11-05 09:00:00', '2026-11-05 09:00:00'),
    (3, 'transferencia', 'pago', '2026-11-06', 20000, 1, 2, NULL, 'Reserva', '', '2026-11-06 09:00:00', '2026-11-06 09:00:00'),
    (5, 'despesa', 'pendente', '2026-12-20', 9900, 1, NULL, 33, 'Feira do mês', '', '2026-11-07 09:00:00', '2026-11-08 09:00:00'),
    (6, 'receita', 'pendente', '2026-12-25', 3000, 2, NULL, 26, 'Freela', 'nota', '2026-11-07 09:00:00', '2026-11-07 09:00:00'),
    (7, 'transferencia', 'pendente', '2026-12-26', 700, 2, 3, NULL, '', '', '2026-11-07 09:00:00', '2026-11-07 09:00:00'),
    (8, 'despesa', 'pago', '2026-10-01', 4200, 3, NULL, 34, 'Antiga', '', '2026-10-01 09:00:00', '2026-10-02 09:00:00'),
    (9, 'despesa', 'pendente', '2026-11-28', 2500, 3, NULL, 2, 'Pendente na arquivada', '', '2026-11-28 09:00:00', '2026-11-28 09:00:00'),
    (10, 'despesa', 'pago', '2026-11-10', 12345, 2, NULL, 2, 'Jantar', '', '2026-11-10 21:00:00', '2026-11-10 21:00:00'),
    (11, 'receita', 'pago', '2026-12-05', 480000, 1, NULL, 25, 'Salário', '', '2026-12-05 09:00:00', '2026-12-05 09:00:00'),
    (12, 'despesa', 'pago', '2026-12-06', 8640, 1, NULL, 33, 'Feira', '', '2026-12-06 09:00:00', '2026-12-06 09:00:00');
  INSERT INTO transaction_tags (transaction_id, tag_id) VALUES (1, 1), (1, 2), (5, 2), (8, 1), (8, 3), (10, 3), (12, 2);
`

describe('arquivos nomeados', () => {
  test('v1-com-etiquetas (e o retrato depois de migrar)', () => {
    const path = exported(join(dir, 'v1-com-etiquetas.grao'), (db) => db.exec(SEED_V1), [migration001])
    named('v1-com-etiquetas.grao')
    // O retrato depois de `migrate` (no próprio arquivo, numa cópia).
    const copy = join(dir, 'v1-migrado.db')
    copyFileSync(path, copy)
    const db = openDb(copy)
    migrate(db)
    writeText(join(OUT, 'files', 'named', 'v1-com-etiquetas.migrated.dump.json'), `${formatDump(dumpDb(db))}\n`)
    db.close()
  })

  test('v1-fk-quebrada: um lançamento com categoria que não existe (a migração 2 falha)', () => {
    exported(join(dir, 'v1-fk-quebrada.grao'), (db) => {
      db.exec('PRAGMA foreign_keys = OFF')
      db.exec(SEED_V1)
      db.run("INSERT INTO transactions (kind, status, date, amount_cents, account_id, category_id) VALUES ('despesa', 'pago', '2026-12-01', 100, 1, 999)")
    }, [migration001])
    expect(named('v1-fk-quebrada.grao').import).toMatchObject({ ok: false, codes: ['migracao'] })
  })

  test('v2-rico, cortado, v3-do-futuro e os mexidos a partir dele', () => {
    const rico = exported(join(dir, 'v2-rico.grao'), (db) => seedCardsDb(db))
    expect(named('v2-rico.grao').import.ok).toBe(true)
    const bytes = readFileSync(rico)
    writeFileSync(join(dir, 'cortado.grao'), bytes.subarray(0, Math.floor(bytes.length * 0.6)))
    named('cortado.grao')
    copyFileSync(rico, join(dir, 'v3-do-futuro.grao'))
    raw(join(dir, 'v3-do-futuro.grao'), 'PRAGMA user_version = 3')
    expect(named('v3-do-futuro.grao').inspect).toEqual({ ok: false, reason: 'versao-mais-nova' })

    // Um amount_cents de 2^60: o SQLite guarda, o JavaScript não lê como inteiro seguro.
    copyFileSync(rico, join(dir, 'inteiro-gigante.grao'))
    raw(join(dir, 'inteiro-gigante.grao'), 'UPDATE transactions SET amount_cents = 1152921504606846976 WHERE id = (SELECT MIN(id) FROM transactions)')
    named('inteiro-gigante.grao')

    // A fronteira do inteiro que o Grão lê: ±(2^53−1) entram; 2^53 e −2^53 são dados ilegíveis (lançamentos). Em
    // installment_group, uma coluna `int?` sem outro limite (as de centavos param antes, em MAX_CENTS) e sem CHECK
    // de sinal (um negativo não cai no integrity_check).
    const group = (sql: string) => `UPDATE transactions SET installment_group = ${sql} WHERE installment_group = `
    copyFileSync(rico, join(dir, 'inteiro-2a53-menos-1.grao'))
    raw(join(dir, 'inteiro-2a53-menos-1.grao'), `${group('9007199254740991')}(SELECT MIN(installment_group) FROM transactions);
      ${group('-9007199254740991')}(SELECT MAX(installment_group) FROM transactions WHERE installment_group > 0);`)
    expect(named('inteiro-2a53-menos-1.grao').import.ok).toBe(true)
    copyFileSync(rico, join(dir, 'inteiro-2a53.grao'))
    raw(join(dir, 'inteiro-2a53.grao'), `${group('9007199254740992')}(SELECT MIN(installment_group) FROM transactions)`)
    expect(named('inteiro-2a53.grao').import).toMatchObject({ ok: false, codes: ['dados-ilegiveis'] })
    copyFileSync(rico, join(dir, 'inteiro-menos-2a53.grao'))
    raw(join(dir, 'inteiro-menos-2a53.grao'), `${group('-9007199254740992')}(SELECT MIN(installment_group) FROM transactions)`)
    expect(named('inteiro-menos-2a53.grao').import).toMatchObject({ ok: false, codes: ['dados-ilegiveis'] })

    // Um limit_cents gravado como REAL (1000.0): a afinidade INTEGER converteria, então o tipo sai e volta pelo
    // writable_schema (sem o CHECK de typeof, que o integrity_check cobraria).
    const real = join(dir, 'real-inteiro.grao')
    copyFileSync(rico, real)
    const original = "limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(limit_cents) = 'integer' AND limit_cents >= 0)"
    raw(real, `PRAGMA writable_schema = ON; UPDATE sqlite_master SET sql = replace(sql, '${original.replace(/'/g, "''")}', 'limit_cents NOT NULL DEFAULT 0 CHECK (limit_cents >= 0)') WHERE name = 'cards'; PRAGMA writable_schema = OFF;`)
    raw(real, 'UPDATE cards SET limit_cents = 1000.0 WHERE id = 1')
    raw(real, "PRAGMA writable_schema = ON; UPDATE sqlite_master SET sql = replace(sql, 'limit_cents NOT NULL DEFAULT 0 CHECK (limit_cents >= 0)', 'limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (limit_cents >= 0)') WHERE name = 'cards'; PRAGMA writable_schema = OFF;")
    const check = new DatabaseSync(real, { readOnly: true })
    expect(check.prepare('SELECT typeof(limit_cents) AS t FROM cards WHERE id = 1').get()).toEqual({ t: 'real' })
    check.close()
    named('real-inteiro.grao')

    // Descrição com bytes que não são UTF-8.
    copyFileSync(rico, join(dir, 'texto-nao-utf8.grao'))
    raw(join(dir, 'texto-nao-utf8.grao'), "UPDATE transactions SET description = CAST(X'C328' AS TEXT) || 'x' || CAST(X'FF' AS TEXT) WHERE id = (SELECT MIN(id) FROM transactions)")
    named('texto-nao-utf8.grao')

    // Valor em texto numa coluna de centavos (o CHECK desligado ao gravar): dados que o Grão não lê.
    copyFileSync(rico, join(dir, 'valor-em-texto.grao'))
    raw(join(dir, 'valor-em-texto.grao'), "PRAGMA ignore_check_constraints = ON; UPDATE transactions SET amount_cents = 'abc' WHERE id = (SELECT MIN(id) FROM transactions);")
    expect(named('valor-em-texto.grao').import).toMatchObject({ ok: false, codes: ['dados-ilegiveis'] })

    // Carimbo e versão do Grão, mas uma tabela a mais: outra forma (importar recusa; como arquivo de dados, recuperação).
    copyFileSync(rico, join(dir, 'forma-errada.grao'))
    raw(join(dir, 'forma-errada.grao'), 'CREATE TABLE extra (x)')
    expect(named('forma-errada.grao').import).toMatchObject({ ok: false, codes: ['nao-e-grao'] })
  })

  test('fronteiras de leitura: ids e rowid além de 2^53, centavos em MAX_CENTS e além', () => {
    const rico = join(dir, 'v2-rico.grao')
    const variant = (name: string, sql: string) => {
      copyFileSync(rico, join(dir, name))
      raw(join(dir, name), sql)
      return named(name)
    }
    // Troca o id da conta 1 (e toda referência a ela) por `to`.
    const accountId = (to: string) => `PRAGMA foreign_keys = OFF;
      UPDATE accounts SET id = ${to} WHERE id = 1;
      UPDATE transactions SET account_id = ${to} WHERE account_id = 1;
      UPDATE transactions SET dest_account_id = ${to} WHERE dest_account_id = 1;
      UPDATE recurrences SET account_id = ${to} WHERE account_id = 1;
      UPDATE recurrences SET dest_account_id = ${to} WHERE dest_account_id = 1;
      UPDATE cards SET pay_account_id = ${to} WHERE pay_account_id = 1;`
    const MAX = MAX_CENTS
    // No limite: um arquivo só (se ele importa, cada caso importa).
    variant('limites-aceitos.grao', `${accountId('9007199254740991')}
      UPDATE settings SET rowid = 9007199254740991 WHERE key = 'interno.proximaRecorrencia';
      UPDATE accounts SET initial_balance_cents = ${MAX} WHERE id = 2;
      UPDATE accounts SET initial_balance_cents = -${MAX} WHERE id = 3;
      UPDATE transactions SET amount_cents = ${MAX} WHERE id = (SELECT MIN(id) FROM transactions);`)
    // Um passo além: um arquivo por caso.
    variant('id-2a53.grao', accountId('9007199254740992'))
    variant('rowid-settings-2a53.grao', "UPDATE settings SET rowid = 9007199254740992 WHERE key = 'interno.proximaRecorrencia'")
    variant('rowid-transaction-tags-2a53.grao', 'UPDATE transaction_tags SET rowid = 9007199254740992 WHERE rowid = (SELECT MIN(rowid) FROM transaction_tags)')
    variant('rowid-recurrence-amounts-2a53.grao', 'UPDATE recurrence_amounts SET rowid = 9007199254740992 WHERE rowid = (SELECT MIN(rowid) FROM recurrence_amounts)')
    variant('centavos-saldo-max-mais-1.grao', `UPDATE accounts SET initial_balance_cents = ${MAX + 1} WHERE id = 2`)
    variant('centavos-saldo-menos-max-menos-1.grao', `UPDATE accounts SET initial_balance_cents = -${MAX + 1} WHERE id = 2`)
    variant('centavos-valor-max-mais-1.grao', `UPDATE transactions SET amount_cents = ${MAX + 1} WHERE id = (SELECT MIN(id) FROM transactions)`)
  })

  test('sem CHECK: um arquivo por coluna de COLUMN_SPEC com um valor fora do tipo', () => {
    // O esquema do app sem nenhum CHECK (comentários fora, cada `CHECK (...)` tirado; e sem chaves estrangeiras,
    // UNIQUE fora da chave primária, COLLATE e DEFAULT, que a conferência de forma não olha), num banco novo de
    // páginas de 512 bytes (os arquivos ficam pequenos). Cada arquivo tem uma linha só, na tabela da coluna, com um valor fora
    // do tipo nela e valores bons nas outras: a importação chega à conferência de tipo daquela coluna.
    const fresh = openDb(':memory:')
    migrate(fresh)
    const objects = fresh.all<{ type: string; name: string; sql: string | null }>(
      "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type DESC, rowid")
    fresh.close()
    const schema = objects.map((o) => `${bareSchema(o.sql!)};`).join('\n')
    expect(schema).not.toMatch(/CHECK|REFERENCES|DEFAULT/i)
    const VALID: Record<string, Record<string, unknown>> = {
      accounts: { id: 1, name: 'Conta', type: 'corrente', initial_balance_cents: 0, archived: 0 },
      categories: { id: 1, name: 'Categoria', kind: 'despesa', parent_id: null, art_key: null, archived: 0 },
      tags: { id: 1, name: 'etiqueta' },
      transaction_tags: { transaction_id: 1, tag_id: 1 },
      settings: { key: 'chave', value: 'valor' },
      cards: { id: 1, name: 'Cartão', limit_cents: 0, closing_day: 10, due_day: 20, pay_account_id: null, art_key: null, archived: 0 },
      invoices: { id: 1, card_id: 1, close_month: '2026-12', closing_date: '2026-12-10', due_date: '2026-12-20' },
      recurrences: {
        id: 1, kind: 'despesa', account_id: 1, card_id: null, dest_account_id: null, category_id: 1, description: 'Fixa', notes: '', unit: 'mes',
        every: 1, start_date: '2026-12-01', end_date: null, auto: 0, paused: 0, generated_through: null, created_at: '2026-12-01 00:00:00'
      },
      recurrence_amounts: { recurrence_id: 1, from_date: '2026-12-01', amount_cents: 100 },
      transactions: {
        id: 1, kind: 'despesa', status: 'pago', date: '2026-12-01', amount_cents: 100, account_id: 1, dest_account_id: null, category_id: 1,
        description: '', notes: '', created_at: '2026-12-01 00:00:00', updated_at: '2026-12-01 00:00:00', card_id: null, dest_card_id: null,
        invoice_id: null, invoice_moved: 0, installment_group: null, installment_number: null, installment_count: null, recurrence_id: null,
        recurrence_date: null
      }
    }
    expect(Object.keys(VALID).sort()).toEqual(Object.keys(COLUMN_SPEC).sort())
    const INTEGER_KEY = new Set(['accounts', 'categories', 'tags', 'cards', 'invoices', 'recurrences', 'transactions'])
    /** Um valor fora do tipo para cada tipo de coluna (o texto em INTEGER e os bytes em TEXT não são convertidos). */
    const wrong = (type: ColumnType): string => {
      if (typeof type !== 'string') return "'nada'"
      if (type.startsWith('text')) return "X'00'"
      if (type.startsWith('date')) return "'2026-02-30'"
      if (type === 'month') return "'2026-13'"
      return "'x'"
    }
    const literal = (v: unknown) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`)
    const insert = (table: string, column: string | null) => {
      const row = VALID[table]
      const cols = Object.keys(row)
      const values = cols.map((c) => (c === column ? wrong(COLUMN_SPEC[table][c]) : literal(row[c])))
      return `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${values.join(', ')});`
    }
    const build = (path: string, inserts: string) =>
      raw(path, `PRAGMA page_size = 512; PRAGMA foreign_keys = OFF; ${schema}
        PRAGMA user_version = 2; PRAGMA application_id = ${APP_ID}; ${inserts}`)
    // Controle (não vira fixture): com as linhas boas de todas as tabelas, o arquivo importa.
    const box = mkdtempSync(join(dir, 'controle-'))
    build(join(box, 'ok.grao'), Object.keys(VALID).map((t) => insert(t, null)).join(' '))
    const live = join(box, 'grao.db')
    const db = openDb(live)
    migrate(db)
    db.close()
    importBackup({ livePath: live, backupPath: join(box, 'ok.grao'), backupsDir: join(box, 'backups'), now: new Date(2026, 11, 8) })
    let n = 0
    for (const [table, spec] of Object.entries(COLUMN_SPEC)) {
      for (const column of Object.keys(spec)) {
        if (column === 'id' && INTEGER_KEY.has(table)) continue
        const name = `sem-check-${table}-${column}.grao`
        build(join(dir, name), insert(table, column))
        expect(named(name).import, name).toMatchObject({ ok: false, codes: ['dados-ilegiveis'] })
        n++
      }
    }
    expect(n).toBe(63)
  })

  test('v2-dev-cf61eab: banco criado com o texto antigo da migração 2', () => {
    exported(join(dir, 'v2-dev-cf61eab.grao'), (db) => {
      const conta = createAccount(db, { name: 'Conta', type: 'corrente', initialBalanceCents: 1_000 })
      const card = createCard(db, { name: 'Nubank', limitCents: 0, closingDay: 10, dueDay: 20, payAccountId: conta.id, artKey: null })
      createTransaction(db, {
        kind: 'despesa', status: 'pago', date: '2026-12-01', amountCents: 9_000, accountId: null, cardId: card.id, destAccountId: null,
        categoryId: 1, description: 'Antiga', notes: '', tags: ['x'], installments: 3
      })
    }, [migration001, migration002AtCf61eab])
    expect(named('v2-dev-cf61eab.grao').import.ok).toBe(true)
  })

  test('texto e outro SQLite', () => {
    writeFileSync(join(dir, 'texto.grao'), 'isto é só um texto qualquer, não um banco de dados '.repeat(20))
    named('texto.grao')
    raw(join(dir, 'outro-sqlite.grao'), "CREATE TABLE notas (id INTEGER PRIMARY KEY, texto TEXT); INSERT INTO notas (texto) VALUES ('oi');")
    expect(named('outro-sqlite.grao').inspect).toEqual({ ok: false, reason: 'nao-e-grao' })
    expect(inspectBackup(join(dir, 'outro-sqlite.grao'))).toEqual({ ok: false, reason: 'nao-e-grao' })
    expect(APP_ID).toBe(0x4752414f)
  })
})

describe('pasta de dados do 0.2', () => {
  test('grao.db com -wal e -shm copiados com a conexão aberta, e a cópia automática da véspera', () => {
    const data = join(dir, 'dados')
    const s = startup(data, new Date(2026, 11, 7, 9, 0, 0))
    if (!s.ok) throw new Error(s.detail)
    const db = s.db
    const conta = createAccount(db, { name: 'Conta', type: 'corrente', initialBalanceCents: 50_000 })
    runAutoBackup(db, join(data, 'backups'), new Date(2026, 11, 7, 9, 0, 0))
    for (const [date, amountCents, description] of [['2026-12-05', 1_500, 'Padaria'], ['2026-12-06', 8_640, 'Feira'], ['2026-12-07', 3_000, 'Farmácia']] as const) {
      createTransaction(db, {
        kind: 'despesa', status: 'pago', date, amountCents, accountId: conta.id, cardId: null, destAccountId: null, categoryId: 1, description,
        notes: '', tags: []
      })
    }
    const out = join(OUT, 'files', 'datadir-0.2')
    mkdirSync(join(out, 'backups'), { recursive: true })
    // Com a conexão aberta: o -wal tem as mudanças (salt fixo, ver normalizeWal); o -shm (índice que o SQLite
    // refaz) vai zerado, com o mesmo tamanho, porque guarda o salt sorteado.
    writeText(join(out, 'grao.db'), readFileSync(join(data, 'grao.db')))
    writeText(join(out, 'grao.db-wal'), normalizeWal(readFileSync(join(data, 'grao.db-wal'))))
    writeText(join(out, 'grao.db-shm'), Buffer.alloc(readFileSync(join(data, 'grao.db-shm')).length))
    copyFileSync(join(data, 'backups', 'auto-2026-12-07.db'), join(out, 'backups', 'auto-2026-12-07.db'))
    db.close()
    // O que o app de hoje lê dessa pasta (numa cópia), aberta no dia seguinte.
    const again = join(dir, 'de-novo')
    mkdirSync(join(again, 'backups'), { recursive: true })
    for (const f of ['grao.db', 'grao.db-wal', 'grao.db-shm']) copyFileSync(join(out, f), join(again, f))
    copyFileSync(join(out, 'backups', 'auto-2026-12-07.db'), join(again, 'backups', 'auto-2026-12-07.db'))
    // A abertura é um passo: o relógio do SQLite vale a hora dela (a montagem acima ficou no de fora de passo).
    setSqlClock('2026-12-08 12:00:00')
    let opened: ReturnType<typeof startup>
    try {
      opened = startup(again, new Date(2026, 11, 8, 12, 0, 0))
    } finally {
      setSqlClock(null)
    }
    if (!opened.ok) throw new Error(opened.detail)
    expect(existsSync(join(again, 'backups', 'auto-2026-12-08.db'))).toBe(true)
    writeText(join(OUT, 'files', 'datadir-0.2.dump.json'), `${formatDump(dumpDb(opened.db))}\n`)
    opened.db.close()
    expect(dumpFile(join(again, 'backups', 'auto-2026-12-07.db')).tables.accounts.rows).toHaveLength(1)
  })
})
