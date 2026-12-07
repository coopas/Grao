import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Db } from '../../../src/main/db/connection'
import { APP_ID, SCHEMA_VERSION } from '../../../src/main/db/migrate'
import { allTransactions, createTransaction, removeTransaction } from '../../../src/main/repo/transactions'
import { exportBackup } from '../../../src/main/backup/export'
import { BackupRefusedError, importBackup, inspectBackup } from '../../../src/main/backup/import'
import { listAutoBackups, runAutoBackup } from '../../../src/main/backup/auto'
import { transactionsCsv } from '../../../src/main/backup/csv'
import { emptyGraoFile, hash, makeSandbox, newerSql, rawSqlite, seedGraoFile } from './helpers'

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

describe('cópias automáticas', () => {
  test('automática: uma por dia, mantém 7', () => {
    const db = open(livePath)
    for (let d = 1; d <= 9; d++) runAutoBackup(db, backupsDir, new Date(2026, 11, d, 10))
    expect(runAutoBackup(db, backupsDir, new Date(2026, 11, 9, 18))).toBeNull()
    expect(listAutoBackups(backupsDir).map(b => b.date)).toEqual(['2026-12-09','2026-12-08','2026-12-07','2026-12-06','2026-12-05','2026-12-04','2026-12-03'])
  })
  test('as cópias pre-importacao e pre-migracao não entram na conta nem são apagadas', () => {
    const db = open(livePath)
    writeFileSync(join(backupsDir, 'pre-importacao-20261201-100000.db'), 'x')
    writeFileSync(join(backupsDir, 'pre-migracao-v1.db'), 'x')
    for (let d = 1; d <= 9; d++) runAutoBackup(db, backupsDir, new Date(2026, 11, d, 10))
    expect(listAutoBackups(backupsDir)).toHaveLength(7)
    expect(readdirSync(backupsDir)).toEqual(expect.arrayContaining(['pre-importacao-20261201-100000.db', 'pre-migracao-v1.db']))
  })
  test('a cópia automática devolve o caminho e tem os dados', () => {
    const db = open(livePath)
    const path = runAutoBackup(db, backupsDir, now)
    expect(path).toBe(join(backupsDir, 'auto-2026-12-07.db'))
    expect(listAutoBackups(backupsDir)).toEqual([{ path, date: '2026-12-07' }])
    expect(allTransactions(open(path!))).toHaveLength(3)
  })
  test('pasta de cópias que não existe: lista vazia, e a cópia cria a pasta', () => {
    const missing = join(dir, 'sem', 'pasta')
    expect(listAutoBackups(missing)).toEqual([])
    expect(runAutoBackup(open(livePath), missing, now)).toBe(join(missing, 'auto-2026-12-07.db'))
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
    expect(csv.startsWith('﻿')).toBe(true)
    const lines = csv.slice(1).split('\r\n')
    expect(lines[0]).toBe('data;tipo;situacao;descricao;categoria;conta;conta_destino;valor;etiquetas;observacao')
    expect(lines[1]).toBe('28/11/2026;despesa;pendente;Feira açaí;Mercado;Conta Corrente;;-1234,56;;')
    expect(csv).toContain('03/12/2026;despesa;pago;"\'=SOMA(A1);""teste""";Mercado;Conta Corrente;;-86,40;casa, mês;"linha 1\nlinha 2"')
    expect(csv).toContain('05/12/2026;receita;pago;Salário de dezembro;Salário;Conta Corrente;;5000,00;;')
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
