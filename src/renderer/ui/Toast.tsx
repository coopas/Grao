import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode
} from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useAnyDialogOpen } from './dialog'
import { reducedFade, spring, useReducedMotion } from './motion'
import styles from './Toast.module.css'

const TOAST_MS = 6000
const MAX_TOASTS = 3

interface ToastAction {
  label: string
  run(): void
}

interface ToastItem {
  id: number
  message: string
  action?: ToastAction
  /** Muda quando o mesmo aviso é pedido de novo: o tempo recomeça sem empilhar uma cópia. */
  stamp: number
}

interface ToastApi {
  show(message: string, action?: ToastAction): void
}

const ToastContext = createContext<ToastApi | null>(null)

export function useToast(): ToastApi {
  const api = useContext(ToastContext)
  if (!api) throw new Error('useToast precisa de <ToastProvider>')
  return api
}

const GAP = 16 // distância do aviso até a janela aberta e até a borda
const SIDE_MIN = 300 // largura mínima de uma faixa livre ao lado da janela aberta
const ROOM_MIN = 72 // altura mínima livre abaixo ou acima da janela aberta

/**
 * Onde a pilha de avisos fica enquanto uma gaveta ou modal está aberta, para nunca cobrir
 * os botões dela: na faixa livre ao lado (gaveta), abaixo ou acima (modal). `null` mantém
 * o lugar de sempre, embaixo e no centro.
 */
export function toastPlacement(panel: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>, vw: number, vh: number): CSSProperties | null {
  const leftRoom = panel.left
  const rightRoom = vw - panel.right
  if (Math.max(leftRoom, rightRoom) >= SIDE_MIN) {
    const onLeft = leftRoom >= rightRoom
    const width = (onLeft ? leftRoom : rightRoom) - 2 * GAP
    return { left: onLeft ? leftRoom / 2 : panel.right + rightRoom / 2, bottom: GAP + 8, maxWidth: width }
  }
  if (vh - panel.bottom >= ROOM_MIN) return { top: panel.bottom + GAP, bottom: 'auto' }
  if (panel.top >= ROOM_MIN) return { bottom: vh - panel.top + GAP }
  // Janela ocupando quase tudo: fica na faixa mais larga ao lado, mesmo estreita.
  const onLeft = leftRoom >= rightRoom
  return { left: onLeft ? leftRoom / 2 : panel.right + rightRoom / 2, bottom: GAP, maxWidth: Math.max(160, (onLeft ? leftRoom : rightRoom) - GAP) }
}

/** Mede a janela aberta do topo (a última no DOM) e acompanha mudanças de tamanho. */
function useDialogAvoidance(active: boolean): CSSProperties | null {
  const dialogOpen = useAnyDialogOpen()
  const [placement, setPlacement] = useState<CSSProperties | null>(null)

  useLayoutEffect(() => {
    if (!dialogOpen || !active) {
      setPlacement(null)
      return
    }
    let panel: HTMLElement | null = null
    const measure = () => {
      const panels = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')
      panel = panels[panels.length - 1] ?? null
      setPlacement(panel ? toastPlacement(panel.getBoundingClientRect(), window.innerWidth, window.innerHeight) : null)
    }
    measure()
    // A janela entra com uma mola: mede de novo quando ela assenta e se o conteúdo mudar de altura.
    const settle = setTimeout(measure, 350)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    if (panel && observer) observer.observe(panel)
    window.addEventListener('resize', measure)
    return () => {
      clearTimeout(settle)
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [dialogOpen, active])

  return placement
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const nextId = useRef(1)
  const reduced = useReducedMotion()
  const placement = useDialogAvoidance(items.length > 0)

  const dismiss = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), [])

  const api = useMemo<ToastApi>(
    () => ({
      show(message, action) {
        const stamp = nextId.current++
        setItems((list) => {
          // Só avisos sem ação se juntam: cada "Desfazer" desfaz uma coisa diferente e precisa ficar.
          const same = action ? undefined : list.find((t) => t.message === message && !t.action)
          if (same) return list.map((t) => (t === same ? { ...t, stamp } : t))
          return [...list, { id: stamp, message, action, stamp }].slice(-MAX_TOASTS)
        })
      }
    }),
    []
  )

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className={styles.stack} style={placement ?? undefined} role="status" aria-live="polite">
        <AnimatePresence initial={false}>
          {items.map((item) => (
            <motion.div
              key={item.id}
              layout={!reduced}
              className={styles.toast}
              initial={reduced ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.96, filter: 'blur(4px)' }}
              animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.96 }}
              transition={reduced ? reducedFade : spring.soft}
            >
              <ToastTimer key={item.stamp} id={item.id} onDone={dismiss} />
              <span className={styles.message}>{item.message}</span>
              {item.action && (
                <button
                  type="button"
                  className={styles.action}
                  onClick={() => {
                    item.action?.run()
                    dismiss(item.id)
                  }}
                >
                  {item.action.label}
                </button>
              )}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  )
}

/** Some depois de 6 s. */
function ToastTimer({ id, onDone }: { id: number; onDone(id: number): void }) {
  useEffect(() => {
    const timer = setTimeout(() => onDone(id), TOAST_MS)
    return () => clearTimeout(timer)
  }, [id, onDone])
  return null
}
