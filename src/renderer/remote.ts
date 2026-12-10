import { useEffect, useSyncExternalStore } from 'react'
import type { LinkState } from '../bridge/ws'
import { grao } from './api'
import { invalidateAll } from './queries'

// O que muda quando a tela está no celular (a página veio do servidor local do PC, `src/bridge/ws.ts`).

/** A tela está no celular, ligada ao PC pela rede local. */
export function isRemote(): boolean {
  return window.graoLan !== undefined
}

const noop = () => () => {}

/** O estado da ligação com o PC (no PC, sempre `conectado`). */
export function useLinkState(): LinkState {
  const link = window.graoLan
  return useSyncExternalStore(
    link ? (l) => link.subscribe(l) : noop,
    () => link?.state ?? 'conectado'
  )
}

/**
 * Os dados mudaram do outro lado (um celular gravou, ou, no celular, o PC): relê tudo, como depois de uma gravação
 * daqui (saldos, painel e listas dependem uns dos outros). Fica na raiz do app.
 */
export function DataChangeSync() {
  useEffect(() => {
    try {
      return grao.events.onDataChange?.(() => {
        void invalidateAll()
      })
    } catch {
      return undefined
    }
  }, [])
  return null
}
