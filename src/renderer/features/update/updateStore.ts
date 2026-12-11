import { useSyncExternalStore } from 'react'
import type { UpdateStatus } from '@shared/api'
import { grao } from '../../api'
import { isRemote } from '../../remote'

// O estado da atualização automática, um só para a tela toda (o aviso e Configurações): lido uma vez da casca e
// mantido em dia pelo aviso `update.onChange`. No celular, e onde a ponte não tem o grupo `update`, fica `null` e
// nada de atualização aparece.

let current: UpdateStatus | null = null
let started = false
const listeners = new Set<() => void>()

/** Troca o estado (o aviso da casca, ou a resposta de uma ação desta tela). */
export function setUpdateStatus(status: UpdateStatus): void {
  current = status
  listeners.forEach((l) => l())
}

/** A atualização existe nesta tela (o PC, com a ponte do Tauri). */
export function updateAvailable(): boolean {
  return grao.update !== undefined && !isRemote()
}

function start(): void {
  if (started) return
  started = true
  const update = updateAvailable() ? grao.update : undefined
  if (!update) return
  try {
    update.onChange(setUpdateStatus)
  } catch {
    // Sem o aviso, o estado só muda pelas ações desta tela.
  }
  update
    .status()
    .then((status) => {
      // Um aviso que chegou antes da resposta é mais novo que ela.
      if (current === null) setUpdateStatus(status)
    })
    .catch(() => {})
}

function subscribe(listener: () => void): () => void {
  start()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** O estado da atualização, ou `null` (ainda não chegou, ou não há atualização nesta tela). */
export function useUpdate(): UpdateStatus | null {
  return useSyncExternalStore(subscribe, () => current)
}

/** Para os testes: volta ao começo. */
export function resetUpdateStore(): void {
  current = null
  started = false
  listeners.clear()
}
