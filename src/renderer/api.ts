import type { GraoApi, Result } from '@shared/api'
import { GENERIC_ERROR } from '@shared/limits'

/** A ponte para o banco, exposta pelo preload. Toda tela fala com o app só por aqui. */
export const grao: GraoApi = window.grao

export { GENERIC_ERROR }

/**
 * Chamada de gravação que nunca rejeita: uma falha da ponte (promessa rejeitada) vira
 * `{ ok: false }` com a mensagem genérica, para a tela avisar como em qualquer outra falha.
 */
export async function callApi<T>(fn: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await fn()
  } catch {
    return { ok: false, error: GENERIC_ERROR }
  }
}
