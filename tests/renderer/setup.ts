import '@testing-library/jest-dom/vitest'
import { afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'

// O jsdom não implementa a rolagem da janela (o Motion rola ao medir o que abre): sem isto, cada
// chamada imprime "Not implemented: Window's scrollTo()".
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo

afterEach(() => {
  cleanup()
  localStorage.clear() // nada de um teste (menu, espelho do movimento) vaza para o próximo
})
