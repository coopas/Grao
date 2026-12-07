import { useLayoutEffect, useRef, useState } from 'react'

/**
 * Largura em pixels do elemento, acompanhando redimensionamentos. Os gráficos desenham
 * em pixels reais (cantos arredondados não deformam como num viewBox esticado).
 * `ready` só fica verdadeiro depois da primeira medida (antes da pintura): desenhar antes
 * faria as animações partirem da largura provisória. Sem ResizeObserver (jsdom), fica
 * na largura inicial.
 */
export function useWidth<T extends HTMLElement>(initial: number) {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(initial)
  const [ready, setReady] = useState(false)

  useLayoutEffect(() => {
    const el = ref.current
    if (el && el.clientWidth > 0) setWidth(el.clientWidth)
    setReady(true)
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry.contentRect.width)
      if (next > 0) setWidth(next)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return [ref, width, ready] as const
}
