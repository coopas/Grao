import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

// Falhas injetadas na troca do arquivo: a renomeação do arquivo novo para o lugar do banco vivo
// falha (`fail`), ou dá certo mas deixa um arquivo que não abre (`corrupt`). `plan` dá a sequência
// exata, uma ação por renomeação para o banco vivo; sem plano valem os contadores.
// `full`: pasta em que mandar um arquivo para o disco (`fsync`) falha como disco cheio. `events`: ordem dos
// `fsync` e das renomeações, para conferir que nada entra no lugar antes de estar no disco.
const inject = vi.hoisted(() => ({
  target: '', fail: 0, corrupt: 0, plan: [] as ('fail' | 'corrupt' | 'ok')[], full: '', events: [] as string[], fds: new Map<number, string>()
}))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  const renameSync: typeof fs.renameSync = (from, to) => {
    const hit = resolve(String(to)) === inject.target
    let action: 'fail' | 'corrupt' | 'ok' = 'ok'
    if (hit && inject.plan.length) action = inject.plan.shift()!
    else if (hit && inject.fail > 0) (inject.fail--, (action = 'fail'))
    else if (hit && inject.corrupt > 0) (inject.corrupt--, (action = 'corrupt'))
    if (action === 'fail') throw Object.assign(new Error('EIO: falha de disco'), { code: 'EIO' })
    fs.renameSync(from, to)
    inject.events.push('rename ' + resolve(String(from)) + ' -> ' + resolve(String(to)))
    if (action === 'corrupt') fs.writeFileSync(to, 'estragado depois de trocar')
  }
  const openSync = ((path: string, flags?: string, mode?: number) => {
    const fd = fs.openSync(path, flags ?? 'r', mode)
    inject.fds.set(fd, resolve(String(path)))
    return fd
  }) as typeof fs.openSync
  const fsyncSync: typeof fs.fsyncSync = (fd) => {
    const path = inject.fds.get(fd) ?? ''
    if (inject.full && dirname(path) === inject.full) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
    fs.fsyncSync(fd)
    inject.events.push('fsync ' + path)
  }
  const mocked = { renameSync, openSync, fsyncSync }
  return { ...fs, default: { ...fs, ...mocked }, ...mocked }
})

import { allTransactions, removeTransaction } from '../../../src/main/repo/transactions'
import { exportBackup } from '../../../src/main/backup/export'
import { DataAtRiskError, importBackup, ReplaceUndoneError } from '../../../src/main/backup/import'
import { ExpectedError } from '../../../src/main/repo/errors'
import { recoverFromBackup } from '../../../src/main/backup/recover'
import { createDataHost } from '../../../src/main/data-host'
import { buildBackupHandlers, type BackupUi } from '../../../src/main/ipc'
import { bestCopy } from '../../../src/shared/backup'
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
  inject.plan = []
  inject.full = ''
  inject.events = []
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

test('a cópia de antes de importar sai estragada: nada é trocado e nenhuma cópia antiga é apagada', () => {
  const db = box.open(live)
  const old = Array.from({ length: 9 }, (_, d) => `pre-importacao-202611${String(d + 1).padStart(2, '0')}-080000.db`)
  for (const name of old) exportBackup(db, join(box.backupsDir, name))
  db.close()
  inject.target = resolve(join(box.backupsDir, SAFETY))
  inject.corrupt = 1
  expect(run).toThrow(/cópia de segurança/)
  expect(count(live)).toBe(2)
  expect(readdirSync(box.backupsDir)).toEqual(expect.arrayContaining(old))
  expect(readdirSync(box.dir).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
  // Com a cópia boa, a mesma importação passa e só então a rotação tira as mais antigas.
  run()
  expect(count(live)).toBe(3)
  expect(readdirSync(box.backupsDir).filter((f) => f.startsWith('pre-importacao-'))).toHaveLength(7)
})

test('disco cheio ao preparar o backup (antes da troca): erro esperado que diz que os dados atuais não mudaram', () => {
  inject.full = resolve(box.dir) // o temporário preparado fica ao lado do banco
  let error: unknown
  try {
    run()
  } catch (e) {
    error = e
  }
  expect(error).toBeInstanceOf(ExpectedError)
  expect((error as Error).message).toMatch(/Os seus dados atuais não foram alterados/)
  expect((error as Error).message).not.toMatch(/troca/)
  expect(count(live)).toBe(2)
  expect(readdirSync(box.dir).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
})

test('disco cheio ao guardar a cópia de segurança: erro esperado, nada trocado', () => {
  inject.full = resolve(box.backupsDir)
  expect(run).toThrow(/Os seus dados atuais não foram alterados/)
  expect(count(live)).toBe(2)
  expect(readdirSync(box.backupsDir).filter((f) => f.startsWith('pre-importacao-'))).toEqual([])
})

test('a cópia de segurança e o arquivo preparado vão para o disco antes de receberem o nome final', () => {
  run()
  /** O arquivo que foi renomeado para `dest` foi mandado para o disco antes da renomeação. */
  const syncedBeforeRename = (dest: string) => {
    const at = inject.events.findIndex((e) => e.startsWith('rename ') && e.endsWith(' -> ' + dest))
    expect(at).toBeGreaterThanOrEqual(0)
    const from = inject.events[at].slice('rename '.length, inject.events[at].indexOf(' -> '))
    const synced = inject.events.indexOf('fsync ' + from)
    expect(synced).toBeGreaterThanOrEqual(0)
    expect(synced).toBeLessThan(at)
  }
  syncedBeforeRename(resolve(join(box.backupsDir, SAFETY)))
  syncedBeforeRename(resolve(live))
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

test('troca feita, verificação falha e a cópia de segurança não volta: a recuperação diz o que houve e aponta a cópia de logo antes', async () => {
  const host = createDataHost(box.dir, () => now)
  host.start() // abertura do dia: cópia automática (com os 2 lançamentos)
  const auto = join(box.backupsDir, 'auto-2026-12-07.db')
  utimesSync(auto, new Date(2026, 11, 7, 8, 0), new Date(2026, 11, 7, 8, 0)) // aberta às 8h; a importação é às 9h
  const ui = { chooseSavePath: vi.fn(), chooseBackupFile: vi.fn(async () => file), openFolder: vi.fn(), reload: vi.fn() }
  const h = buildBackupHandlers(host, ui as unknown as BackupUi, () => now)
  try {
    await h['grao:backup.pick']()
    inject.plan = ['corrupt', 'fail'] // a troca dá certo mas o arquivo não abre; a volta da cópia falha
    const r = (await h['grao:backup.import'](file)) as { ok: boolean; error: string; codes: string[] }
    expect(r).toMatchObject({ ok: false, codes: ['dados-em-risco'] })
    expect(readFileSync(live, 'utf8')).toBe('estragado depois de trocar') // o arquivo vivo ficou estragado
    expect(ui.reload).toHaveBeenCalled() // a janela vai para a recuperação...
    const status = host.status()! // ...e a recuperação carrega o aviso, que sobrevive à recarga
    expect(status.reason).toBe('corrompido')
    expect(status.detail).toMatch(/não terminou/)
    expect(status.detail).toMatch(/de logo antes da falha/)
    const safety = join(box.backupsDir, SAFETY)
    expect(status.atRiskCopy).toBe(safety)
    expect(status.copies[0]).toMatchObject({ path: safety, kind: 'pre-importacao', check: { ok: true, info: { transactions: 2 } } })
    expect(bestCopy(status.copies)?.path).toBe(safety)
    expect(status.copies.map((c) => c.kind)).toEqual(['pre-importacao', 'auto'])
    // Restaurar a cópia de logo antes traz o estado de antes da importação.
    expect(await h['grao:recovery.restore'](safety)).toEqual({ ok: true, value: undefined })
    expect(host.status()).toBeNull()
    expect(allTransactions(host.db())).toHaveLength(2)
  } finally {
    host.close()
  }
})
