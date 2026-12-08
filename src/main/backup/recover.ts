import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { freePath, removeWithSideFiles, renameRetrying, sideFiles, stamp } from './files'
import { assertImportable, DataAtRiskError, ReplaceUndoneError, stageReplacement, swapIn } from './import'

// Saídas da tela de recuperação. O banco que não abre nunca é apagado: é renomeado ao lado,
// junto com os seus -wal/-shm, e continua na pasta dos dados.

/**
 * Renomeia o banco (e os anexos do SQLite) para `<prefixo>-AAAAMMDD-HHMMSS.db` na mesma pasta.
 * Devolve o novo caminho, ou `null` se não havia banco.
 */
export function setAside(livePath: string, now: Date, prefix: string): string | null {
  if (!existsSync(livePath)) return null
  const aside = freePath(dirname(livePath), `${prefix}-${stamp(now)}`)
  renameRetrying(livePath, aside)
  sideFiles(livePath).forEach((side, i) => {
    if (existsSync(side)) renameRetrying(side, sideFiles(aside)[i])
  })
  return aside
}

/** Desfaz `setAside`. */
function putBack(aside: string, livePath: string): void {
  sideFiles(aside).forEach((side, i) => {
    if (existsSync(side)) renameRetrying(side, sideFiles(livePath)[i])
  })
  renameRetrying(aside, livePath)
}

/**
 * Troca o banco que não abre por uma cópia (automática). A cópia é preparada e conferida antes
 * de mexer no banco; depois o banco é guardado de lado e a cópia entra no lugar. Se a troca
 * falhar, o banco guardado volta para o lugar.
 */
export function recoverFromBackup(opts: { livePath: string; backupPath: string; now: Date; prefix: string }): { setAside: string | null } {
  const { livePath, backupPath, now, prefix } = opts
  assertImportable(backupPath, livePath)
  const temp = stageReplacement(backupPath, livePath, now)
  let aside: string | null = null
  try {
    aside = setAside(livePath, now, prefix)
    swapIn(temp, livePath)
  } catch (e) {
    console.error('recuperação: a troca falhou', e)
    removeWithSideFiles(temp)
    if (!aside) throw e // nada foi movido
    if (existsSync(livePath)) throw new DataAtRiskError(aside, e) // não deveria acontecer: algo ocupou o lugar
    try {
      putBack(aside, livePath)
    } catch (back) {
      console.error('recuperação: não foi possível devolver o arquivo', back)
      throw new DataAtRiskError(aside, back)
    }
    throw new ReplaceUndoneError('A cópia não pôde ser colocada no lugar. O arquivo de dados ficou como estava.', e)
  }
  return { setAside: aside }
}

/** "Começar do zero": guarda o banco de lado; a próxima abertura cria um banco vazio. */
export function startFresh(opts: { livePath: string; now: Date; prefix: string }): { setAside: string | null } {
  return { setAside: setAside(opts.livePath, opts.now, opts.prefix) }
}
