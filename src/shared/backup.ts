import type { ISODate } from './dates'

/** Resumo de um arquivo de backup, mostrado antes de importar. */
export interface BackupInfo {
  schemaVersion: number
  transactions: number
  accounts: number
  firstDate: ISODate | null
  lastDate: ISODate | null
}

/** Por que um arquivo não serve como backup. */
export type InspectReason = 'nao-e-grao' | 'versao-mais-nova' | 'corrompido' | 'ilegivel'
export type InspectResult = { ok: true; info: BackupInfo } | { ok: false; reason: InspectReason }

/** Além dos motivos do arquivo em si: o arquivo escolhido é o próprio banco em uso. */
export type RefusalReason = InspectReason | 'banco-atual'
export type PickResult = { ok: true; info: BackupInfo } | { ok: false; reason: RefusalReason }

export interface AutoBackup { path: string; date: ISODate }

/** Mensagem de cada recusa, em português, igual na escolha do arquivo e na importação. */
export const REFUSAL_TEXT: Record<RefusalReason, string> = {
  ilegivel: 'Este arquivo não é um backup do Grão: não dá para lê-lo como banco de dados. Confira se escolheu o arquivo .grao certo.',
  'nao-e-grao': 'Este arquivo é um banco de dados, mas não foi feito pelo Grão.',
  'versao-mais-nova': 'Este backup foi feito por uma versão mais nova do Grão. Atualize o app neste computador para importá-lo.',
  corrompido: 'Este backup está danificado e não pode ser usado. Tente outra cópia.',
  'banco-atual': 'Este é o arquivo de dados que o Grão está usando agora. Escolha um backup exportado.'
}

/** Por que o Grão abriu na tela de recuperação. `erro`: falha inesperada, sem diagnóstico. */
export type RecoveryReason = 'corrompido' | 'migracao' | 'erro'
export interface RecoveryStatus {
  reason: RecoveryReason
  /** O que aconteceu, numa frase. */
  detail: string
  autoBackups: AutoBackup[]
  dataDir: string
}
