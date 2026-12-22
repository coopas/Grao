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
  /** A cópia de antes da primeira alteração da IA no dia, e não a automática. */
  beforeAi?: boolean
}

/** A cópia tem contas ou lançamentos. */
export const hasData = (b: AutoBackup): boolean => b.check.ok && b.check.info.accounts + b.check.info.transactions > 0

/**
 * A cópia que vale sugerir ("mais recente"): a mais nova que abre, tem dados e não tem data no
 * futuro. Uma cópia vazia continua na lista e pode ser restaurada, mas não é sugerida.
 */
export const bestCopy = <T extends AutoBackup>(list: T[]): T | undefined => list.find((b) => !b.future && hasData(b))

/** Cópia que a rotação pode apagar: se tem dados (contas ou lançamentos) e se a data no nome é futura. */
export interface PruneCandidate { path: string; hasData: boolean; future?: boolean }

/**
 * Regra de rotação das cópias guardadas pelo app (automáticas e as de antes de importar): de `list`, da
 * mais nova para a mais antiga, ficam as `keep` mais novas. Exceções, para não perder a última cópia boa:
 * uma cópia com dados nunca sai se todas as mais novas forem vazias ou inutilizáveis; e as com data no
 * futuro não contam nem saem. Devolve os caminhos a apagar.
 */
export function copiesToPrune(list: PruneCandidate[], keep: number): string[] {
  const out: string[] = []
  let newerHasData = false
  list.filter((b) => !b.future).forEach((b, i) => {
    if (i >= keep && (newerHasData || !b.hasData)) out.push(b.path)
    if (b.hasData) newerHasData = true
  })
  return out
}

/** Que tipo de cópia guardada é, pelo nome do arquivo. */
export type CopyKind = 'auto' | 'pre-importacao' | 'anterior' | 'pre-migracao' | 'antes-ia'

export const COPY_KIND_TEXT: Record<CopyKind, string> = {
  auto: 'Cópia automática',
  'pre-importacao': 'Antes de uma importação',
  anterior: 'Antes de uma restauração',
  'pre-migracao': 'Antes de uma atualização',
  'antes-ia': 'Antes de a IA alterar'
}

/**
 * Qualquer cópia guardada pelo Grão: automáticas, as de antes de importar, restaurar ou atualizar, e
 * os arquivos guardados de lado que ainda abrem. `at`: data e hora locais (`AAAA-MM-DDTHH:MM:SS`).
 */
export interface KeptCopy extends AutoBackup {
  kind: CopyKind
  at: string
}

/** Mensagem de cada recusa, em português, igual na escolha do arquivo e na importação. */
export const REFUSAL_TEXT: Record<RefusalReason, string> = {
  ilegivel: 'Este arquivo não é um backup do Grão: não dá para lê-lo como banco de dados. Confira se escolheu o arquivo .grao certo.',
  'nao-e-grao': 'Este arquivo é um banco de dados, mas não foi feito pelo Grão.',
  'versao-mais-nova': 'Este backup foi feito numa versão mais nova do Grão. Atualize o app para abrir.',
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
 * - `dados-ilegiveis`: o arquivo abre e tem a forma certa, mas guarda valores gravados fora do app que o Grão não
 *   consegue ler (a frase diz a tabela e as linhas). As cópias feitas depois deles têm os mesmos valores: "Começar
 *   do zero" vale mesmo com cópias.
 */
export type RecoveryReason = 'corrompido' | 'ausente' | 'inacessivel' | 'migracao' | 'erro' | 'dados-ilegiveis'
export interface RecoveryStatus {
  reason: RecoveryReason
  /** O que aconteceu, numa frase. */
  detail: string
  /** O arquivo é de uma versão mais nova do Grão: os dados estão bem, o app é que está velho. */
  newerVersion?: boolean
  /** Com `inacessivel`: não é "outro programa usando", e sim a pasta que não aceita gravação ou o disco cheio. */
  access?: 'somente-leitura' | 'disco-cheio'
  /** Todas as cópias guardadas (de qualquer tipo), da mais nova para a mais antiga. */
  copies: KeptCopy[]
  /**
   * Uma troca falhou no meio e deixou o arquivo de dados estragado: o caminho da cópia feita logo
   * antes, para a tela apontar a linha certa. A frase sobre isso vem em `detail`.
   */
  atRiskCopy?: string
  dataDir: string
}

/** Motivos em que "Começar do zero" pode ser oferecido (se não houver cópia utilizável). */
export const FRESH_START_REASONS: readonly RecoveryReason[] = ['corrompido', 'ausente']
