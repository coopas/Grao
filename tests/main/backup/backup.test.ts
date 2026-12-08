import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Db } from '../../../src/main/db/connection'
import { APP_ID, SCHEMA_VERSION } from '../../../src/main/db/migrate'
import { allTransactions, createTransaction, removeGroup, removeTransaction } from '../../../src/main/repo/transactions'
import { listAccounts } from '../../../src/main/repo/accounts'
import { listCategories } from '../../../src/main/repo/categories'
import { cardFlows, invoiceCredits, invoiceSums, listCards, listInvoices } from '../../../src/main/repo/cards'
import { createRecurrence, listRecurrences, runGeneration } from '../../../src/main/repo/recurrences'
import { getSetting } from '../../../src/main/repo/settings'
import { cardPosition, invoiceViews } from '../../../src/core/cards'
import { exportBackup } from '../../../src/main/backup/export'
import { BackupRefusedError, clearSideFiles, importBackup, inspectBackup, PRE_IMPORT_KEEP } from '../../../src/main/backup/import'
import { freePath, readOnlyUrl } from '../../../src/main/backup/files'
import { countKeptCopies, listKeptCopies } from '../../../src/main/backup/kept'
import { setAside } from '../../../src/main/backup/recover'
import { AUTO_KEEP, listAutoBackups, pruneAutoBackups, runAutoBackup } from '../../../src/main/backup/auto'
import { COPY_KIND_TEXT, bestCopy } from '../../../src/shared/backup'
import { transactionsCsv } from '../../../src/main/backup/csv'
import { CARDS_TODAY, emptyGraoFile, hash, makeSandbox, newerSql, rawSqlite, seedCardsDb, seedGraoFile } from './helpers'

let box: ReturnType<typeof makeSandbox>
let dir: string
let backupsDir: string
let open: (p: string) => Db
const now = new Date(2026, 11, 7, 14, 30, 5)

// Arquivos usados pelos testes do plano.
let livePath: string
let pathB: string
let file: string
let txtFile: string
let otherSqlite: string
let newerFile: string
let dbA: Db

beforeEach(() => {
  box = makeSandbox()
  ;({ dir, backupsDir, open } = box)
  livePath = join(dir, 'grao.db')
  seedGraoFile(livePath)
  pathB = join(dir, 'b', 'grao.db')
  file = join(dir, 'grao-backup-2026-12-07.grao')
  txtFile = join(dir, 'texto.grao')
  writeFileSync(txtFile, 'isto é só um texto qualquer, não um banco de dados '.repeat(20))
  otherSqlite = join(dir, 'outro.sqlite')
  rawSqlite(otherSqlite, 'CREATE TABLE notas (id INTEGER PRIMARY KEY, texto TEXT); INSERT INTO notas (texto) VALUES (\'oi\');')
  newerFile = join(dir, 'nova.grao')
  rawSqlite(newerFile, newerSql)
})
afterEach(() => box.cleanup())

/** Segundo computador: banco do Grão vazio. */
function makeB(): void {
  mkdirSync(join(dir, 'b'), { recursive: true })
  emptyGraoFile(pathB)
}

describe('exportar e importar', () => {
  test('ida e volta: exportar, importar em banco vazio, dados iguais', () => {
    dbA = open(livePath)
    makeB()
    exportBackup(dbA, file)
    importBackup({ livePath: pathB, backupPath: file, backupsDir, now })
    expect(allTransactions(open(pathB))).toEqual(allTransactions(dbA))
  })
  test('exportar falha se o destino já existe e não mexe nele', () => {
    dbA = open(livePath)
    writeFileSync(file, 'ocupado')
    expect(() => exportBackup(dbA, file)).toThrow()
    expect(readFileSync(file, 'utf8')).toBe('ocupado')
  })
  test('o backup exportado é um arquivo só, fora do modo WAL', () => {
    dbA = open(livePath)
    exportBackup(dbA, file)
    expect(readdirSync(dir).filter((f) => f.startsWith('grao-backup'))).toEqual(['grao-backup-2026-12-07.grao'])
    const header = readFileSync(file)
    expect([header[18], header[19]]).toEqual([1, 1])
  })
  test('arquivo de texto qualquer é recusado como ilegível', () => expect(inspectBackup(txtFile)).toEqual({ ok: false, reason: 'ilegivel' }))
  test('arquivo que não existe é ilegível', () => expect(inspectBackup(join(dir, 'nada.grao'))).toEqual({ ok: false, reason: 'ilegivel' }))
  test('sqlite de outro programa é recusado', () => expect(inspectBackup(otherSqlite)).toEqual({ ok: false, reason: 'nao-e-grao' }))
  test('backup de versão mais nova é recusado', () => expect(inspectBackup(newerFile)).toEqual({ ok: false, reason: 'versao-mais-nova' }))
  test('backup danificado é recusado como corrompido', () => {
    dbA = open(livePath)
    // Banco com páginas suficientes para estragar o meio sem tocar no cabeçalho.
    for (let i = 0; i < 300; i++) dbA.run('INSERT INTO accounts (name, type) VALUES (?, ?)', `conta ${i} `.repeat(30), 'corrente')
    exportBackup(dbA, file)
    const bytes = readFileSync(file)
    for (let i = 4096 * 3; i < 4096 * 6; i++) bytes[i] = 0x41
    writeFileSync(file, bytes)
    expect(inspectBackup(file)).toEqual({ ok: false, reason: 'corrompido' })
  })
  test('inspecionar devolve o resumo', () => {
    dbA = open(livePath)
    exportBackup(dbA, file)
    expect(inspectBackup(file)).toEqual({
      ok: true,
      info: { schemaVersion: SCHEMA_VERSION, transactions: 3, accounts: 1, firstDate: '2026-11-28', lastDate: '2026-12-05' }
    })
  })
  test('inspecionar não deixa -wal/-shm ao lado do backup nem muda os bytes', () => {
    dbA = open(livePath)
    exportBackup(dbA, file)
    // Mesmo um arquivo em modo WAL (como o banco vivo) não ganha arquivos ao lado.
    const walFile = join(dir, 'wal.grao')
    emptyGraoFile(walFile)
    for (const f of [file, walFile]) {
      const before = hash(f)
      expect(inspectBackup(f).ok).toBe(true)
      expect(hash(f)).toBe(before)
      expect(existsSync(`${f}-wal`)).toBe(false)
      expect(existsSync(`${f}-shm`)).toBe(false)
    }
  })
  test('importar arquivo recusado não altera o banco atual nem cria cópia', () => {
    expect(() => importBackup({ livePath, backupPath: txtFile, backupsDir, now })).toThrow()
    expect(allTransactions(open(livePath))).toHaveLength(3); expect(readdirSync(backupsDir)).toEqual([])
  })
  test('cada recusa leva o motivo no erro', () => {
    for (const [path, reason] of [[txtFile, 'ilegivel'], [otherSqlite, 'nao-e-grao'], [newerFile, 'versao-mais-nova']] as const) {
      try {
        importBackup({ livePath, backupPath: path, backupsDir, now })
        throw new Error('não recusou')
      } catch (e) {
        expect(e).toBeInstanceOf(BackupRefusedError)
        expect((e as BackupRefusedError).reason).toBe(reason)
      }
    }
  })
  test('importar o próprio banco atual é recusado', () => {
    const before = hash(livePath)
    expect(() => importBackup({ livePath, backupPath: livePath, backupsDir, now })).toThrow(BackupRefusedError)
    expect(() => importBackup({ livePath, backupPath: join(dir, '.', 'GRAO.DB'), backupsDir, now })).toThrow(/arquivo de dados que o Grão está usando/)
    expect(hash(livePath)).toBe(before)
    expect(readdirSync(backupsDir)).toEqual([])
  })
  test('importar guarda cópia de segurança do estado anterior', () => {
    makeB()
    dbA = open(pathB)
    exportBackup(dbA, file) // backup vazio
    dbA.close()
    const { safetyCopy } = importBackup({ livePath, backupPath: file, backupsDir, now })
    expect(safetyCopy).toBe(join(backupsDir, 'pre-importacao-20261207-143005.db'))
    expect(allTransactions(open(safetyCopy))).toHaveLength(3)
    expect(allTransactions(open(livePath))).toHaveLength(0)
  })
  test('exportar, apagar um lançamento, importar: o lançamento volta', () => {
    dbA = open(livePath)
    exportBackup(dbA, file)
    const gone = allTransactions(dbA)[0]
    removeTransaction(dbA, gone.id)
    dbA.close()
    importBackup({ livePath, backupPath: file, backupsDir, now })
    expect(allTransactions(open(livePath)).map((t) => t.id)).toContain(gone.id)
    expect(existsSync(`${livePath}-wal`) && readFileSync(`${livePath}-wal`).length > 0).toBe(false)
  })
  test('backup de versão antiga é migrado ao importar', () => {
    const old = join(dir, 'antigo.grao')
    rawSqlite(old, `PRAGMA application_id = ${APP_ID}; PRAGMA user_version = 0;`)
    importBackup({ livePath, backupPath: old, backupsDir, now })
    const db = open(livePath)
    expect(db.get<{ user_version: number }>('PRAGMA user_version')!.user_version).toBe(SCHEMA_VERSION)
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM categories')!.n).toBe(32)
  })
  test('falha depois da cópia de segurança (arquivo não passa na verificação) deixa os dados atuais como estavam', () => {
    // Passa na inspeção (é do Grão, versão 0, íntegro), mas a migração quebra: já existe uma tabela "accounts" diferente.
    const trap = join(dir, 'armadilha.grao')
    rawSqlite(trap, `PRAGMA application_id = ${APP_ID}; CREATE TABLE accounts (x);`)
    expect(inspectBackup(trap).ok).toBe(true)
    const before = hash(livePath)
    expect(() => importBackup({ livePath, backupPath: trap, backupsDir, now })).toThrow()
    expect(hash(livePath)).toBe(before)
    expect(allTransactions(open(livePath))).toHaveLength(3)
    // Nenhum arquivo temporário sobrou na pasta dos dados.
    expect(readdirSync(dir).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
  })
})

describe('arquivos de outras origens', () => {
  test('cópia crua de um banco aberto (com -wal ao lado) é recusada como incompleta; o .grao exportado não', () => {
    dbA = open(livePath)
    exportBackup(dbA, file)
    const raw = join(dir, 'copiado.db')
    copyFileSync(livePath, raw)
    writeFileSync(`${raw}-wal`, Buffer.alloc(4096, 1))
    expect(inspectBackup(raw)).toEqual({ ok: false, reason: 'incompleto' })
    expect(() => importBackup({ livePath: pathB, backupPath: raw, backupsDir, now })).toThrow(/Exportar backup/)
    writeFileSync(`${raw}-wal`, '') // -wal vazio: nada pendente
    expect(inspectBackup(raw).ok).toBe(true)
    expect(inspectBackup(file).ok).toBe(true)
  })
  test('caminho de rede vira URI com quatro barras (o SQLite recusa servidor na URI)', () => {
    expect(readOnlyUrl(String.raw`\\servidor\pasta\Meus backups\grao #1.grao`).href).toBe(
      'file:////servidor/pasta/Meus%20backups/grao%20%231.grao?immutable=1'
    )
    expect(readOnlyUrl('//servidor/pasta/b.grao').href).toBe('file:////servidor/pasta/b.grao?immutable=1')
    expect(readOnlyUrl(join(dir, 'a.grao')).href).toMatch(/^file:\/\/\/.+a\.grao\?immutable=1$/)
  })
  test('caminho de rede de verdade abre (compartilhamento administrativo local, se existir)', () => {
    dbA = open(livePath)
    exportBackup(dbA, file)
    const unc = '\\\\localhost\\' + file.replace(':', '$')
    if (process.platform !== 'win32' || !existsSync(unc)) return // sem compartilhamento: só o teste da URI acima
    expect(inspectBackup(unc)).toMatchObject({ ok: true, info: { transactions: 3 } })
  })
})

describe('cópias automáticas', () => {
  const day = (d: number, h = 10) => new Date(2026, 11, d, h)
  const autoName = (d: number) => `auto-2026-12-${String(d).padStart(2, '0')}.db`
  test('automática: uma por dia, mantém 7', () => {
    const db = open(livePath)
    for (let d = 1; d <= 9; d++) runAutoBackup(db, backupsDir, new Date(2026, 11, d, 10))
    expect(runAutoBackup(db, backupsDir, new Date(2026, 11, 9, 18))).toBeNull()
    expect(listAutoBackups(backupsDir, day(9, 18)).map(b => b.date)).toEqual(['2026-12-09','2026-12-08','2026-12-07','2026-12-06','2026-12-05','2026-12-04','2026-12-03'])
  })
  test('as cópias pre-importacao e pre-migracao não entram na conta nem são apagadas', () => {
    const db = open(livePath)
    writeFileSync(join(backupsDir, 'pre-importacao-20261201-100000.db'), 'x')
    writeFileSync(join(backupsDir, 'pre-migracao-v1.db'), 'x')
    for (let d = 1; d <= 9; d++) runAutoBackup(db, backupsDir, day(d))
    expect(listAutoBackups(backupsDir, day(9))).toHaveLength(7)
    expect(readdirSync(backupsDir)).toEqual(expect.arrayContaining(['pre-importacao-20261201-100000.db', 'pre-migracao-v1.db']))
  })
  test('a cópia automática devolve o caminho, tem os dados e vem com o resumo', () => {
    const db = open(livePath)
    const path = runAutoBackup(db, backupsDir, now)
    expect(path).toBe(join(backupsDir, 'auto-2026-12-07.db'))
    expect(listAutoBackups(backupsDir, now)).toEqual([
      { path, date: '2026-12-07', check: { ok: true, info: expect.objectContaining({ transactions: 3, accounts: 1, firstDate: '2026-11-28', lastDate: '2026-12-05' }) } }
    ])
    expect(allTransactions(open(path!))).toHaveLength(3)
  })
  test('pasta de cópias que não existe: lista vazia, e a cópia cria a pasta', () => {
    const missing = join(dir, 'sem', 'pasta')
    expect(listAutoBackups(missing, now)).toEqual([])
    expect(runAutoBackup(open(livePath), missing, now)).toBe(join(missing, 'auto-2026-12-07.db'))
  })
  test('banco sem contas nem lançamentos não gera cópia', () => {
    const empty = join(dir, 'vazio.db')
    emptyGraoFile(empty)
    expect(runAutoBackup(open(empty), backupsDir, now)).toBeNull()
    expect(readdirSync(backupsDir)).toEqual([])
  })
  test('uma semana de cópias vazias não tira a última cópia boa', () => {
    const db = open(livePath)
    runAutoBackup(db, backupsDir, day(1)) // a boa
    for (let d = 2; d <= 9; d++) emptyGraoFile(join(backupsDir, autoName(d))) // vazias (de antes da regra, ou dados apagados)
    pruneAutoBackups(backupsDir, day(9))
    const dates = listAutoBackups(backupsDir, day(9)).map((b) => b.date)
    expect(dates).toContain('2026-12-01')
    expect(dates).toHaveLength(8) // 7 mais novas + a boa
    expect(dates).not.toContain('2026-12-02') // a vazia mais antiga sai
  })
  test('cópia que não abre aparece como inutilizável e não protege a boa', () => {
    const db = open(livePath)
    runAutoBackup(db, backupsDir, day(1))
    for (let d = 2; d <= 9; d++) writeFileSync(join(backupsDir, autoName(d)), 'estragada')
    pruneAutoBackups(backupsDir, day(9))
    const list = listAutoBackups(backupsDir, day(9))
    expect(list[0].check).toEqual({ ok: false, reason: 'ilegivel' })
    expect(list.map((b) => b.date)).toContain('2026-12-01')
  })
  test('cópia com data no futuro: listada no fim, marcada, nunca a mais recente e nunca apagada pela rotação', () => {
    const db = open(livePath)
    runAutoBackup(db, backupsDir, day(1))
    copyFileSync(join(backupsDir, autoName(1)), join(backupsDir, 'auto-2030-01-01.db'))
    for (let d = 2; d <= 9; d++) runAutoBackup(db, backupsDir, day(d))
    const list = listAutoBackups(backupsDir, day(9))
    expect(list[0].date).toBe('2026-12-09')
    expect(bestCopy(list)?.date).toBe('2026-12-09')
    expect(list.at(-1)).toMatchObject({ date: '2030-01-01', future: true })
    expect(list.filter((b) => !b.future)).toHaveLength(7)
  })
})

describe('csv', () => {
  test('csv escapa separador, aspas e fórmula', () => {
    // descrição: =SOMA(A1);"teste"
    const db = open(livePath)
    const despesa = transactionsCsv(db).split('\r\n').find((l) => l.includes('SOMA'))!
    expect(despesa).toContain(`"'=SOMA(A1);""teste"""`)
  })
  test('csv escapa separador, aspas e fórmula (linha 1 do plano)', () => {
    const db = open(livePath)
    removeTransaction(db, allTransactions(db).find((t) => t.description !== '=SOMA(A1);"teste"' && t.date === '2026-11-28')!.id)
    expect(transactionsCsv(db).split('\r\n')[1]).toContain(`"'=SOMA(A1);""teste"""`)
  })
  test('csv: despesa negativa com vírgula decimal', () => expect(transactionsCsv(open(livePath))).toContain(';-86,40;'))
  test('csv: BOM, cabeçalho, datas dd/mm/aaaa, acentos, etiquetas e quebra de linha entre aspas', () => {
    const csv = transactionsCsv(open(livePath))
    expect(csv.startsWith('\uFEFF')).toBe(true)
    const lines = csv.slice(1).split('\r\n')
    expect(lines[0]).toBe('data;tipo;situacao;descricao;categoria;conta;conta_destino;valor;etiquetas;observacao;cartao;fatura;parcela;total_parcelas_restantes;fatura_movida;conta_fixa')
    expect(lines[1]).toBe('28/11/2026;despesa;pendente;Feira açaí;Mercado;Conta Corrente;;-1234,56;;;;;;;;')
    expect(csv).toContain('03/12/2026;despesa;pago;"\'=SOMA(A1);""teste""";Mercado;Conta Corrente;;-86,40;casa, mês;"linha 1\nlinha 2"')
    expect(csv).toContain('05/12/2026;receita;pago;Salário de dezembro;Salário;Conta Corrente;;5000,00;;')
  })
  test('csv: célula começando com tabulação ou retorno de carro também ganha apóstrofo', () => {
    const db = open(livePath)
    const base = allTransactions(db)[0]
    createTransaction(db, { ...base, description: 'tab', notes: '\t=1+1', tags: [] })
    createTransaction(db, { ...base, description: 'cr', notes: '\r=2', tags: [] })
    const csv = transactionsCsv(db)
    expect(csv).toContain(";'\t=1+1")
    expect(csv).toContain(`;"'\r=2"`)
  })
  test('csv: célula de texto começando com +, - ou @ ganha apóstrofo; valor não', () => {
    const db = open(livePath)
    const base = allTransactions(db)[0]
    for (const d of ['+1', '-2', '@x']) createTransaction(db, { ...base, description: d, notes: '', tags: [] })
    const csv = transactionsCsv(db)
    expect(csv).toContain(";'+1;")
    expect(csv).toContain(";'-2;")
    expect(csv).toContain(";'@x;")
    expect(csv).not.toContain(";'-86,40;")
  })
  test('csv: transferência mostra a conta de destino, valor positivo', () => {
    const db = open(livePath)
    const base = allTransactions(db)[0]
    db.run("INSERT INTO accounts (name, type) VALUES ('Poupança', 'poupanca')")
    createTransaction(db, { ...base, kind: 'transferencia', status: 'pago', categoryId: null, destAccountId: 2, amountCents: 5, description: 'Reserva', notes: '', tags: [] })
    expect(transactionsCsv(db)).toContain(';transferencia;pago;Reserva;;Conta Corrente;Poupança;0,05;;')
  })
})

/**
 * Todas as linhas de todas as tabelas, em ordem do conteúdo (o `VACUUM INTO` pode renumerar o rowid das
 * tabelas sem chave inteira, como `transaction_tags` e `settings`; as que têm `id` mantêm o id).
 */
function allRows(db: Db): Record<string, string[]> {
  const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  return Object.fromEntries(tables.map(({ name }) => [name, db.all(`SELECT * FROM ${name}`).map((r) => JSON.stringify(r)).sort()]))
}

/** O que as telas de cartões mostram, pelas regras puras: faturas e posição de cada cartão. */
function cardFigures(db: Db, today: string) {
  const flows = cardFlows(db, today)
  return listCards(db).map((card) => {
    const views = invoiceViews(listInvoices(db, card.id), invoiceSums(db, card.id, today), today, invoiceCredits(db, card.id, today))
    return { card, views, position: cardPosition(card, views, flows, today) }
  })
}

describe('backup da versão 2 (cartões, parcelas e contas fixas)', () => {
  let seeded: ReturnType<typeof seedCardsDb>
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {}) // a conta fixa que pede atenção avisa no log
    const db = open(livePath)
    seeded = seedCardsDb(db)
    db.close()
  })
  afterEach(() => vi.restoreAllMocks())

  /** Exporta o banco vivo e importa num computador novo (pasta de dados vazia). */
  function roundTrip(): { a: Db; b: Db } {
    const a = open(livePath)
    exportBackup(a, file)
    a.close()
    const otherDir = join(dir, 'outro-pc')
    mkdirSync(otherDir)
    const bPath = join(otherDir, 'grao.db')
    emptyGraoFile(bPath)
    importBackup({ livePath: bPath, backupPath: file, backupsDir: join(otherDir, 'backups'), now })
    return { a: open(livePath), b: open(bPath) }
  }

  test('o backup leva a versão do esquema', () => {
    exportBackup(open(livePath), file)
    expect(inspectBackup(file)).toMatchObject({ ok: true, info: { schemaVersion: 2 } })
    expect(SCHEMA_VERSION).toBe(2)
  })

  test('ida e volta: todas as linhas de todas as tabelas iguais, chaves e integridade ok', () => {
    const { a, b } = roundTrip()
    expect(allRows(b)).toEqual(allRows(a))
    expect(allTransactions(b)).toEqual(allTransactions(a))
    expect(listCards(b)).toEqual(listCards(a))
    expect(listRecurrences(b, CARDS_TODAY)).toEqual(listRecurrences(a, CARDS_TODAY))
    expect(b.all('PRAGMA foreign_key_check')).toEqual([])
    expect(b.all('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }])
    // O que foi semeado está mesmo lá: parcelas (um grupo pela metade), movida, pagamentos, contas fixas de todo tipo.
    const txs = allTransactions(b)
    expect(txs.filter((t) => t.installment?.group === seeded.groups[1]).map((t) => t.installment!.number)).toEqual([2, 1])
    expect(txs.some((t) => t.invoiceMoved)).toBe(true)
    expect(txs.filter((t) => t.destCardId !== null)).toHaveLength(2)
    expect(listRecurrences(b, CARDS_TODAY).map((r) => [r.description, r.state, r.amounts.length])).toEqual([
      ['Aluguel', 'ativa', 2], ['Luz', 'ativa', 1], ['Streaming', 'ativa', 1], ['Academia', 'pausada', 1],
      ['Curso', 'encerrada', 1], ['Revista', 'pausada', 1]
    ])
  })

  test('faturas e posição de cada cartão iguais (as mesmas regras das telas)', () => {
    const { a, b } = roundTrip()
    for (const day of [CARDS_TODAY, '2026-11-15', '2027-02-01']) expect(cardFigures(b, day)).toEqual(cardFigures(a, day))
    expect(cardFigures(b, CARDS_TODAY)[0].position.owedCents).toBeGreaterThan(0)
  })

  test('os contadores vêm junto: grupo de parcelas e conta fixa novos nunca repetem um número já usado', () => {
    const { a, b } = roundTrip()
    for (const key of ['interno.proximoGrupoParcelas', 'interno.proximaRecorrencia']) {
      expect(getSetting(b, key)).toBe(getSetting(a, key))
      expect(getSetting(b, key)).not.toBeNull()
    }
    const cartao = listCards(b)[0]
    const mercado = listCategories(b).find((c) => c.name === 'Mercado')!
    const novo = createTransaction(b, {
      kind: 'despesa', status: 'pago', date: '2026-12-08', amountCents: 9_000, accountId: null, cardId: cartao.id,
      destAccountId: null, categoryId: mercado.id, description: 'Nova', notes: '', tags: [], installments: 3
    })
    expect(novo.installment!.group).toBeGreaterThan(seeded.deletedGroup)
    expect(seeded.groups).not.toContain(novo.installment!.group)
    const fixa = createRecurrence(b, {
      kind: 'despesa', accountId: listAccounts(b)[0].id, cardId: null, destAccountId: null, categoryId: mercado.id,
      description: 'Nova fixa', notes: '', unit: 'mes', every: 1, startDate: '2026-12-08', endDate: null, auto: true, amountCents: 100
    }, CARDS_TODAY)
    expect(fixa.id).toBeGreaterThan(seeded.deletedRecurrence)
  })

  test('backup mexido com os dois contadores para trás: compra e conta fixa novas não reaproveitam número que existe', () => {
    const a = open(livePath)
    exportBackup(a, file)
    a.close()
    rawSqlite(file, "UPDATE settings SET value = '1' WHERE key IN ('interno.proximoGrupoParcelas', 'interno.proximaRecorrencia')")
    makeB()
    importBackup({ livePath: pathB, backupPath: file, backupsDir, now })
    const b = open(pathB)
    expect(getSetting(b, 'interno.proximoGrupoParcelas')).toBe('1')
    const groups = b.all<{ g: number }>('SELECT DISTINCT installment_group AS g FROM transactions WHERE installment_group IS NOT NULL').map((r) => r.g)
    const recurrenceIds = b.all<{ id: number }>('SELECT id FROM recurrences').map((r) => r.id)
    const mercado = listCategories(b).find((c) => c.name === 'Mercado')!
    const novo = createTransaction(b, {
      kind: 'despesa', status: 'pago', date: '2026-12-08', amountCents: 9_000, accountId: null, cardId: listCards(b)[0].id,
      destAccountId: null, categoryId: mercado.id, description: 'Nova', notes: '', tags: [], installments: 3
    })
    expect(novo.installment!.group).toBeGreaterThan(Math.max(...groups))
    const fixa = createRecurrence(b, {
      kind: 'despesa', accountId: listAccounts(b)[0].id, cardId: null, destAccountId: null, categoryId: mercado.id,
      description: 'Nova fixa', notes: '', unit: 'mes', every: 1, startDate: '2026-12-08', endDate: null, auto: true, amountCents: 100
    }, CARDS_TODAY)
    expect(fixa.id).toBeGreaterThan(Math.max(...recurrenceIds))
    // Apagar a compra nova pelo grupo não leva nada das antigas.
    const before = allTransactions(b).filter((t) => t.installment && t.installment.group !== novo.installment!.group).length
    removeGroup(b, novo.id)
    expect(allTransactions(b).filter((t) => t.installment).length).toBe(before)
  })

  test('backup num caminho com acentos, espaços e emoji: exporta, confere e importa', () => {
    const odd = join(dir, 'Meus backups ação', 'grão de café 🌱 (cópia).grao')
    mkdirSync(join(dir, 'Meus backups ação'))
    const a = open(livePath)
    exportBackup(a, odd)
    const rows = allTransactions(a)
    a.close()
    expect(inspectBackup(odd)).toMatchObject({ ok: true, info: { schemaVersion: 2, transactions: rows.length } })
    makeB()
    importBackup({ livePath: pathB, backupPath: odd, backupsDir: join(dir, 'Cópias ç'), now })
    expect(allTransactions(open(pathB))).toEqual(rows)
  })

  test('a geração das contas fixas depois de importar não duplica cobrança', () => {
    const { a, b } = roundTrip()
    expect(runGeneration(b, CARDS_TODAY).created).toBe(0)
    expect(allRows(b)).toEqual(allRows(a))
    for (const day of ['2027-01-10', '2027-03-15']) {
      const createdA = runGeneration(a, day).created
      expect(runGeneration(b, day).created).toBe(createdA)
      expect(allRows(b)).toEqual(allRows(a))
    }
    const occurrences = b.all<{ n: number }>(
      'SELECT COUNT(*) AS n FROM transactions WHERE recurrence_id IS NOT NULL GROUP BY recurrence_id, recurrence_date HAVING n > 1'
    )
    expect(occurrences).toEqual([])
  })

  test('importar o backup v2 sobre dados v2 guarda a cópia de segurança com os cartões', () => {
    makeB()
    const b = open(pathB)
    b.run("INSERT INTO accounts (name, type) VALUES ('Só no B', 'corrente')")
    exportBackup(b, file)
    b.close()
    const { safetyCopy } = importBackup({ livePath, backupPath: file, backupsDir, now })
    expect(listAccounts(open(livePath)).map((x) => x.name)).toEqual(['Só no B'])
    expect(allTransactions(open(safetyCopy)).some((t) => t.cardId !== null)).toBe(true)
  })
})

describe('cópias de antes de importar', () => {
  const preName = (d: number, h = 10) => `pre-importacao-202611${String(d).padStart(2, '0')}-${String(h).padStart(2, '0')}0000.db`
  const preFiles = () => readdirSync(backupsDir).filter((f) => f.startsWith('pre-importacao-')).sort()

  test(`ficam as ${PRE_IMPORT_KEEP} mais novas, contando a nova; as automáticas e as outras não entram na conta`, () => {
    const db = open(livePath)
    for (let d = 1; d <= 9; d++) exportBackup(db, join(backupsDir, preName(d)))
    exportBackup(db, join(backupsDir, 'pre-migracao-v1.db'))
    runAutoBackup(db, backupsDir, new Date(2026, 11, 1, 8))
    exportBackup(db, file)
    db.close()
    const { safetyCopy } = importBackup({ livePath, backupPath: file, backupsDir, now })
    expect(PRE_IMPORT_KEEP).toBe(AUTO_KEEP)
    expect(preFiles()).toHaveLength(PRE_IMPORT_KEEP)
    expect(preFiles()).toContain('pre-importacao-20261207-143005.db')
    expect(safetyCopy).toBe(join(backupsDir, 'pre-importacao-20261207-143005.db'))
    expect(preFiles()[0]).toBe(preName(4)) // 1, 2 e 3 saíram
    expect(readdirSync(backupsDir)).toEqual(expect.arrayContaining(['pre-migracao-v1.db', 'auto-2026-12-01.db']))
  })

  test('duas no mesmo segundo: a com sufixo é a mais nova e fica', () => {
    const db = open(livePath)
    for (let d = 1; d <= 6; d++) exportBackup(db, join(backupsDir, preName(d)))
    exportBackup(db, file)
    db.close()
    importBackup({ livePath, backupPath: file, backupsDir, now })
    importBackup({ livePath, backupPath: file, backupsDir, now })
    expect(preFiles()).toContain('pre-importacao-20261207-143005.db')
    expect(preFiles()).toContain('pre-importacao-20261207-143005-2.db')
    expect(preFiles()).toHaveLength(PRE_IMPORT_KEEP)
    expect(preFiles()).not.toContain(preName(1))
  })

  test('a última cópia com dados nunca sai, mesmo atrás de várias vazias ou estragadas', () => {
    const db = open(livePath)
    exportBackup(db, join(backupsDir, preName(1))) // a única com dados
    db.close()
    for (let d = 2; d <= 5; d++) emptyGraoFile(join(backupsDir, preName(d)))
    for (let d = 6; d <= 9; d++) writeFileSync(join(backupsDir, preName(d)), 'estragada')
    // O banco vivo fica vazio antes da importação: a cópia nova também é vazia.
    rmSync(livePath)
    emptyGraoFile(livePath)
    makeB()
    exportBackup(open(pathB), file)
    importBackup({ livePath, backupPath: file, backupsDir, now })
    expect(preFiles()).toContain(preName(1))
    expect(preFiles()).toContain('pre-importacao-20261207-143005.db')
  })

  test('cópia com data no futuro não conta nem sai', () => {
    const db = open(livePath)
    exportBackup(db, join(backupsDir, 'pre-importacao-20300101-120000.db'))
    for (let d = 1; d <= 9; d++) exportBackup(db, join(backupsDir, preName(d)))
    exportBackup(db, file)
    db.close()
    importBackup({ livePath, backupPath: file, backupsDir, now })
    expect(preFiles()).toContain('pre-importacao-20300101-120000.db')
    expect(preFiles()).toHaveLength(PRE_IMPORT_KEEP + 1)
  })

  test('arquivo recusado logo na conferência: nenhuma cópia feita, nenhuma apagada', () => {
    const db = open(livePath)
    for (let d = 1; d <= 9; d++) exportBackup(db, join(backupsDir, preName(d)))
    db.close()
    const before = preFiles()
    expect(() => importBackup({ livePath, backupPath: newerFile, backupsDir, now })).toThrow(BackupRefusedError)
    expect(preFiles()).toEqual(before)
  })

  test('importação que falha depois da cópia: a rotação roda e a cópia nova fica; falhas repetidas não enchem a pasta', () => {
    const db = open(livePath)
    for (let d = 1; d <= 9; d++) exportBackup(db, join(backupsDir, preName(d)))
    db.close()
    const trap = join(dir, 'armadilha.grao')
    rawSqlite(trap, `PRAGMA application_id = ${APP_ID}; CREATE TABLE accounts (x);`)
    for (let i = 0; i < 5; i++) {
      const at = new Date(2026, 11, 7, 14, 30, 5 + i)
      expect(() => importBackup({ livePath, backupPath: trap, backupsDir, now: at })).toThrow(/não foram alterados/)
      expect(preFiles()).toContain(`pre-importacao-20261207-14300${5 + i}.db`)
      expect(preFiles()).toHaveLength(PRE_IMPORT_KEEP)
    }
    expect(allTransactions(open(livePath))).toHaveLength(3)
  })

  test('relógio que voltou no mesmo dia: a cópia desta importação nunca é apagada, e conta entre as mantidas', () => {
    const db = open(livePath)
    for (let h = 11; h <= 17; h++) exportBackup(db, join(backupsDir, `pre-importacao-20261207-${h}0000.db`))
    exportBackup(db, file)
    db.close()
    const early = new Date(2026, 11, 7, 10, 0, 0) // antes de todas as que já estão lá
    const { safetyCopy } = importBackup({ livePath, backupPath: file, backupsDir, now: early })
    expect(safetyCopy).toBe(join(backupsDir, 'pre-importacao-20261207-100000.db'))
    expect(existsSync(safetyCopy)).toBe(true)
    expect(preFiles()).toHaveLength(PRE_IMPORT_KEEP)
    expect(preFiles()).not.toContain('pre-importacao-20261207-110000.db') // a mais velha das outras saiu no lugar dela
  })

  test('o arquivo importado nunca é apagado pela rotação, mesmo sendo uma cópia antiga de antes de importar', () => {
    const db = open(livePath)
    for (let d = 1; d <= 9; d++) exportBackup(db, join(backupsDir, preName(d)))
    db.close()
    const source = join(backupsDir, preName(1)) // a mais antiga: a primeira a sair
    importBackup({ livePath, backupPath: source, backupsDir, now })
    expect(existsSync(source)).toBe(true)
    expect(preFiles()).not.toContain(preName(2))
  })
})

describe('todas as cópias guardadas', () => {
  test('lista automáticas e as de antes de importar, restaurar e atualizar, da mais nova para a mais antiga', () => {
    const db = open(livePath)
    runAutoBackup(db, backupsDir, new Date(2026, 11, 6, 8))
    utimesSync(join(backupsDir, 'auto-2026-12-06.db'), new Date(2026, 11, 6, 8, 5), new Date(2026, 11, 6, 8, 5))
    exportBackup(db, join(backupsDir, 'pre-importacao-20261207-093000.db'))
    exportBackup(db, join(dir, 'anterior-20261207-101500.db'))
    exportBackup(db, join(dir, 'corrompido-20261205-120000.db')) // guardado de lado, mas abre: é cópia
    writeFileSync(join(dir, 'corrompido-20261207-110000.db'), 'isto não é um banco') // não abre: fica de fora
    exportBackup(db, join(backupsDir, 'pre-migracao-v1.db'))
    utimesSync(join(backupsDir, 'pre-migracao-v1.db'), new Date(2026, 11, 4, 7), new Date(2026, 11, 4, 7))
    const list = listKeptCopies(dir, backupsDir, now)
    expect(list.map((c) => [c.kind, c.at])).toEqual([
      ['anterior', '2026-12-07T10:15:00'],
      ['pre-importacao', '2026-12-07T09:30:00'],
      ['auto', '2026-12-06T08:05:00'],
      ['anterior', '2026-12-05T12:00:00'],
      ['pre-migracao', '2026-12-04T07:00:00']
    ])
    expect(list.every((c) => c.check.ok)).toBe(true)
  })
  test('qualquer tipo de cópia com data depois de hoje vai para o fim, marcada, e nunca é sugerida', () => {
    const db = open(livePath)
    runAutoBackup(db, backupsDir, new Date(2026, 11, 6, 8))
    exportBackup(db, join(backupsDir, 'pre-importacao-20300101-120000.db'))
    exportBackup(db, join(dir, 'anterior-20291231-235959.db'))
    exportBackup(db, join(backupsDir, 'pre-migracao-v1.db'))
    utimesSync(join(backupsDir, 'pre-migracao-v1.db'), new Date(2031, 0, 1), new Date(2031, 0, 1))
    const list = listKeptCopies(dir, backupsDir, now)
    expect(list[0]).toMatchObject({ kind: 'auto', date: '2026-12-06' })
    expect(list[0].future).toBeUndefined()
    expect(list.slice(1).map((c) => [c.kind, c.future])).toEqual([
      ['pre-migracao', true],
      ['pre-importacao', true],
      ['anterior', true]
    ])
    expect(bestCopy(list)?.kind).toBe('auto')
  })
  test('cópia pre-migracao com o nome novo é listada como "Antes de uma atualização"', () => {
    const db = open(livePath)
    exportBackup(db, join(backupsDir, 'pre-migracao-v1-20261208-101010.db'))
    utimesSync(join(backupsDir, 'pre-migracao-v1-20261208-101010.db'), new Date(2026, 11, 6, 7), new Date(2026, 11, 6, 7))
    const list = listKeptCopies(dir, backupsDir, now)
    expect(list.map((c) => [c.kind, c.at])).toEqual([['pre-migracao', '2026-12-06T07:00:00']])
    expect(COPY_KIND_TEXT[list[0].kind]).toBe('Antes de uma atualização')
    expect(countKeptCopies(dir, backupsDir)).toBe(1)
  })
  test('contar as outras cópias só olha os nomes, sem abrir nenhuma', () => {
    const db = open(livePath)
    runAutoBackup(db, backupsDir, new Date(2026, 11, 6, 8))
    exportBackup(db, join(backupsDir, 'pre-importacao-20261207-093000.db'))
    exportBackup(db, join(backupsDir, 'pre-migracao-v1.db'))
    exportBackup(db, join(dir, 'anterior-20261207-101500.db'))
    writeFileSync(join(dir, 'corrompido-20261207-110000.db'), 'isto não é um banco')
    writeFileSync(join(dir, 'anterior-20261207-101500.db-wal'), 'anexo não conta')
    expect(countKeptCopies(dir, backupsDir)).toBe(4)
  })
  test('a "mais recente" é a mais nova com dados, de qualquer tipo; vazia não é sugerida', () => {
    const db = open(livePath)
    runAutoBackup(db, backupsDir, new Date(2026, 11, 6, 8))
    emptyGraoFile(join(backupsDir, 'auto-2026-12-07.db'))
    exportBackup(db, join(backupsDir, 'pre-importacao-20261206-120000.db'))
    const list = listKeptCopies(dir, backupsDir, now)
    expect(list[0].date).toBe('2026-12-07') // a vazia continua na lista
    expect(bestCopy(list)?.kind).toBe('pre-importacao')
  })
})

describe('anexos do SQLite', () => {
  test('ao trocar o arquivo, um -wal com dados é guardado de lado; -shm e anexos vazios saem', () => {
    writeFileSync(`${livePath}-wal`, Buffer.alloc(4096, 1))
    writeFileSync(`${livePath}-shm`, Buffer.alloc(4096, 1))
    writeFileSync(`${livePath}-journal`, '')
    clearSideFiles(livePath, now)
    expect(readdirSync(dir).filter((f) => f.startsWith('grao.db-'))).toEqual([])
    expect(readFileSync(join(dir, 'anterior-20261207-143005.db-wal')).length).toBe(4096)
    expect(existsSync(join(dir, 'anterior-20261207-143005.db-shm'))).toBe(false)
  })
  test('nome livre considera também os anexos: um -wal guardado sozinho não é sobrescrito', () => {
    writeFileSync(join(dir, 'anterior-20261207-143005.db-wal'), 'guardado')
    expect(freePath(dir, 'anterior-20261207-143005')).toBe(join(dir, 'anterior-20261207-143005-2.db'))
    writeFileSync(join(dir, 'anterior-20261207-143005-2.db-journal'), 'outro')
    expect(freePath(dir, 'anterior-20261207-143005')).toBe(join(dir, 'anterior-20261207-143005-3.db'))
  })
  test('na mesma operação, o -wal guardado antes não é sobrescrito ao guardar o banco de lado', () => {
    // Primeiro a troca guarda o -wal antigo; depois o banco (com outro -wal) vai para o lado, mesmo segundo.
    writeFileSync(`${livePath}-wal`, Buffer.alloc(4096, 1))
    clearSideFiles(livePath, now)
    writeFileSync(`${livePath}-wal`, Buffer.alloc(2048, 2))
    const aside = setAside(livePath, now, 'anterior')!
    expect(aside).toBe(join(dir, 'anterior-20261207-143005-2.db'))
    expect(readFileSync(join(dir, 'anterior-20261207-143005.db-wal')).length).toBe(4096)
    expect(readFileSync(`${aside}-wal`).length).toBe(2048)
  })
  test('guardar de lado sem o banco (sumiu) leva os anexos órfãos junto, sem apagar nada', () => {
    rmSync(livePath)
    writeFileSync(`${livePath}-wal`, Buffer.alloc(4096, 2))
    expect(setAside(livePath, now, 'corrompido')).toBe(join(dir, 'corrompido-20261207-143005.db'))
    expect(readFileSync(join(dir, 'corrompido-20261207-143005.db-wal')).length).toBe(4096)
    expect(existsSync(`${livePath}-wal`)).toBe(false)
  })
})
