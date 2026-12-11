import { useId, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useDragControls, type PanInfo, type TargetAndTransition } from 'motion/react'
import { X } from 'lucide-react'
import { useDialogBehavior } from './dialog'
import { DialogFooterProvider, useScrollEdges } from './DialogFooter'
import { reducedFade, spring, useReducedMotion } from './motion'
import { useNarrow } from './narrow'
import styles from './Overlay.module.css'

export interface OverlayProps {
  open: boolean
  onClose(): void
  title: string
  children?: ReactNode
  /** Ações fixas embaixo (o conteúdo também pode mandar as suas com `<DialogFooter>`). */
  footer?: ReactNode
}

/** Quanto a folha precisa descer (px), ou com que velocidade (px/s), para fechar ao soltar. */
const DISMISS_OFFSET = 96
const DISMISS_VELOCITY = 500

const ENTER: Record<'drawer' | 'modal' | 'sheet', { from: TargetAndTransition; to: TargetAndTransition }> = {
  drawer: { from: { opacity: 0, x: 48 }, to: { opacity: 1, x: 0 } },
  modal: { from: { opacity: 0, scale: 0.96, y: 12 }, to: { opacity: 1, scale: 1, y: 0 } },
  sheet: { from: { y: '100%' }, to: { y: 0 } }
}

/**
 * O painel comum de Drawer e Modal, sobre fundo escurecido. No PC, a gaveta entra pela direita e o modal no
 * centro; no celular (tela estreita) os dois viram uma folha que sobe de baixo, com a alça no topo: arrastar o
 * cabeçalho para baixo fecha. O corpo rola entre o cabeçalho e o rodapé fixo; com o corpo rolado, o cabeçalho
 * ganha uma divisória com sombra, e o rodapé ganha a sombra enquanto ainda há conteúdo abaixo.
 */
export function Overlay({ kind, open, onClose, title, children, footer }: OverlayProps & { kind: 'drawer' | 'modal' }) {
  const reduced = useReducedMotion()
  const narrow = useNarrow()
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const [footerEl, setFooterEl] = useState<HTMLDivElement | null>(null)
  const edges = useScrollEdges(open)
  const drag = useDragControls()
  useDialogBehavior(open, onClose, panelRef)

  const look = narrow ? 'sheet' : kind
  const motionProps = reduced
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: reducedFade }
    : {
        initial: ENTER[look].from,
        animate: ENTER[look].to,
        exit: ENTER[look].from,
        transition: narrow ? { type: 'spring' as const, stiffness: 420, damping: 40, mass: 1 } : spring.soft
      }
  // Arrastar para fechar: só pelo cabeçalho (o corpo rola) e só na folha do celular.
  const dragProps = narrow
    ? {
        drag: 'y' as const,
        dragControls: drag,
        dragListener: false,
        dragConstraints: { top: 0, bottom: 0 },
        dragElastic: { top: 0, bottom: 0.9 },
        dragMomentum: false,
        onDragEnd: (_: unknown, info: PanInfo) => {
          if (info.offset.y > DISMISS_OFFSET || info.velocity.y > DISMISS_VELOCITY) onClose()
        }
      }
    : {}
  const startDrag = (event: PointerEvent<HTMLElement>) => {
    if (!narrow) return
    // O X fecha com o toque; arrastar começa no resto do cabeçalho.
    if ((event.target as HTMLElement).closest('button')) return
    drag.start(event)
  }

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className={`${styles.layer} ${kind === 'modal' ? styles.centered : ''}`} data-sheet={narrow || undefined}>
          <motion.div
            className={styles.scrim}
            data-reduced={reduced || undefined}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={reduced ? reducedFade : { duration: 0.25 }}
            onClick={onClose}
          />
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            className={`${styles.panel} ${kind === 'modal' ? styles.modal : styles.drawer}`}
            {...motionProps}
            {...dragProps}
          >
            <header className={styles.header} data-scrolled={edges.top || undefined} onPointerDown={startDrag}>
              {narrow && <span className={styles.grabber} aria-hidden />}
              <h2 id={titleId} className={styles.title}>
                {title}
              </h2>
              <button type="button" className={styles.close} onClick={onClose} aria-label="Fechar" data-dialog-close="true">
                <X size={18} strokeWidth={1.75} aria-hidden />
              </button>
            </header>
            <div ref={edges.ref} className={styles.body} onScroll={edges.onScroll} data-dialog-body="true">
              <DialogFooterProvider value={footerEl}>{children}</DialogFooterProvider>
            </div>
            <div ref={setFooterEl} className={styles.footer} data-raised={edges.bottom || undefined} data-dialog-footer="true">
              {footer}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  )
}
