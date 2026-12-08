import { useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { X } from 'lucide-react'
import { useDialogBehavior } from './dialog'
import { DialogFooterProvider, useScrollEdges } from './DialogFooter'
import { reducedFade, spring, useReducedMotion } from './motion'
import styles from './Overlay.module.css'

interface ModalProps {
  open: boolean
  onClose(): void
  title: string
  children?: ReactNode
  /** Ações fixas embaixo (o conteúdo também pode mandar as suas com `<DialogFooter>`). */
  footer?: ReactNode
}

/**
 * Janela central sobre fundo escurecido e desfocado. Com conteúdo longo numa janela baixa, só o corpo
 * rola: o cabeçalho e o rodapé (quando há) ficam à vista, como na gaveta.
 */
export function Modal({ open, onClose, title, children, footer }: ModalProps) {
  const reduced = useReducedMotion()
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const [footerEl, setFooterEl] = useState<HTMLDivElement | null>(null)
  const edges = useScrollEdges(open)
  useDialogBehavior(open, onClose, panelRef)

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className={`${styles.layer} ${styles.centered}`}>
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
            className={`${styles.panel} ${styles.modal}`}
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 12 }}
            animate={reduced ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 12 }}
            transition={reduced ? reducedFade : spring.soft}
          >
            <header className={styles.header} data-scrolled={edges.top || undefined}>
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
