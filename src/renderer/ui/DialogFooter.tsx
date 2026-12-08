import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

// Rodapé fixo de gaveta e modal: as ações ficam sempre à vista, embaixo, e só o corpo rola entre o
// cabeçalho e o rodapé. O formulário (que guarda o estado das ações) põe os botões no rodapé com
// <DialogFooter>, que os leva para lá por um portal; botão de envio usa `form={id do formulário}`.

/** `undefined`: fora de gaveta ou modal; `null`: o rodapé ainda não montou. */
const FooterContext = createContext<HTMLElement | null | undefined>(undefined)

export const DialogFooterProvider = FooterContext.Provider

/** Leva os filhos para o rodapé fixo da gaveta ou do modal em volta; fora de um, ficam onde estão. */
export function DialogFooter({ children }: { children: ReactNode }) {
  const target = useContext(FooterContext)
  if (target === undefined) return <>{children}</>
  return target ? createPortal(children, target) : null
}

/**
 * Bordas do corpo que rola: `top` com algo rolado para cima (o cabeçalho ganha a divisória com sombra),
 * `bottom` com algo ainda abaixo (o rodapé ganha a sombra). Acompanha a rolagem e mudanças de tamanho.
 */
export function useScrollEdges(open: boolean): {
  ref: (el: HTMLElement | null) => void
  onScroll: () => void
  top: boolean
  bottom: boolean
} {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [edges, setEdges] = useState({ top: false, bottom: false })

  const measure = useCallback(() => {
    if (!el) return
    const top = el.scrollTop > 0
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1
    setEdges((current) => (current.top === top && current.bottom === bottom ? current : { top, bottom }))
  }, [el])

  useEffect(() => {
    if (!open) setEdges({ top: false, bottom: false })
  }, [open])

  useEffect(() => {
    if (!el) return
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    for (const child of Array.from(el.children)) observer.observe(child)
    return () => observer.disconnect()
  }, [el, measure])

  return { ref: setEl, onScroll: measure, ...edges }
}
