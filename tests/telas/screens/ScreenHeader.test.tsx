import { expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ScreenHeader } from '../../../src/renderer/screens/ScreenHeader'

test('no PC o cabeçalho da tela tem o "Lançar"; no celular não (ele fica no meio da barra de baixo)', () => {
  const { unmount } = render(<ScreenHeader title="Contas" />)
  expect(screen.getByRole('button', { name: 'Lançar' })).toBeInTheDocument()
  unmount()

  const original = window.matchMedia
  window.matchMedia = vi.fn((q: string) => ({ matches: q.includes('max-width: 720px'), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  try {
    render(<ScreenHeader title="Contas" actions={<button type="button">Nova conta</button>} />)
    expect(screen.queryByRole('button', { name: 'Lançar' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nova conta' })).toBeInTheDocument()
  } finally {
    window.matchMedia = original
  }
})
