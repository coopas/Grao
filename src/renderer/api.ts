import type { GraoApi, Result } from '@shared/api'
import { GENERIC_ERROR } from '@shared/limits'
import { retireUndo } from './undoSlot'

/** A ponte para o banco, montada por src/bridge/tauri.ts. Toda tela fala com o app só por aqui. */
export const grao: GraoApi = window.grao

export { GENERIC_ERROR }

/**
 * Chamada de gravação que nunca rejeita: uma falha da ponte (promessa rejeitada) vira
 * `{ ok: false }` com a mensagem genérica, para a tela avisar como em qualquer outra falha.
 * Antes de gravar, tira do ar o "Desfazer" vivo (ver `undoSlot`); `keepUndo` é para o que não muda os
 * dados (uma leitura, uma preferência, um arquivo exportado). O próprio "Desfazer" não se aposenta: o
 * aviso sai do ar antes de a ação rodar.
 */
export async function callApi<T>(fn: () => Promise<Result<T>>, options: { keepUndo?: boolean } = {}): Promise<Result<T>> {
  if (!options.keepUndo) retireUndo()
  try {
    return await fn()
  } catch {
    return { ok: false, error: GENERIC_ERROR }
  }
}
