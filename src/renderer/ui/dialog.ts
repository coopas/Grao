import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react'

// Comportamento comum de Drawer e Modal: Esc fecha, foco preso, foco devolvido
// ao fechar e contagem de janelas abertas (o Nino some enquanto houver alguma).

let openCount = 0
const listeners = new Set<() => void>()

function setOpenCount(delta: number): void {
  openCount += delta
  listeners.forEach((l) => l())
}

/** Verdadeiro enquanto houver uma gaveta ou modal aberta. */
export function useAnyDialogOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => openCount > 0
  )
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE))
}

export function useDialogBehavior(open: boolean, onClose: () => void, panelRef: RefObject<HTMLElement | null>): void {
  // O pai costuma passar uma função nova a cada render; o efeito não pode reiniciar por isso.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    setOpenCount(1)
    const previous = document.activeElement as HTMLElement | null

    // Foca o primeiro campo, ou o painel, depois que ele entra no DOM.
    const frame = requestAnimationFrame(() => {
      const panel = panelRef.current
      if (!panel || panel.contains(document.activeElement)) return
      const first = focusables(panel).find((el) => !el.dataset.dialogClose) ?? panel
      first.focus()
    })

    function onKeyDown(event: KeyboardEvent): void {
      const panel = panelRef.current
      if (!panel) return
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables(panel)
      if (items.length === 0) {
        event.preventDefault()
        panel.focus()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || !panel.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKeyDown)
      setOpenCount(-1)
      previous?.focus?.()
    }
  }, [open, panelRef])
}
