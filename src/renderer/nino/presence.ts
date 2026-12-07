import { useEffect, useSyncExternalStore } from 'react'

// Telas que já mostram o Nino grande (um convite, por exemplo) escondem o do canto,
// para não aparecerem dois.

let hiders = 0
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Enquanto `hide` for verdadeiro e o componente estiver montado, o Nino do canto some. */
export function useHideCornerNino(hide: boolean): void {
  useEffect(() => {
    if (!hide) return
    hiders++
    listeners.forEach((l) => l())
    return () => {
      hiders--
      listeners.forEach((l) => l())
    }
  }, [hide])
}

export function useCornerNinoHidden(): boolean {
  return useSyncExternalStore(subscribe, () => hiders > 0)
}
