import { useSyncExternalStore } from 'react'
import { House, ArrowLeftRight, Wallet, Settings, type LucideIcon } from 'lucide-react'

export type Screen = 'inicio' | 'lancamentos' | 'contas' | 'configuracoes'

export const SCREEN_INFO: Record<Screen, { label: string; icon: LucideIcon }> = {
  inicio: { label: 'Início', icon: House },
  lancamentos: { label: 'Lançamentos', icon: ArrowLeftRight },
  contas: { label: 'Contas', icon: Wallet },
  configuracoes: { label: 'Configurações', icon: Settings }
}

/** Seções do menu lateral. Só entram telas que já existem. */
export const MENU_SECTIONS: { label: string; screens: Screen[] }[] = [
  { label: 'Visão', screens: ['inicio', 'lancamentos'] },
  { label: 'Dinheiro', screens: ['contas'] }
]

/** Telas do bloco principal do trilho (Configurações fica no bloco de baixo). */
export const RAIL_SCREENS: Screen[] = ['inicio', 'lancamentos', 'contas']

let current: Screen = 'inicio'
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function go(screen: Screen): void {
  if (screen === current) return
  current = screen
  listeners.forEach((l) => l())
}

export function useNav(): { screen: Screen; go(s: Screen): void } {
  const screen = useSyncExternalStore(subscribe, () => current)
  return { screen, go }
}
