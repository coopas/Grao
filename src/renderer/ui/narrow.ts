import { useSyncExternalStore } from 'react'

/** A tela estreita (o celular): abaixo disto, o menu lateral vira a barra de baixo. Igual ao `@media` dos CSS. */
export const NARROW_QUERY = '(max-width: 720px)'

function query(): MediaQueryList | null {
  return typeof window.matchMedia === 'function' ? window.matchMedia(NARROW_QUERY) : null
}

function subscribe(listener: () => void): () => void {
  const q = query()
  q?.addEventListener('change', listener)
  return () => q?.removeEventListener('change', listener)
}

/** Verdadeiro na tela estreita. A janela do PC nunca é (a largura mínima é 1040). */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, () => query()?.matches ?? false)
}
