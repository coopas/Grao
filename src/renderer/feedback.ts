import { useCallback } from 'react'
import type { Result } from '@shared/api'
import { callApi } from './api'
import { GONE_MESSAGE, isGone } from './features/transaction-form/stale'
import { invalidateAll } from './queries'
import { useToast } from './ui/Toast'

// Avisos comuns depois de uma gravação: a falha (com o "já não existe" relendo tudo) e o "Desfazer" (a vaga
// única do app: ver `undoSlot`). Quem grava oferece o "Desfazer" ANTES de esperar a releitura, para uma
// gravação feita durante ela tirá-lo do ar, e não o contrário.

/** Avisa a falha; "não encontrado" relê tudo e diz que a linha já não existe. */
export function useFailureToast(): (result: Extract<Result<unknown>, { ok: false }>) => Promise<void> {
  const toast = useToast()
  return useCallback(
    async (result) => {
      if (isGone(result)) {
        await invalidateAll()
        toast.show(GONE_MESSAGE)
      } else {
        toast.show(result.error)
      }
    },
    [toast]
  )
}

/** Aviso com "Desfazer": desfaz, relê tudo e diz como ficou (`done`, ou o erro). */
export function useUndoToast(): (message: string, undo: () => Promise<Result<unknown>>, done: string) => void {
  const toast = useToast()
  return useCallback(
    (message, undo, done) =>
      toast.show(message, {
        label: 'Desfazer',
        run() {
          void (async () => {
            const back = await callApi(undo)
            await invalidateAll()
            toast.show(back.ok ? done : back.error)
          })()
        }
      }),
    [toast]
  )
}
