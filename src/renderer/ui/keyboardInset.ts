import { useEffect } from 'react'

/**
 * No celular, o quanto o teclado cobre da parte de baixo da tela vai para `--keyboard-inset` no <html>: a folha
 * que sobe de baixo (ui/Overlay) fica acima dele, com o campo e as ações à vista. Usa o `visualViewport` (o iOS
 * não encolhe a página quando o teclado abre; o Chrome do Android, com `interactive-widget=resizes-content` no
 * `viewport`, encolhe, e aqui fica 0).
 */
export function useKeyboardInset(enabled: boolean): void {
  useEffect(() => {
    const viewport = window.visualViewport
    const root = document.documentElement
    if (!enabled || !viewport) return
    const update = () => {
      const covered = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop))
      root.style.setProperty('--keyboard-inset', `${covered}px`)
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
      root.style.removeProperty('--keyboard-inset')
    }
  }, [enabled])
}
