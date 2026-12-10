import { useEffect, useSyncExternalStore } from 'react'
import { useAnyDialogOpen } from './ui/dialog'

// O tema do app: Sistema (o padrão, acompanha o Windows ao vivo), Claro ou Escuro. A preferência de verdade fica
// no banco (`settings.tema`); um espelho em `localStorage` deixa este módulo aplicar o tema de forma síncrona,
// antes da primeira pintura (a CSP não aceita script inline no index.html). Importado logo depois da ponte em
// `main.tsx`, vale também para a tela de recuperação.

export type ThemePref = 'sistema' | 'claro' | 'escuro'
export type Theme = 'light' | 'dark'

export const THEME_PREFS: readonly ThemePref[] = ['sistema', 'claro', 'escuro']
/** A chave do espelho em `localStorage`. */
export const MIRROR_KEY = 'grao.tema'
const DARK_QUERY = '(prefers-color-scheme: dark)'

/** Um texto salvo como preferência; qualquer outra coisa é Sistema. */
export function parsePref(value: string | null | undefined): ThemePref {
  return value === 'claro' || value === 'escuro' ? value : 'sistema'
}

/** O tema que vale: o escolhido ou, em Sistema, o do computador. */
export function effectiveTheme(pref: ThemePref, systemDark: boolean): Theme {
  if (pref === 'claro') return 'light'
  if (pref === 'escuro') return 'dark'
  return systemDark ? 'dark' : 'light'
}

function readMirror(): ThemePref {
  try {
    return parsePref(window.localStorage.getItem(MIRROR_KEY))
  } catch {
    return 'sistema'
  }
}

function writeMirror(pref: ThemePref): void {
  try {
    window.localStorage.setItem(MIRROR_KEY, pref)
  } catch {
    // Sem armazenamento (modo privado): o banco continua com a preferência.
  }
}

function darkQuery(): MediaQueryList | null {
  return typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null
}

let pref: ThemePref = 'sistema'
let systemDark = false
const listeners = new Set<() => void>()

function apply(): void {
  document.documentElement.dataset.theme = effectiveTheme(pref, systemDark)
  listeners.forEach((l) => l())
}

/** Lê o espelho e o sistema, aplica `data-theme` e passa a acompanhar o sistema. Chamado uma vez, ao carregar. */
export function bootTheme(): void {
  pref = readMirror()
  const query = darkQuery()
  systemDark = query?.matches ?? false
  query?.addEventListener('change', (event) => {
    systemDark = event.matches
    apply()
  })
  apply()
}

/** Troca a preferência na tela (e no espelho). Quem grava no banco é `saveThemePref`. */
export function setThemePref(next: ThemePref): void {
  pref = next
  writeMirror(next)
  apply()
}

export function getThemePref(): ThemePref {
  return pref
}

export function getTheme(): Theme {
  return effectiveTheme(pref, systemDark)
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function useThemePref(): ThemePref {
  return useSyncExternalStore(subscribe, getThemePref)
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, getTheme)
}

/**
 * A faixa dos controles nativos da janela é desenhada pelo sistema, fora da página: pede à casca a cor do fundo
 * no tema que vale e, com gaveta ou modal aberta, já escurecida.
 */
export function useTitleBar(reduced: boolean): void {
  const dialogOpen = useAnyDialogOpen()
  const theme = useTheme()
  useEffect(() => {
    const state = dialogOpen ? (reduced ? 'scrim-reduced' : 'scrim') : 'normal'
    window.grao?.window?.titleBar(state, theme).catch(() => {})
  }, [dialogOpen, reduced, theme])
}

bootTheme()
