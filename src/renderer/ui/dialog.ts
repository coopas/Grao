import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react'
import { NARROW_QUERY } from './narrow'

// Comportamento comum de Drawer e Modal: Esc fecha só a janela do topo, foco preso,
// foco devolvido ao fechar e pilha de janelas abertas (atalhos globais,
// como Ctrl+B, ficam parados enquanto houver alguma).

const stack: symbol[] = []
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((l) => l())
}

/** Verdadeiro enquanto houver uma gaveta ou modal aberta (fora do React). */
export function isAnyDialogOpen(): boolean {
  return stack.length > 0
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Verdadeiro enquanto houver uma gaveta ou modal aberta. */
export function useAnyDialogOpen(): boolean {
  return useSyncExternalStore(subscribe, isAnyDialogOpen)
}

/** Quantas gavetas e modais estão abertas, uma sobre a outra. */
export function useOpenDialogCount(): number {
  return useSyncExternalStore(subscribe, () => stack.length)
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
    const id = Symbol('dialog')
    stack.push(id)
    notify()
    const previous = document.activeElement as HTMLElement | null
    const isTop = () => stack[stack.length - 1] === id

    // Foca o primeiro campo, ou o painel, depois que ele entra no DOM. No celular, só o painel: um campo focado
    // abriria o teclado por cima da folha antes de a pessoa escolher onde tocar.
    const frame = requestAnimationFrame(() => {
      const panel = panelRef.current
      if (!panel || panel.contains(document.activeElement)) return
      const touch = typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches
      const first = touch ? panel : (focusables(panel).find((el) => !el.dataset.dialogClose) ?? panel)
      first.focus()
    })

    function onKeyDown(event: KeyboardEvent): void {
      const panel = panelRef.current
      if (!panel || !isTop()) return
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
      stack.splice(stack.indexOf(id), 1)
      notify()
      previous?.focus?.()
    }
  }, [open, panelRef])
}
