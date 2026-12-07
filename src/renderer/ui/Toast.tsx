import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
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

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const nextId = useRef(1)
  const reduced = useReducedMotion()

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
      <div className={styles.stack} role="status" aria-live="polite">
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
