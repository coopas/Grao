import type { ISODate } from './dates'

/** Resumo de um arquivo de backup, mostrado antes de importar. */
export interface BackupInfo {
  schemaVersion: number
  transactions: number
  accounts: number
  firstDate: ISODate | null
  lastDate: ISODate | null
}

/**
 * Por que um arquivo não serve como backup. `incompleto`: cópia crua de um banco que estava aberto
 * (há um `-wal` com dados ao lado); as últimas mudanças podem não estar no arquivo.
 */
export type InspectReason = 'nao-e-grao' | 'versao-mais-nova' | 'corrompido' | 'ilegivel' | 'incompleto'
export type InspectResult = { ok: true; info: BackupInfo } | { ok: false; reason: InspectReason }

/** Além dos motivos do arquivo em si: o arquivo escolhido é o próprio banco em uso. */
export type RefusalReason = InspectReason | 'banco-atual'
export type PickResult = { ok: true; info: BackupInfo } | { ok: false; reason: RefusalReason }

/** Cópia automática, já conferida: o resumo diz se ela tem dados; `check.ok` falso, inutilizável. */
export interface AutoBackup {
  path: string
  date: ISODate
  check: InspectResult
  /** Data no nome posterior a hoje (relógio do computador mudou?): listada, mas nunca "mais recente". */
  future?: boolean
}

/** A cópia tem contas ou lançamentos. */
export const hasData = (b: AutoBackup): boolean => b.check.ok && b.check.info.accounts + b.check.info.transactions > 0

/** A cópia mais recente que dá para usar (nunca uma com data no futuro). */
export const latestUsable = (list: AutoBackup[]): AutoBackup | undefined => list.find((b) => !b.future && b.check.ok)

/** Mensagem de cada recusa, em português, igual na escolha do arquivo e na importação. */
export const REFUSAL_TEXT: Record<RefusalReason, string> = {
  ilegivel: 'Este arquivo não é um backup do Grão: não dá para lê-lo como banco de dados. Confira se escolheu o arquivo .grao certo.',
  'nao-e-grao': 'Este arquivo é um banco de dados, mas não foi feito pelo Grão.',
  'versao-mais-nova': 'Este backup foi feito por uma versão mais nova do Grão. Atualize o app neste computador para importá-lo.',
  corrompido: 'Este backup está danificado e não pode ser usado. Tente outra cópia.',
  incompleto:
    'Este arquivo é uma cópia direta do banco de outro computador, feita com o Grão aberto, e pode estar sem as últimas mudanças. No outro computador, use Configurações › Backup › Exportar backup e importe o arquivo .grao.',
  'banco-atual': 'Este é o arquivo de dados que o Grão está usando agora. Escolha um backup exportado.'
}

/**
 * Por que o Grão abriu na tela de recuperação.
 * - `corrompido`: o arquivo existe e está danificado (ou não é do Grão).
 * - `ausente`: o arquivo sumiu ou está vazio, mas há cópias na pasta.
 * - `inacessivel`: o arquivo não pôde ser aberto agora (em uso por outro programa, por exemplo).
 * - `migracao`: a atualização dos dados falhou, ou o arquivo é de uma versão mais nova (`newerVersion`).
 * - `erro`: falha inesperada, sem diagnóstico.
 */
export type RecoveryReason = 'corrompido' | 'ausente' | 'inacessivel' | 'migracao' | 'erro'
export interface RecoveryStatus {
  reason: RecoveryReason
  /** O que aconteceu, numa frase. */
  detail: string
  /** O arquivo é de uma versão mais nova do Grão: os dados estão bem, o app é que está velho. */
  newerVersion?: boolean
  autoBackups: AutoBackup[]
  dataDir: string
}

/** Motivos em que "Começar do zero" pode ser oferecido (se não houver cópia utilizável). */
export const FRESH_START_REASONS: readonly RecoveryReason[] = ['corrompido', 'ausente']
