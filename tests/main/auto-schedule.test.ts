import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createDataHost, type DataHost } from '../../src/main/data-host'
import { AUTO_CHECK_MS, startAutoBackupTimer } from '../../src/main/backup/auto'
import { createAccount } from '../../src/main/repo/accounts'
import { makeSandbox } from './backup/helpers'

let box: ReturnType<typeof makeSandbox>
let host: DataHost
let clock: Date
const autos = () => readdirSync(join(box.dir, 'backups')).filter((n) => n.startsWith('auto-')).sort()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  box = makeSandbox()
  clock = new Date(2026, 11, 7, 9, 0)
  host = createDataHost(box.dir, () => clock)
  host.start()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  host.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
  box.cleanup()
})

test('primeiro uso: a abertura pula a cópia do banco vazio; o relógio de hora em hora faz a do dia quando há dados', () => {
  const stop = startAutoBackupTimer(() => host.autoBackup())
  expect(autos()).toEqual([])
  createAccount(host.db(), { name: 'Conta', type: 'corrente', initialBalanceCents: 0 })
  vi.advanceTimersByTime(AUTO_CHECK_MS - 1)
  expect(autos()).toEqual([])
  vi.advanceTimersByTime(1)
  expect(autos()).toEqual(['auto-2026-12-07.db'])
  stop()
})

test('app aberto por dias: uma cópia por dia, sem repetir a do mesmo dia', () => {
  createAccount(host.db(), { name: 'Conta', type: 'corrente', initialBalanceCents: 0 })
  const stop = startAutoBackupTimer(() => host.autoBackup())
  vi.advanceTimersByTime(AUTO_CHECK_MS * 3)
  expect(autos()).toEqual(['auto-2026-12-07.db'])
  clock = new Date(2026, 11, 8, 0, 30)
  vi.advanceTimersByTime(AUTO_CHECK_MS)
  clock = new Date(2026, 11, 9, 0, 30)
  vi.advanceTimersByTime(AUTO_CHECK_MS)
  expect(autos()).toEqual(['auto-2026-12-07.db', 'auto-2026-12-08.db', 'auto-2026-12-09.db'])
  stop()
  clock = new Date(2026, 11, 10, 0, 30)
  vi.advanceTimersByTime(AUTO_CHECK_MS * 2)
  expect(autos()).toHaveLength(3)
})

test('ao sair: faz a do dia se faltar, e não refaz a que existe', () => {
  createAccount(host.db(), { name: 'Conta', type: 'corrente', initialBalanceCents: 0 })
  expect(host.autoBackup()).toBe(join(box.dir, 'backups', 'auto-2026-12-07.db'))
  expect(host.autoBackup()).toBeNull()
  expect(autos()).toEqual(['auto-2026-12-07.db'])
})

test('falha na cópia é registrada e ignorada; sem banco aberto, nada a fazer', () => {
  createAccount(host.db(), { name: 'Conta', type: 'corrente', initialBalanceCents: 0 })
  rmSync(join(box.dir, 'backups'), { recursive: true, force: true })
  writeFileSync(join(box.dir, 'backups'), 'não é pasta')
  expect(host.autoBackup()).toBeNull()
  expect(console.error).toHaveBeenCalled()
  host.close()
  expect(host.autoBackup()).toBeNull()
  expect(existsSync(join(box.dir, 'grao.db'))).toBe(true)
})
