import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Falha injetada no meio da troca: a renomeação do arquivo novo para o lugar do banco vivo.
const failRenameTo = vi.hoisted(() => ({ target: '', times: 0 }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  const renameSync: typeof fs.renameSync = (from, to) => {
    if (failRenameTo.times > 0 && resolve(String(to)) === failRenameTo.target) {
      failRenameTo.times--
      throw Object.assign(new Error('EIO: falha de disco'), { code: 'EIO' })
    }
    return fs.renameSync(from, to)
  }
  return { ...fs, default: { ...fs, renameSync }, renameSync }
})

import { allTransactions, removeTransaction } from '../../../src/main/repo/transactions'
import { exportBackup } from '../../../src/main/backup/export'
import { importBackup } from '../../../src/main/backup/import'
import { makeSandbox, seedGraoFile } from './helpers'

let box: ReturnType<typeof makeSandbox>
const now = new Date(2026, 11, 7, 9, 0, 0)

beforeEach(() => { box = makeSandbox() })
afterEach(() => { failRenameTo.times = 0; box.cleanup() })

test('falha ao pôr o arquivo novo no lugar: os dados atuais continuam e o erro sobe', () => {
  const live = join(box.dir, 'grao.db')
  seedGraoFile(live)
  const file = join(box.dir, 'backup.grao')
  const db = box.open(live)
  exportBackup(db, file)
  removeTransaction(db, allTransactions(db)[0].id) // estado atual: 2 lançamentos
  db.close()

  failRenameTo.target = resolve(live)
  failRenameTo.times = 1
  expect(() => importBackup({ livePath: live, backupPath: file, backupsDir: box.backupsDir, now })).toThrow(/EIO/)
  expect(allTransactions(box.open(live))).toHaveLength(2)
  expect(readdirSync(box.dir).filter((f) => f.startsWith('.grao-temp'))).toEqual([])
  expect(readdirSync(box.backupsDir)).toEqual(['pre-importacao-20261207-090000.db'])
})
