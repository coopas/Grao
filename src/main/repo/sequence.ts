import type { Db } from '../db/connection'
import { getSetting, setSetting } from './settings'

// Contadores que nunca voltam atrás, guardados em `settings` (vão junto no backup; a ponte não expõe as
// chaves `interno.*`). Servem de identidade para o que pode ser excluído e voltar pelo "Desfazer": o id de
// linha não serve, porque o SQLite reaproveita ids depois de excluir.

/** Valor guardado, se for um inteiro válido (>= 1); senão null. */
function stored(db: Db, key: string): number | null {
  const n = Number(getSetting(db, key))
  return Number.isSafeInteger(n) && n >= 1 ? n : null
}

/**
 * Entrega o próximo valor de `key` e avança o contador. `floor` dá o primeiro valor livre pelo que já
 * existe no banco (por exemplo, o maior id + 1): vale quando a chave falta ou ficou atrás (um backup
 * antigo, uma chave mexida). Chamar dentro da transação que usa o valor: se ela falhar, o avanço é
 * desfeito junto.
 */
export function nextInSequence(db: Db, key: string, floor: () => number): number {
  const value = Math.max(stored(db, key) ?? 1, floor())
  setSetting(db, key, String(value + 1))
  return value
}

/** Depois de pôr de volta algo com o valor `used`: o contador fica depois dele (nunca volta atrás). */
export function keepSequenceAbove(db: Db, key: string, used: number): void {
  const current = stored(db, key)
  if (current === null || current <= used) setSetting(db, key, String(used + 1))
}
