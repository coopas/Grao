import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Falhas injetadas na troca do arquivo: a renomeação do arquivo novo para o lugar do banco vivo
// falha (`fail`), ou dá certo mas deixa um arquivo que não abre (`corrupt`).
const inject = vi.hoisted(() => ({ target: '', fail: 0, corrupt: 0 }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  const renameSync: typeof fs.renameSync = (from, to) => {
    const hit = resolve(String(to)) === inject.target
    if (hit && inject.fail > 0) {
      inject.fail--
      throw Object.assign(new Error('EIO: falha de disco'), { code: 'EIO' })
    }
    fs.renameSync(from, to)
    if (hit && inject.corrupt > 0) {
      inject.corrupt--
      fs.writeFileSync(to, 'estragado depois de trocar')
    }
  }
  return { ...fs, default: { ...fs, renameSync }, renameSync }
})

import { allTransactions, removeTransaction } from '../../../src/main/repo/transactions'
import { exportBackup } from '../../../src/main/backup/export'
import { DataAtRiskError, importBackup, ReplaceUndoneError } from '../../../src/main/backup/import'
import { recoverFromBackup } from '../../../src/main/backup/recover'
import { createDataHost } from '../../../src/main/data-host'
import { buildBackupHandlers, type BackupUi } from '../../../src/main/ipc'
import { makeSandbox, seedGraoFile } from './helpers'

let box: ReturnType<typeof makeSandbox>
let live: string
let file: string
const now = new Date(2026, 11, 7, 9, 0, 0)
const SAFETY = 'pre-importacao-20261207-090000.db'

beforeEach(() => {
  box = makeSandbox()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  live = join(box.dir, 'grao.db')
  seedGraoFile(live)
  file = join(box.dir, 'backup.grao')
  const db = box.open(live)
  exportBackup(db, file)
  removeTransaction(db, allTransactions(db)[0].id) // estado atual: 2 lançamentos
  db.close()
  inject.target = resolve(live)
})
afterEach(() => {
  inject.fail = 0
  inject.corrupt = 0
  box.cleanup()
  vi.restoreAllMocks()
})

const run = () => importBackup({ livePath: live, backupPath: file, backupsDir: box.backupsDir, now })
/** Lançamentos de um arquivo, com a conexão fechada logo depois (a troca precisa do arquivo livre). */
const count = (path: string) => {
  const db = box.open(path)
  const n = allTransactions(db).length
  db.close()
  return n
}

test('falha ao pôr o arquivo novo no lugar: os dados atuais voltam e a mensagem diz isso', () => {
  inject.fail = 1
  expect(run).toThrow(ReplaceUndoneError)
  expect(count(live)).toBe(2)
  // Sem a falha, a mesma importação funciona e traz o lançamento excluído de volta.
  run()
  expect(count(live)).toBe(3)
})

test('a mensagem da troca desfeita diz que os dados voltaram e onde está a cópia', () => {
  inject.fail = 1
  try {
    run()
    throw new Error('não falhou')
  } catch (e) {
    expect(e).toBeInstanceOf(ReplaceUndoneError)
    expect((e as Error).message).toMatch(/voltou os seus dados ao estado anterior/)
    expect((e as Error).message).toContain(join(box.backupsDir, SAFETY))
  }
  expect(count(live)).toBe(2)
  expect(readdirSync(box.dir).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
  expect(readdirSync(box.backupsDir)).toEqual([SAFETY])
})

test('o arquivo trocado não abre (verificação depois da troca): a cópia de segurança volta', () => {
  inject.corrupt = 1
  expect(run).toThrow(ReplaceUndoneError)
  expect(count(live)).toBe(2)
})

test('nem a cópia de segurança consegue voltar: erro próprio, que diz onde ela está', () => {
  inject.fail = 2 // a troca e a volta
  let error: unknown
  try {
    run()
  } catch (e) {
    error = e
  }
  expect(error).toBeInstanceOf(DataAtRiskError)
  expect((error as Error).message).toContain(join(box.backupsDir, SAFETY))
  expect((error as Error).message).not.toMatch(/Nada foi alterado/)
  // A cópia citada existe e tem o estado de antes.
  expect(count(join(box.backupsDir, SAFETY))).toBe(2)
})

test('recuperação: a cópia não entra e o arquivo guardado de lado não volta: erro próprio, que diz onde ele está', () => {
  const auto = join(box.backupsDir, 'auto-2026-12-06.db')
  exportBackup(box.open(file), auto)
  writeFileSync(live, 'isto não é um banco')
  inject.fail = 2 // a cópia no lugar e a volta do arquivo guardado
  let error: unknown
  try {
    recoverFromBackup({ livePath: live, backupPath: auto, now, prefix: 'corrompido' })
  } catch (e) {
    error = e
  }
  expect(error).toBeInstanceOf(DataAtRiskError)
  const aside = join(box.dir, 'corrompido-20261207-090000.db')
  expect((error as Error).message).toContain(aside)
  expect(readFileSync(aside, 'utf8')).toBe('isto não é um banco')
})

test('recuperação: a cópia não entra, mas o arquivo volta para o lugar: troca desfeita', () => {
  const auto = join(box.backupsDir, 'auto-2026-12-06.db')
  exportBackup(box.open(file), auto)
  writeFileSync(live, 'isto não é um banco')
  inject.fail = 1
  expect(() => recoverFromBackup({ livePath: live, backupPath: auto, now, prefix: 'corrompido' })).toThrow(/ficou como estava/)
  expect(readFileSync(live, 'utf8')).toBe('isto não é um banco')
})

test('canal de importação: a mensagem de dados em risco chega à pessoa (não a genérica "Nada foi alterado")', async () => {
  const host = createDataHost(box.dir, () => now)
  host.start()
  const ui = { chooseSavePath: vi.fn(), chooseBackupFile: vi.fn(async () => file), openFolder: vi.fn(), reload: vi.fn() }
  const h = buildBackupHandlers(host, ui as unknown as BackupUi, () => now)
  try {
    await h['grao:backup.pick']()
    inject.fail = 2
    const r = (await h['grao:backup.import'](file)) as { ok: boolean; error: string; codes: string[] }
    expect(r).toMatchObject({ ok: false, codes: ['dados-em-risco'] })
    expect(r.error).toContain(SAFETY)
    expect(r.error).not.toMatch(/Nada foi alterado/)
  } finally {
    host.close()
  }
})
