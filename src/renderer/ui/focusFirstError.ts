import { useEffect, type RefObject } from 'react'

// Depois de um envio recusado, com o rodapé fixo a pessoa pode apertar "Salvar" com o campo errado fora da
// vista e não ver nada acontecer. Cada mensagem de erro de campo leva `data-field-error`; o campo é o
// bloco em volta dela (o pai, ou o `[data-field]` mais próximo). Rola até ele e põe o foco no primeiro
// controle que recebe Tab.

const FOCUSABLE = 'input:not([disabled]), textarea:not([disabled]), button:not([disabled]):not([tabindex="-1"]), [tabindex="0"]'

/** O primeiro campo com erro, na ordem da tela: rola até ele e o foca. `false` se não achou. */
export function focusFirstError(root: HTMLElement | null): boolean {
  const message = root?.querySelector<HTMLElement>('[data-field-error]')
  if (!message) return false
  const field = message.closest<HTMLElement>('[data-field]') ?? message.parentElement
  const target = field?.querySelector<HTMLElement>(FOCUSABLE)
  if (!field || !target) return false
  field.scrollIntoView?.({ block: 'nearest' })
  target.focus({ preventScroll: true })
  return true
}

/** Roda `focusFirstError` a cada envio recusado (`attempt` sobe a cada um), depois de os erros aparecerem. */
export function useFocusFirstError(root: RefObject<HTMLElement | null>, attempt: number): void {
  useEffect(() => {
    if (attempt > 0) focusFirstError(root.current)
  }, [root, attempt])
}
