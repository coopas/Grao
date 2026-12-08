import { join } from 'node:path'
import type { RecoveryStatus } from '@shared/backup'
import type { Db } from './db/connection'
import { listAutoBackups } from './backup/auto'
import { BACKUPS_DIR, DB_FILE, startup } from './startup'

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
  /** `null` com o banco aberto; o motivo, se a abertura falhou. */
  status(): RecoveryStatus | null
  /** Abre o banco (na partida do app, e em "Tentar de novo" na recuperação). */
  start(): void
  /**
   * Fecha a conexão, roda `work` e reabre, mesmo se `work` falhar (o erro sobe depois).
   * `allowFresh`: reabre criando um banco vazio se o arquivo não estiver lá ("Começar do zero").
   */
  swap(work: () => void, options?: { allowFresh?: boolean }): void
  close(): void
}

export function createDataHost(dataDir: string, now: () => Date = () => new Date()): DataHost {
  const backupsDir = join(dataDir, BACKUPS_DIR)
  let current: Db | null = null
  let failure: RecoveryStatus | null = null

  function open(allowFresh = false): void {
    try {
      const s = startup(dataDir, now(), { allowFresh })
      if (s.ok) {
        current = s.db
        failure = null
      } else {
        failure = { reason: s.reason, detail: s.detail, autoBackups: s.autoBackups, dataDir, ...(s.newerVersion ? { newerVersion: true } : {}) }
      }
    } catch (e) {
      // Último recurso: a tela de recuperação aparece mesmo com um erro que ninguém previu.
      console.error('abertura: falha inesperada', e)
      let autoBackups: RecoveryStatus['autoBackups'] = []
      try {
        autoBackups = listAutoBackups(backupsDir, now())
      } catch {
        // sem lista
      }
      failure = { reason: 'erro', detail: UNEXPECTED_DETAIL, autoBackups, dataDir }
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
    status: () => (failure ? { ...failure, autoBackups: listAutoBackupsQuiet(backupsDir, now()) } : null),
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
    close
  }
}

function listAutoBackupsQuiet(dir: string, now: Date): RecoveryStatus['autoBackups'] {
  try {
    return listAutoBackups(dir, now)
  } catch {
    return []
  }
}
