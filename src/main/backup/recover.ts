import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { freePath, removeWithSideFiles, renameRetrying, sideFiles, stamp } from './files'
import { MigrationError } from '../db/migrate'
import { assertImportable, DataAtRiskError, migrationRefused, ReplaceUndoneError, stageReplacement, swapIn } from './import'

// Saídas da tela de recuperação. O banco que não abre nunca é apagado: é renomeado ao lado,
// junto com os seus -wal/-shm, e continua na pasta dos dados.

/**
 * Renomeia o banco e os anexos do SQLite para `<prefixo>-AAAAMMDD-HHMMSS.db` (e `.db-wal`...) na
 * mesma pasta. Anexos sem o banco (sobras de um banco que sumiu) também vão: nada é apagado.
 * Devolve o nome usado, ou `null` se não havia nada para guardar.
 */
export function setAside(livePath: string, now: Date, prefix: string): string | null {
  const present = [livePath, ...sideFiles(livePath)].map((p) => existsSync(p))
  if (!present.some(Boolean)) return null
  const aside = freePath(dirname(livePath), `${prefix}-${stamp(now)}`)
  const targets = [aside, ...sideFiles(aside)]
  ;[livePath, ...sideFiles(livePath)].forEach((from, i) => {
    if (present[i]) renameRetrying(from, targets[i])
  })
  return aside
}

/** Desfaz `setAside`. */
function putBack(aside: string, livePath: string): void {
  const targets = [livePath, ...sideFiles(livePath)]
  ;[aside, ...sideFiles(aside)].forEach((from, i) => {
    if (existsSync(from)) renameRetrying(from, targets[i])
  })
}

/**
 * Troca o banco que não abre por uma cópia (automática). A cópia é preparada e conferida antes
 * de mexer no banco; depois o banco é guardado de lado e a cópia entra no lugar. Se a troca
 * falhar, o banco guardado volta para o lugar.
 */
export function recoverFromBackup(opts: { livePath: string; backupPath: string; now: Date; prefix: string }): { setAside: string | null } {
  const { livePath, backupPath, now, prefix } = opts
  assertImportable(backupPath, livePath)
  let temp: string
  try {
    temp = stageReplacement(backupPath, livePath, now)
  } catch (e) {
    // A cópia não migra para esta versão: nada foi mexido, e a frase diz isso (como na importação).
    if (e instanceof MigrationError) {
      console.error('recuperação: a cópia não pôde ser atualizada', e)
      throw migrationRefused()
    }
    throw e
  }
  let aside: string | null = null
  try {
    aside = setAside(livePath, now, prefix)
    swapIn(temp, livePath, now)
  } catch (e) {
    console.error('recuperação: a troca falhou', e)
    removeWithSideFiles(temp)
    if (!aside) throw e // nada foi movido
    if (existsSync(livePath)) throw new DataAtRiskError(aside, e, 'recuperacao') // não deveria acontecer: algo ocupou o lugar
    try {
      putBack(aside, livePath)
    } catch (back) {
      console.error('recuperação: não foi possível devolver o arquivo', back)
      throw new DataAtRiskError(aside, back, 'recuperacao')
    }
    throw new ReplaceUndoneError('A cópia não pôde ser colocada no lugar. O arquivo de dados ficou como estava.', e)
  }
  return { setAside: aside }
}

/** "Começar do zero": guarda o banco de lado; a próxima abertura cria um banco vazio. */
export function startFresh(opts: { livePath: string; now: Date; prefix: string }): { setAside: string | null } {
  return { setAside: setAside(opts.livePath, opts.now, opts.prefix) }
}
