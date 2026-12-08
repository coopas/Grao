import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { CopyKind, KeptCopy } from '@shared/backup'
import { todayLocal } from '@shared/dates'
import { listAutoBackups } from './auto'
import { inspectBackup } from './import'

// Todas as cópias que o Grão guarda, para a tela de recuperação: a cópia de "logo antes" de uma
// troca que deu errado pode ser a única com as mudanças do dia, e precisa aparecer junto das
// automáticas.

const pad = (n: number) => String(n).padStart(2, '0')

/** `AAAA-MM-DDTHH:MM:SS` local da hora de modificação do arquivo. */
function mtimeAt(path: string): string {
  const d = statSync(path).mtime
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** `AAAAMMDD-HHMMSS` do nome em `AAAA-MM-DDTHH:MM:SS`. */
const stampAt = (s: string) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}`

const STAMPED: [RegExp, CopyKind][] = [
  [/^pre-importacao-(\d{8}-\d{6})(-\d+)?\.db$/, 'pre-importacao'],
  [/^(?:anterior|corrompido)-(\d{8}-\d{6})(-\d+)?\.db$/, 'anterior']
]
const PRE_MIGRATION = /^pre-migracao-v\d+(-\d{8}-\d{6})?(-\d+)?\.db$/

function list(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/**
 * Cópias guardadas, da mais nova para a mais antiga. Automáticas aparecem mesmo inutilizáveis (com
 * o motivo); as outras só se abrirem como banco do Grão (um arquivo estragado guardado de lado
 * não é cópia de nada).
 */
export function listKeptCopies(dataDir: string, backupsDir: string, now: Date): KeptCopy[] {
  const copies: KeptCopy[] = listAutoBackups(backupsDir, now).map((b) => {
    let at = `${b.date}T00:00:00`
    try {
      const m = mtimeAt(b.path)
      if (m.startsWith(b.date)) at = m // a hora vem do arquivo; a data, do nome
    } catch {
      // sem hora
    }
    return { ...b, kind: 'auto', at }
  })

  const today = todayLocal(now)
  const add = (path: string, kind: CopyKind, at: string) => {
    const check = inspectBackup(path)
    if (!check.ok) return
    const copy: KeptCopy = { path, date: at.slice(0, 10), check, kind, at }
    // Relógio errado quando a cópia foi feita: como nas automáticas, vai para o fim e nunca é sugerida.
    if (copy.date > today) copy.future = true
    copies.push(copy)
  }
  for (const [dir, names] of [[backupsDir, list(backupsDir)], [dataDir, list(dataDir)]] as const) {
    for (const name of names) {
      const path = join(dir, name)
      for (const [re, kind] of STAMPED) {
        const m = re.exec(name)
        if (m) add(path, kind, stampAt(m[1]))
      }
      if (dir === backupsDir && PRE_MIGRATION.test(name)) {
        try {
          add(path, 'pre-migracao', mtimeAt(path))
        } catch {
          // sumiu no meio
        }
      }
    }
  }
  // Mais nova primeiro; as com data no futuro ficam no fim.
  return copies.sort((a, b) => Number(!!a.future) - Number(!!b.future) || b.at.localeCompare(a.at))
}

/**
 * Quantas cópias guardadas além das automáticas, só pelos nomes (sem abrir nenhuma): é o número da
 * aba Backup, que não pode conferir arquivo por arquivo a cada vez que abre.
 */
export function countKeptCopies(dataDir: string, backupsDir: string): number {
  let n = 0
  for (const [dir, names] of [[backupsDir, list(backupsDir)], [dataDir, list(dataDir)]] as const) {
    for (const name of names) {
      if (STAMPED.some(([re]) => re.test(name)) || (dir === backupsDir && PRE_MIGRATION.test(name))) n++
    }
  }
  return n
}
