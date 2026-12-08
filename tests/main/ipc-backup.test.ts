import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { buildBackupHandlers, buildHandlers, type BackupUi } from '../../src/main/ipc'
import { createDataHost, type DataHost } from '../../src/main/data-host'
import { allTransactions } from '../../src/main/repo/transactions'
import { emptyGraoFile, hash, makeSandbox, newerSql, rawSqlite, seedGraoFile } from './backup/helpers'

let box: ReturnType<typeof makeSandbox>
let host: DataHost
let h: Record<string, (...a: unknown[]) => unknown>
let ui: { [K in keyof BackupUi]: ReturnType<typeof vi.fn> }
let nextSave: string | null
let nextOpen: string | null
/** Pasta dos dados do app; os arquivos exportados vão para fora dela (`out`). */
let data: string
let out: string
const now = new Date(2026, 11, 7, 10, 20, 30)
const call = async (ch: string, ...a: unknown[]): Promise<any> => h[ch](...a)

function boot(): void {
  host = createDataHost(data, () => now)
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
  out = box.dir
  data = join(box.dir, 'dados')
  mkdirSync(data)
  seedGraoFile(join(data, 'grao.db'))
  startedOnce()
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

/** Uma abertura anterior, que deixa a cópia automática do dia (banco com dados). */
function startedOnce(): void {
  const h0 = createDataHost(data, () => now)
  h0.start()
  h0.close()
}

const live = () => join(data, 'grao.db')
const backups = () => join(data, 'backups')
const txCount = () => allTransactions(host.db()).length

describe('exportar', () => {
  test('cancelar o diálogo devolve null', async () => {
    expect(await call('grao:backup.export')).toBeNull()
    expect(ui.chooseSavePath).toHaveBeenCalledWith('backup', 'grao-backup-2026-12-07.grao')
  })
  test('grava o backup no caminho escolhido, mesmo substituindo um arquivo que já existia', async () => {
    nextSave = join(out, 'meu.grao')
    writeFileSync(nextSave, 'versão antiga')
    expect(await call('grao:backup.export')).toEqual({ ok: true, value: { path: nextSave } })
    expect(allTransactions(box.open(nextSave))).toHaveLength(3)
    expect(readdirSync(out).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
  })
  test('nunca grava por cima do banco vivo', async () => {
    const before = hash(live())
    nextSave = live()
    expect(await call('grao:backup.export')).toMatchObject({ ok: false })
    nextSave = join(data, 'GRAO.DB')
    expect(await call('grao:backup.exportCsv')).toMatchObject({ ok: false })
    expect(hash(live())).toBe(before)
    expect(txCount()).toBe(3)
  })
  test('CSV: diálogo com nome sugerido e arquivo com BOM', async () => {
    nextSave = join(out, 'lancamentos.csv')
    expect(await call('grao:backup.exportCsv')).toEqual({ ok: true, value: { path: nextSave } })
    expect(ui.chooseSavePath).toHaveBeenCalledWith('csv', 'grao-lancamentos-2026-12-07.csv')
    expect(readFileSync(nextSave, 'utf8').startsWith('﻿data;tipo;')).toBe(true)
  })
})

describe('importar', () => {
  async function exported(): Promise<string> {
    nextSave = join(out, 'copia.grao')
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
    expect(readdirSync(join(data, 'backups'))).toContain('pre-importacao-20261207-102030.db')
  })
  test('só aceita o caminho escolhido no diálogo, uma vez', async () => {
    const file = await exported()
    expect(await call('grao:backup.import', file)).toMatchObject({ ok: false, error: expect.stringMatching(/Dados inválidos/) })
    nextOpen = file
    await call('grao:backup.pick')
    for (const bad of [join(out, 'outro.grao'), 5, null, undefined, {}]) {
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
    const txt = join(out, 'foto.grao')
    writeFileSync(txt, Buffer.alloc(4096, 0xff))
    nextOpen = txt
    expect(await call('grao:backup.pick')).toEqual({ path: txt, result: { ok: false, reason: 'ilegivel' } })
    const r = await call('grao:backup.import', txt)
    expect(r).toMatchObject({ ok: false, codes: ['ilegivel'] })
    expect(r.error).toMatch(/não é um backup do Grão/)
    expect(txCount()).toBe(3)
    expect(ui.reload).not.toHaveBeenCalled()
  })
  test('backup com dados ilegíveis: a mensagem diz que os dados em uso continuam abrindo (e abrem)', async () => {
    const file = await exported()
    rawSqlite(file, "PRAGMA ignore_check_constraints = ON; UPDATE transactions SET amount_cents = 'abc' WHERE id = (SELECT MIN(id) FROM transactions);")
    nextOpen = file
    await call('grao:backup.pick')
    const r = await call('grao:backup.import', file)
    expect(r).toMatchObject({ ok: false, codes: ['dados-ilegiveis'] })
    expect(r.error).toBe('Este backup tem dados que o Grão não consegue ler (lançamentos). Os seus dados atuais não foram alterados. Os dados que estão em uso continuam abrindo.')
    expect(txCount()).toBe(3)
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
    expect(list).toEqual([
      { path: join(data, 'backups', 'auto-2026-12-07.db'), date: '2026-12-07', check: { ok: true, info: expect.objectContaining({ transactions: 3 }) } }
    ])
    host.db().run('DELETE FROM transaction_tags')
    host.db().run('DELETE FROM transactions')
    for (const bad of [live(), join(data, 'backups', 'auto-2026-12-06.db'), 'auto-2026-12-07.db', 3]) {
      expect(await call('grao:backup.restoreAuto', bad)).toMatchObject({ ok: false })
    }
    expect(txCount()).toBe(0)
    expect(await call('grao:backup.restoreAuto', list[0].path)).toEqual({ ok: true, value: undefined })
    expect(txCount()).toBe(3)
    expect(ui.reload).toHaveBeenCalled()
  })
  test('pasta dos dados', async () => {
    expect(await call('grao:backup.folder')).toBe(data)
    await call('grao:backup.openFolder')
    expect(ui.openFolder).toHaveBeenCalledWith(data)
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
    expect(status).toMatchObject({ reason: 'corrompido', dataDir: data })
    expect(status.copies).toHaveLength(1)
    await expect(call('grao:accounts.list')).rejects.toThrow(/manutenção/)
    expect(await call('grao:recovery.restore', join(data, 'qualquer.db'))).toMatchObject({ ok: false })
    expect(await call('grao:recovery.restore', status.copies[0].path)).toEqual({ ok: true, value: undefined })
    expect(await call('grao:recovery.status')).toBeNull()
    expect(txCount()).toBe(3)
    expect(ui.reload).toHaveBeenCalled()
    const aside = readdirSync(data).filter((f) => f.startsWith('corrompido-'))
    expect(aside).toEqual(['corrompido-20261207-102030.db'])
    expect(readFileSync(join(data, aside[0]), 'utf8')).toBe('isto não é um banco')
  })
  test('cópia automática estragada: recusa com o motivo, sem recarregar e sem mexer no banco', async () => {
    host.close()
    writeFileSync(live(), 'isto não é um banco')
    const bad = join(data, 'backups', 'auto-2026-12-05.db')
    writeFileSync(bad, 'cópia estragada')
    boot()
    const status = await call('grao:recovery.status')
    expect(status.copies.find((b: any) => b.path === bad).check).toEqual({ ok: false, reason: 'ilegivel' })
    expect(await call('grao:recovery.restore', bad)).toMatchObject({ ok: false, codes: ['ilegivel'] })
    expect(ui.reload).not.toHaveBeenCalled()
    expect(readFileSync(live(), 'utf8')).toBe('isto não é um banco')
    expect(readdirSync(data).filter((f) => f.startsWith('corrompido-'))).toEqual([])
  })
  test('sem cópias: começar do zero guarda o arquivo estragado e abre vazio', async () => {
    host.close()
    writeFileSync(live(), 'isto não é um banco')
    for (const f of readdirSync(join(data, 'backups'))) rmSync(join(data, 'backups', f))
    boot()
    expect(await call('grao:recovery.status')).toMatchObject({ reason: 'corrompido', copies: [] })
    expect(await call('grao:recovery.startFresh')).toEqual({ ok: true, value: undefined })
    expect(await call('grao:recovery.status')).toBeNull()
    expect(txCount()).toBe(0)
    expect(readFileSync(join(data, 'corrompido-20261207-102030.db'), 'utf8')).toBe('isto não é um banco')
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

describe('salvar fora da pasta dos dados', () => {
  test('exportar ou gerar CSV dentro da pasta dos dados (ou de backups) é recusado', async () => {
    const before = readdirSync(backups())
    for (const dest of [join(data, 'meu.grao'), join(backups(), 'meu.grao'), join(backups(), 'auto-2026-12-07.db')]) {
      nextSave = dest
      const r = await call('grao:backup.export')
      expect(r).toMatchObject({ ok: false })
      expect(r.error).toMatch(/Escolha outra pasta/)
    }
    nextSave = join(backups(), 'lancamentos.csv')
    expect(await call('grao:backup.exportCsv')).toMatchObject({ ok: false })
    expect(readdirSync(backups())).toEqual(before)
  })
  test('falha ao gravar no destino não deixa temporário na pasta escolhida e não promete nada sobre os dados', async () => {
    nextSave = join(out, 'ocupado.grao')
    mkdirSync(nextSave) // uma pasta com esse nome: a renomeação final falha
    writeFileSync(join(nextSave, 'dentro.txt'), 'x')
    const r = await call('grao:backup.export')
    expect(r).toMatchObject({ ok: false })
    expect(r.error).toMatch(/Não foi possível salvar o arquivo/)
    expect(readdirSync(out).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
  })
})

describe('recuperação: novos estados', () => {
  test('banco travado: inacessivel; restaurar, importar e começar do zero são recusados; tentar de novo abre depois de liberado', async () => {
    host.close()
    const other = new DatabaseSync(live())
    other.exec(`PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO accounts (name, type) VALUES ('x', 'corrente');`)
    try {
      boot()
      const status = await call('grao:recovery.status')
      expect(status).toMatchObject({ reason: 'inacessivel' })
      expect(await call('grao:recovery.restore', status.copies[0].path)).toMatchObject({ ok: false })
      expect(await call('grao:recovery.startFresh')).toMatchObject({ ok: false })
      expect(() => h['grao:recovery.pick']()).toThrow(/em uso/)
      expect(await call('grao:recovery.retry')).toMatchObject({ reason: 'inacessivel' })
      expect(ui.reload).not.toHaveBeenCalled()
    } finally {
      other.exec('ROLLBACK')
      other.close()
    }
    expect(await call('grao:recovery.retry')).toBeNull()
    expect(ui.reload).toHaveBeenCalled()
    expect(txCount()).toBe(3)
    expect(readdirSync(data).filter((f) => f.startsWith('corrompido-'))).toEqual([])
  })
  test('arquivo sumiu: ausente; restaurar a cópia traz os dados', async () => {
    host.close()
    rmSync(live())
    boot()
    const status = await call('grao:recovery.status')
    expect(status).toMatchObject({ reason: 'ausente' })
    expect(existsSync(live())).toBe(false)
    expect(await call('grao:recovery.restore', status.copies[0].path)).toEqual({ ok: true, value: undefined })
    expect(txCount()).toBe(3)
  })
  test('arquivo sumiu: começar do zero só sem cópia utilizável; com ela, recusado', async () => {
    host.close()
    rmSync(live())
    boot()
    expect(await call('grao:recovery.startFresh')).toMatchObject({ ok: false })
    // Todas as cópias inutilizáveis: agora pode.
    for (const f of readdirSync(backups())) writeFileSync(join(backups(), f), 'estragada')
    expect(await call('grao:recovery.startFresh')).toEqual({ ok: true, value: undefined })
    expect(await call('grao:recovery.status')).toBeNull()
    expect(txCount()).toBe(0)
  })
  test('importar um backup .grao pela tela de recuperação: só o arquivo escolhido, e o banco estragado fica guardado', async () => {
    nextSave = join(out, 'exportado.grao')
    await call('grao:backup.export')
    host.close()
    writeFileSync(live(), 'isto não é um banco')
    boot()
    expect(await call('grao:recovery.import', nextSave)).toMatchObject({ ok: false }) // sem escolher antes
    nextOpen = nextSave
    expect(await call('grao:recovery.pick')).toMatchObject({ path: nextSave, result: { ok: true } })
    expect(await call('grao:recovery.import', nextSave)).toEqual({ ok: true, value: undefined })
    expect(txCount()).toBe(3)
    expect(readFileSync(join(data, 'corrompido-20261207-102030.db'), 'utf8')).toBe('isto não é um banco')
  })
  test('banco de versão mais nova: status com newerVersion; restaurar guarda o arquivo como anterior-*', async () => {
    host.close()
    rmSync(live())
    rawSqlite(live(), newerSql)
    boot()
    const status = await call('grao:recovery.status')
    expect(status).toMatchObject({ reason: 'migracao', newerVersion: true })
    expect(await call('grao:recovery.restore', status.copies[0].path)).toEqual({ ok: true, value: undefined })
    expect(readdirSync(data).filter((f) => f.startsWith('anterior-'))).toEqual(['anterior-20261207-102030.db'])
  })
})

describe('recuperação: rodada 2', () => {
  test('"tentar de novo" só vale na recuperação: com o banco aberto é recusado e nada recarrega', async () => {
    await expect(call('grao:recovery.retry')).rejects.toThrow(/já estão abertos/)
    expect(ui.reload).not.toHaveBeenCalled()
    expect(txCount()).toBe(3)
  })
  test('arquivo travado: importar e restaurar pela aba Backup também são recusados', async () => {
    nextSave = join(out, 'exportado.grao')
    await call('grao:backup.export')
    host.close()
    const other = new DatabaseSync(live())
    other.exec(`PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO accounts (name, type) VALUES ('x', 'corrente');`)
    try {
      boot()
      expect(await call('grao:recovery.status')).toMatchObject({ reason: 'inacessivel' })
      nextOpen = nextSave
      await call('grao:backup.pick')
      expect(await call('grao:backup.import', nextSave)).toMatchObject({ ok: false, error: expect.stringMatching(/em uso/) })
      const auto = join(backups(), 'auto-2026-12-07.db')
      expect(await call('grao:backup.restoreAuto', auto)).toMatchObject({ ok: false, error: expect.stringMatching(/em uso/) })
      // As cópias aparecem na recuperação, só para consulta.
      expect((await call('grao:recovery.status')).copies.map((c: any) => c.path)).toContain(auto)
    } finally {
      other.exec('ROLLBACK')
      other.close()
    }
    expect(readdirSync(data).filter((f) => /^(corrompido|anterior)-/.test(f))).toEqual([])
  })
  test('restaurar aceita qualquer cópia da lista, inclusive a de antes de uma importação', async () => {
    nextSave = join(out, 'vazio.grao')
    host.db().run('DELETE FROM transaction_tags')
    host.db().run('DELETE FROM transactions')
    await call('grao:backup.export') // um backup sem lançamentos
    nextOpen = nextSave
    await call('grao:backup.pick')
    expect(await call('grao:backup.import', nextSave)).toMatchObject({ ok: true }) // guarda pre-importacao (0 lanç.)
    host.close()
    writeFileSync(live(), 'isto não é um banco')
    boot()
    const status = await call('grao:recovery.status')
    const pre = status.copies.find((c: any) => c.kind === 'pre-importacao')
    expect(pre).toBeDefined()
    expect(await call('grao:recovery.restore', pre.path)).toEqual({ ok: true, value: undefined })
    expect(await call('grao:recovery.status')).toBeNull()
  })
  test('só cópias vazias: começar do zero vale; com uma cópia com dados, não', async () => {
    host.close()
    writeFileSync(live(), 'isto não é um banco')
    boot()
    expect(await call('grao:recovery.startFresh')).toMatchObject({ ok: false }) // a automática tem dados
    host.close()
    for (const f of readdirSync(backups())) rmSync(join(backups(), f))
    emptyGraoFile(join(backups(), 'auto-2026-12-06.db'))
    boot()
    const status = await call('grao:recovery.status')
    expect(status.copies).toHaveLength(1)
    expect(await call('grao:recovery.startFresh')).toEqual({ ok: true, value: undefined })
  })
  test('arquivo sumiu com um -wal órfão: restaurar guarda o -wal de lado em vez de apagar', async () => {
    host.close()
    rmSync(live())
    writeFileSync(`${live()}-wal`, Buffer.alloc(4096, 3))
    boot()
    const status = await call('grao:recovery.status')
    expect(status.reason).toBe('ausente')
    expect(await call('grao:recovery.restore', status.copies[0].path)).toEqual({ ok: true, value: undefined })
    const kept = readdirSync(data).filter((f) => f.endsWith('.db-wal') && f !== 'grao.db-wal')
    expect(kept).toEqual(['anterior-20261207-102030.db-wal'])
    expect(readFileSync(join(data, kept[0])).length).toBe(4096)
  })
  test('começar do zero com o arquivo sumido e um -wal órfão: o -wal é guardado de lado', async () => {
    host.close()
    rmSync(live())
    for (const f of readdirSync(backups())) rmSync(join(backups(), f))
    writeFileSync(join(data, 'corrompido-20261201-080000.db'), 'x') // algo guardado: não é primeira abertura
    writeFileSync(`${live()}-wal`, Buffer.alloc(4096, 4))
    boot()
    expect(await call('grao:recovery.status')).toMatchObject({ reason: 'ausente' })
    expect(await call('grao:recovery.startFresh')).toEqual({ ok: true, value: undefined })
    expect(readFileSync(join(data, 'corrompido-20261207-102030.db-wal')).length).toBe(4096)
  })
})
