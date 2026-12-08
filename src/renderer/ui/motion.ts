import { createContext, createElement, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { MotionConfig, useReducedMotion as useSystemReducedMotion, type Transition } from 'motion/react'

/** Molas do app: leve ultrapassagem (amortecimento ~0,75). */
export const spring = {
  soft: { type: 'spring', stiffness: 240, damping: 23, mass: 1 },
  snappy: { type: 'spring', stiffness: 560, damping: 36, mass: 1 }
} as const satisfies Record<string, Transition>

/** Com movimento reduzido: sem mola, sem desfoque, só um fade curto. */
export const reducedFade: Transition = { duration: 0.12, ease: 'linear' }

interface MotionPrefs {
  /** Ajuste do app "Reduzir movimento" (Configurações liga numa tarefa futura). */
  reduceMotion: boolean
  setReduceMotion(value: boolean): void
}

const MotionPrefsContext = createContext<MotionPrefs>({
  reduceMotion: false,
  setReduceMotion: () => {}
})

/**
 * Espelho do ajuste no localStorage. O banco continua sendo a fonte (SavedMotionPref lê e corrige
 * o espelho), mas ele chega por IPC depois da primeira pintura: sem o espelho, o que anima logo na
 * abertura começaria com movimento e trocaria no meio.
 */
export const MOTION_MIRROR_KEY = 'grao.reduzirMovimento'

function readMirror(): boolean {
  try {
    return localStorage.getItem(MOTION_MIRROR_KEY) === 'true'
  } catch {
    return false
  }
}

function writeMirror(value: boolean): void {
  try {
    localStorage.setItem(MOTION_MIRROR_KEY, String(value))
  } catch {
    // Sem armazenamento: vale só o que vier do banco.
  }
}

export function MotionPrefsProvider({ children }: { children: ReactNode }) {
  const [reduceMotion, setState] = useState(readMirror)
  const setReduceMotion = useCallback((value: boolean) => {
    writeMirror(value)
    setState(value)
  }, [])
  const value = useMemo(() => ({ reduceMotion, setReduceMotion }), [reduceMotion, setReduceMotion])
  const system = useSystemReducedMotion() ?? false
  // Marca a raiz do documento: base.css zera as transições e animações de CSS de todos
  // os módulos com isso, sem cada arquivo precisar da própria guarda.
  const reduced = system || reduceMotion
  // Antes da primeira pintura (layout effect), para o CSS já abrir sem transições.
  useLayoutEffect(() => {
    const root = document.documentElement
    if (reduced) root.dataset.reducedMotion = 'true'
    else delete root.dataset.reducedMotion
  }, [reduced])
  // MotionConfig faz o Motion pular transformações quando o ajuste do app está ligado;
  // 'user' segue a preferência do sistema.
  return createElement(
    MotionPrefsContext.Provider,
    { value },
    createElement(MotionConfig, { reducedMotion: reduceMotion ? 'always' : 'user' }, children)
  )
}

/** Leitura e escrita do ajuste do app (não inclui a preferência do sistema). */
export function useMotionPrefs(): MotionPrefs {
  return useContext(MotionPrefsContext)
}

/** Verdadeiro se o sistema pede menos movimento OU o ajuste "Reduzir movimento" está ligado. */
export function useReducedMotion(): boolean {
  const system = useSystemReducedMotion() ?? false
  const { reduceMotion } = useContext(MotionPrefsContext)
  return system || reduceMotion
}
