import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildBackupHandlers, buildHandlers, type BackupUi } from '../../src/main/ipc'
import { createDataHost, type DataHost } from '../../src/main/data-host'
import { allTransactions } from '../../src/main/repo/transactions'
import { hash, makeSandbox, newerSql, rawSqlite, seedGraoFile } from './backup/helpers'

let box: ReturnType<typeof makeSandbox>
let host: DataHost
let h: Record<string, (...a: unknown[]) => unknown>
let ui: { [K in keyof BackupUi]: ReturnType<typeof vi.fn> }
let nextSave: string | null
let nextOpen: string | null
const now = new Date(2026, 11, 7, 10, 20, 30)
const call = async (ch: string, ...a: unknown[]): Promise<any> => h[ch](...a)

function boot(): void {
  host = createDataHost(box.dir, () => now)
  host.start()
  ui = {
    chooseSavePath: vi.fn(async () => nextSave),
    chooseBackupFile: vi.fn(async () => nextOpen),
    openFolder: vi.fn(async () => {}),
    reload: vi.fn()
  }
  h = { ...buildHandlers(() => host.db(), () => now), ...buildBackupHandlers(host, ui as unknown as BackupUi, () => now) }
}

beforeEach(() => {
  box = makeSandbox()
  seedGraoFile(join(box.dir, 'grao.db'))
  nextSave = null
  nextOpen = null
  vi.spyOn(console, 'error').mockImplementation(() => {})
  boot()
})
afterEach(() => {
  host.close()
  box.cleanup()
  vi.restoreAllMocks()
})

const live = () => join(box.dir, 'grao.db')
const txCount = () => allTransactions(host.db()).length

describe('exportar', () => {
  test('cancelar o diálogo devolve null', async () => {
    expect(await call('grao:backup.export')).toBeNull()
    expect(ui.chooseSavePath).toHaveBeenCalledWith('backup', 'grao-backup-2026-12-07.grao')
  })
  test('grava o backup no caminho escolhido, mesmo substituindo um arquivo que já existia', async () => {
    nextSave = join(box.dir, 'meu.grao')
    writeFileSync(nextSave, 'versão antiga')
    expect(await call('grao:backup.export')).toEqual({ ok: true, value: { path: nextSave } })
    expect(allTransactions(box.open(nextSave))).toHaveLength(3)
    expect(readdirSync(box.dir).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
  })
  test('nunca grava por cima do banco vivo', async () => {
    const before = hash(live())
    nextSave = live()
    expect(await call('grao:backup.export')).toMatchObject({ ok: false })
    nextSave = join(box.dir, 'GRAO.DB')
    expect(await call('grao:backup.exportCsv')).toMatchObject({ ok: false })
    expect(hash(live())).toBe(before)
    expect(txCount()).toBe(3)
  })
  test('CSV: diálogo com nome sugerido e arquivo com BOM', async () => {
    nextSave = join(box.dir, 'lancamentos.csv')
    expect(await call('grao:backup.exportCsv')).toEqual({ ok: true, value: { path: nextSave } })
    expect(ui.chooseSavePath).toHaveBeenCalledWith('csv', 'grao-lancamentos-2026-12-07.csv')
    expect(readFileSync(nextSave, 'utf8').startsWith('﻿data;tipo;')).toBe(true)
  })
})

describe('importar', () => {
  async function exported(): Promise<string> {
    nextSave = join(box.dir, 'copia.grao')
    await call('grao:backup.export')
    return nextSave
  }
  test('escolher mostra o resumo; importar troca os dados, reabre e recarrega', async () => {
    const file = await exported()
    host.db().run('DELETE FROM transaction_tags')
    host.db().run('DELETE FROM transactions')
    expect(txCount()).toBe(0)
    nextOpen = file
    const picked = await call('grao:backup.pick')
    expect(picked).toEqual({ path: file, result: { ok: true, info: expect.objectContaining({ transactions: 3, accounts: 1 }) } })
    expect(await call('grao:backup.import', file)).toEqual({ ok: true, value: undefined })
    expect(txCount()).toBe(3)
    expect(ui.reload).toHaveBeenCalled()
    expect(readdirSync(join(box.dir, 'backups'))).toContain('pre-importacao-20261207-102030.db')
  })
  test('só aceita o caminho escolhido no diálogo, uma vez', async () => {
    const file = await exported()
    expect(await call('grao:backup.import', file)).toMatchObject({ ok: false, error: expect.stringMatching(/Dados inválidos/) })
    nextOpen = file
    await call('grao:backup.pick')
    for (const bad of [join(box.dir, 'outro.grao'), 5, null, undefined, {}]) {
      expect(await call('grao:backup.import', bad)).toMatchObject({ ok: false })
    }
    expect(await call('grao:backup.import', file)).toMatchObject({ ok: true })
    expect(await call('grao:backup.import', file)).toMatchObject({ ok: false }) // já usado
  })
  test('cancelar o diálogo de abrir devolve null e esquece a escolha anterior', async () => {
    const file = await exported()
    nextOpen = file
    await call('grao:backup.pick')
    nextOpen = null
    expect(await call('grao:backup.pick')).toBeNull()
    expect(await call('grao:backup.import', file)).toMatchObject({ ok: false })
  })
  test('arquivo recusado: o motivo vem na escolha e na importação', async () => {
    const txt = join(box.dir, 'foto.grao')
    writeFileSync(txt, Buffer.alloc(4096, 0xff))
    nextOpen = txt
    expect(await call('grao:backup.pick')).toEqual({ path: txt, result: { ok: false, reason: 'ilegivel' } })
    const r = await call('grao:backup.import', txt)
    expect(r).toMatchObject({ ok: false, codes: ['ilegivel'] })
    expect(r.error).toMatch(/não é um backup do Grão/)
    expect(txCount()).toBe(3)
    expect(ui.reload).not.toHaveBeenCalled()
  })
  test('escolher o próprio banco vivo é recusado como banco-atual', async () => {
    nextOpen = live()
    expect(await call('grao:backup.pick')).toEqual({ path: live(), result: { ok: false, reason: 'banco-atual' } })
    expect(await call('grao:backup.import', live())).toMatchObject({ ok: false, codes: ['banco-atual'] })
    expect(txCount()).toBe(3)
  })
})

describe('cópias automáticas', () => {
  test('lista e restaura só caminhos da lista', async () => {
    const list = await call('grao:backup.listAuto')
    expect(list).toEqual([{ path: join(box.dir, 'backups', 'auto-2026-12-07.db'), date: '2026-12-07' }])
    host.db().run('DELETE FROM transaction_tags')
    host.db().run('DELETE FROM transactions')
    for (const bad of [live(), join(box.dir, 'backups', 'auto-2026-12-06.db'), 'auto-2026-12-07.db', 3]) {
      expect(await call('grao:backup.restoreAuto', bad)).toMatchObject({ ok: false })
    }
    expect(txCount()).toBe(0)
    expect(await call('grao:backup.restoreAuto', list[0].path)).toEqual({ ok: true, value: undefined })
    expect(txCount()).toBe(3)
    expect(ui.reload).toHaveBeenCalled()
  })
  test('pasta dos dados', async () => {
    expect(await call('grao:backup.folder')).toBe(box.dir)
    await call('grao:backup.openFolder')
    expect(ui.openFolder).toHaveBeenCalledWith(box.dir)
  })
})

describe('manutenção', () => {
  test('durante a troca do arquivo, as chamadas falham com aviso claro em vez de quebrar', async () => {
    // Como o ipcMain.handle: exceção síncrona vira promessa rejeitada.
    const invoke = (ch: string, ...a: unknown[]) => { try { return Promise.resolve(h[ch](...a)) } catch (e) { return Promise.reject(e) } }
    let during: Promise<unknown>[] = []
    host.swap(() => {
      during = [invoke('grao:accounts.list'), invoke('grao:accounts.create', { name: 'x', type: 'corrente', initialBalanceCents: 0 })]
    })
    await expect(during[0]).rejects.toThrow(/manutenção/)
    expect(await during[1]).toMatchObject({ ok: false, codes: ['manutencao'] })
    expect(txCount()).toBe(3) // reabriu
  })
})

describe('recuperação', () => {
  test('com o banco saudável: status nulo e restaurar recusado', async () => {
    expect(await call('grao:recovery.status')).toBeNull()
    const [auto] = await call('grao:backup.listAuto')
    expect(await call('grao:recovery.restore', auto.path)).toMatchObject({ ok: false })
    expect(await call('grao:recovery.startFresh')).toMatchObject({ ok: false })
  })
  test('banco corrompido: restaurar a cópia guarda o arquivo estragado e traz os dados', async () => {
    host.close()
    writeFileSync(live(), 'isto não é um banco')
    boot()
    const status = await call('grao:recovery.status')
    expect(status).toMatchObject({ reason: 'corrompido', dataDir: box.dir })
    expect(status.autoBackups).toHaveLength(1)
    await expect(call('grao:accounts.list')).rejects.toThrow(/manutenção/)
    expect(await call('grao:recovery.restore', join(box.dir, 'qualquer.db'))).toMatchObject({ ok: false })
    expect(await call('grao:recovery.restore', status.autoBackups[0].path)).toEqual({ ok: true, value: undefined })
    expect(await call('grao:recovery.status')).toBeNull()
    expect(txCount()).toBe(3)
    expect(ui.reload).toHaveBeenCalled()
    const aside = readdirSync(box.dir).filter((f) => f.startsWith('corrompido-'))
    expect(aside).toEqual(['corrompido-20261207-102030.db'])
    expect(readFileSync(join(box.dir, aside[0]), 'utf8')).toBe('isto não é um banco')
  })
  test('cópia automática estragada: recusa com o motivo, sem recarregar e sem mexer no banco', async () => {
    host.close()
    writeFileSync(live(), 'isto não é um banco')
    const bad = join(box.dir, 'backups', 'auto-2026-12-08.db')
    writeFileSync(bad, 'cópia estragada')
    boot()
    const status = await call('grao:recovery.status')
    expect(status.autoBackups[0].path).toBe(bad)
    expect(await call('grao:recovery.restore', bad)).toMatchObject({ ok: false, codes: ['ilegivel'] })
    expect(ui.reload).not.toHaveBeenCalled()
    expect(readFileSync(live(), 'utf8')).toBe('isto não é um banco')
    expect(readdirSync(box.dir).filter((f) => f.startsWith('corrompido-'))).toEqual([])
  })
  test('sem cópias: começar do zero guarda o arquivo estragado e abre vazio', async () => {
    host.close()
    writeFileSync(live(), 'isto não é um banco')
    for (const f of readdirSync(join(box.dir, 'backups'))) rmSync(join(box.dir, 'backups', f))
    boot()
    expect(await call('grao:recovery.status')).toMatchObject({ reason: 'corrompido', autoBackups: [] })
    expect(await call('grao:recovery.startFresh')).toEqual({ ok: true, value: undefined })
    expect(await call('grao:recovery.status')).toBeNull()
    expect(txCount()).toBe(0)
    expect(readFileSync(join(box.dir, 'corrompido-20261207-102030.db'), 'utf8')).toBe('isto não é um banco')
    expect(existsSync(live())).toBe(true)
  })
  test('começar do zero não vale para banco de versão mais nova', async () => {
    host.close()
    rmSync(live())
    rawSqlite(live(), newerSql)
    boot()
    expect(await call('grao:recovery.status')).toMatchObject({ reason: 'migracao' })
    expect(await call('grao:recovery.startFresh')).toMatchObject({ ok: false })
    expect(existsSync(live())).toBe(true)
  })
})
