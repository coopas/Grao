import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode
} from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { registerUndoRetirer } from '../undoSlot'
import { useOpenDialogCount } from './dialog'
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
  /**
   * Com ação ("Desfazer"), o aviso ocupa a vaga única do app: o anterior com ação sai do ar, e qualquer
   * gravação (`callApi`) também o tira. A ação roda uma vez só.
   */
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
 * os botões dela: logo abaixo da janela aberta, senão logo acima (modal no meio); só quando
 * nenhum dos dois cabe (gaveta de cima a baixo, modal alto) vai para a faixa livre ao lado.
 * `null` mantém o lugar de sempre, embaixo e no centro.
 */
export function toastPlacement(panel: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>, vw: number, vh: number): CSSProperties | null {
  if (vh - panel.bottom >= ROOM_MIN) return { top: panel.bottom + GAP, bottom: 'auto' }
  if (panel.top >= ROOM_MIN) return { bottom: vh - panel.top + GAP }
  const leftRoom = panel.left
  const rightRoom = vw - panel.right
  const onLeft = leftRoom >= rightRoom
  const room = onLeft ? leftRoom : rightRoom
  const left = onLeft ? leftRoom / 2 : panel.right + rightRoom / 2
  if (room >= SIDE_MIN) return { left, bottom: GAP + 8, maxWidth: room - 2 * GAP }
  // Janela ocupando quase tudo: fica na faixa mais larga ao lado, mesmo estreita.
  return { left, bottom: GAP, maxWidth: Math.max(160, room - GAP) }
}

/** Mede a janela aberta do topo (a última no DOM) e acompanha mudanças de tamanho. */
function useDialogAvoidance(active: boolean): CSSProperties | null {
  const depth = useOpenDialogCount()
  const [placement, setPlacement] = useState<CSSProperties | null>(null)

  useLayoutEffect(() => {
    if (depth === 0 || !active) {
      setPlacement(null)
      return
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure())
    let observed: HTMLElement | null = null
    // Sempre a janela do topo (a última no DOM): uma confirmação aberta sobre outra troca o alvo.
    const measure = () => {
      const panels = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')
      const panel = panels[panels.length - 1] ?? null
      if (panel !== observed) {
        if (observed) observer?.unobserve(observed)
        if (panel) observer?.observe(panel)
        observed = panel
      }
      setPlacement(panel ? toastPlacement(panel.getBoundingClientRect(), window.innerWidth, window.innerHeight) : null)
    }
    measure()
    // A janela entra com uma mola: mede de novo quando ela assenta e se o conteúdo mudar de altura.
    const settle = setTimeout(measure, 350)
    window.addEventListener('resize', measure)
    return () => {
      clearTimeout(settle)
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [depth, active])

  return placement
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const nextId = useRef(1)
  const reduced = useReducedMotion()
  const placement = useDialogAvoidance(items.length > 0)

  // O único aviso com ação que ainda vale (ver `undoSlot`).
  const live = useRef<number | null>(null)
  const dismiss = useCallback((id: number) => {
    if (live.current === id) live.current = null
    setItems((list) => list.filter((t) => t.id !== id))
  }, [])

  useEffect(
    () =>
      registerUndoRetirer(() => {
        if (live.current !== null) dismiss(live.current)
      }),
    [dismiss]
  )

  const api = useMemo<ToastApi>(
    () => ({
      show(message, action) {
        const stamp = nextId.current++
        const retired = action ? live.current : null
        if (action) live.current = stamp
        setItems((list) => {
          // Avisos sem ação iguais se juntam; um novo com ação tira do ar o anterior com ação.
          const same = action ? undefined : list.find((t) => t.message === message && !t.action)
          if (same) return list.map((t) => (t === same ? { ...t, stamp } : t))
          return [...list.filter((t) => t.id !== retired), { id: stamp, message, action, stamp }].slice(-MAX_TOASTS)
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
                    // Só o aviso vivo desfaz, e uma vez: sai da vaga antes de a ação rodar.
                    const valid = live.current === item.id
                    dismiss(item.id)
                    if (valid) item.action?.run()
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
