import type { Db } from '../db/connection'
import { writeVia } from './files'

/**
 * Cópia consistente do banco num arquivo só (`VACUUM INTO`, fora do modo WAL), com a versão do
 * esquema no cabeçalho. Falha se `destPath` já existe; nunca grava pela metade com o nome final.
 */
export function exportBackup(db: Db, destPath: string): void {
  writeVia(destPath, new Date(), (temp) => db.run('VACUUM INTO ?', temp))
}
