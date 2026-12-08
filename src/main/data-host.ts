import { join } from 'node:path'
import type { RecoveryStatus } from '@shared/backup'
import type { Db } from './db/connection'
import { runAutoBackup } from './backup/auto'
import { listKeptCopies } from './backup/kept'
import { BACKUPS_DIR, DB_FILE, startup } from './startup'
import { generateDue } from './repo/recurrences'
import { todayLocal } from '@shared/dates'

/** Pedido que chegou enquanto o arquivo do banco estava fechado para troca (ou não abriu). */
export class MaintenanceError extends Error {
  constructor() {
    super('O Grão está trocando ou recuperando os dados agora (manutenção). Tente de novo em instantes.')
    this.name = 'MaintenanceError'
  }
}

export const UNEXPECTED_DETAIL = 'Algo inesperado impediu o Grão de abrir os seus dados.'

/**
 * Dono da única conexão com o banco vivo. Toda troca de arquivo passa por `swap`: fecha a conexão,
 * faz o trabalho e reabre; no meio, `db()` lança `MaintenanceError`. Se a abertura falhar, guarda
 * o motivo para a tela de recuperação.
 */
export interface DataHost {
  readonly dataDir: string
  readonly livePath: string
  readonly backupsDir: string
  /** A conexão aberta; lança `MaintenanceError` se não houver. */
  db(): Db
  /** `null` com o banco aberto; o motivo, se a abertura falhou, e todas as cópias guardadas. */
  status(): RecoveryStatus | null
  /**
   * Uma troca deixou o arquivo estragado e o banco não reabriu: a tela de recuperação mostra
   * `detail` no lugar do motivo e aponta `copy` (a cópia de logo antes), mesmo depois de recarregar.
   */
  markAtRisk(detail: string, copy: string): void
  /** Abre o banco (na partida do app, e em "Tentar de novo" na recuperação). */
  start(): void
  /**
   * Fecha a conexão, roda `work` e reabre, mesmo se `work` falhar (o erro sobe depois).
   * `allowFresh`: reabre criando um banco vazio se o arquivo não estiver lá ("Começar do zero").
   */
  swap(work: () => void, options?: { allowFresh?: boolean }): void
  /**
   * Cópia automática do dia, se ainda faltar e o banco tiver dados (relógio de hora em hora e
   * saída do app). Falhas são registradas e ignoradas. Devolve o caminho criado, ou `null`.
   */
  autoBackup(): string | null
  /**
   * Cobranças das recorrências até hoje (`generateDue`), só com o banco aberto: nunca durante uma troca nem na
   * recuperação. Falhas são registradas e ignoradas. Devolve quantas linhas criou.
   */
  generate(): number
  close(): void
}

export function createDataHost(dataDir: string, now: () => Date = () => new Date()): DataHost {
  const backupsDir = join(dataDir, BACKUPS_DIR)
  let current: Db | null = null
  let failure: Omit<RecoveryStatus, 'copies'> | null = null
  /** Aviso de uma troca que deixou o arquivo estragado: vale até o banco abrir de novo. */
  let atRisk: { detail: string; copy: string } | null = null

  function open(allowFresh = false): void {
    try {
      const s = startup(dataDir, now(), { allowFresh })
      if (s.ok) {
        current = s.db
        failure = null
        atRisk = null
      } else {
        failure = {
          reason: s.reason, detail: s.detail, dataDir, ...(s.newerVersion ? { newerVersion: true } : {}), ...(s.access ? { access: s.access } : {})
        }
      }
    } catch (e) {
      // Último recurso: a tela de recuperação aparece mesmo com um erro que ninguém previu.
      console.error('abertura: falha inesperada', e)
      failure = { reason: 'erro', detail: UNEXPECTED_DETAIL, dataDir }
    }
  }

  function close(): void {
    const db = current
    current = null
    db?.close()
  }

  return {
    dataDir,
    livePath: join(dataDir, DB_FILE),
    backupsDir,
    db() {
      if (!current) throw new MaintenanceError()
      return current
    },
    status() {
      if (!failure) return null
      const copies = keptCopiesQuiet(dataDir, backupsDir, now())
      return atRisk ? { ...failure, detail: atRisk.detail, atRiskCopy: atRisk.copy, copies } : { ...failure, copies }
    },
    markAtRisk(detail, copy) {
      if (failure) atRisk = { detail, copy }
    },
    start() {
      close()
      open()
    },
    swap(work, options) {
      close()
      try {
        work()
      } finally {
        open(options?.allowFresh === true)
      }
    },
    autoBackup() {
      if (!current) return null
      try {
        return runAutoBackup(current, backupsDir, now())
      } catch (e) {
        console.error('cópia automática:', e)
        return null
      }
    },
    generate() {
      if (!current) return 0
      try {
        return generateDue(current, todayLocal(now()))
      } catch (e) {
        console.error('recorrências:', e)
        return 0
      }
    },
    close
  }
}

function keptCopiesQuiet(dataDir: string, backupsDir: string, now: Date): RecoveryStatus['copies'] {
  try {
    return listKeptCopies(dataDir, backupsDir, now)
  } catch {
    return []
  }
}
