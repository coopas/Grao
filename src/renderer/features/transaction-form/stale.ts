import type { Result } from '@shared/api'

export const GONE_MESSAGE = 'Esse lançamento já não existe.'

/**
 * A gravação falhou porque o lançamento já não está no banco (por exemplo, num segundo
 * clique em "Excluir"): o processo principal marca esse caso com o código `nao-encontrado`.
 */
export function isGone(result: Result<unknown>): boolean {
  return !result.ok && (result.codes ?? []).includes('nao-encontrado')
}
