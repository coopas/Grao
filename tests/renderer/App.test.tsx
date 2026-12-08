import { expect, test, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = { window: { titleBar: () => Promise.resolve() } }
})

vi.mock('../../src/renderer/screens/Inicio', () => ({ Inicio: () => <h1>Tela de início</h1> }))
vi.mock('../../src/renderer/screens/Lancamentos', () => ({ Lancamentos: () => null }))
vi.mock('../../src/renderer/screens/Contas', () => ({ Contas: () => null }))
vi.mock('../../src/renderer/screens/Configuracoes', () => ({ Configuracoes: () => null }))
vi.mock('../../src/renderer/ui/Sidebar', () => ({ Sidebar: () => <nav /> }))
vi.mock('../../src/renderer/features/transaction-form/QuickEntry', () => ({ QuickEntry: () => null }))
vi.mock('../../src/renderer/features/settings/motionPref', () => ({ SavedMotionPref: () => null }))

import { App } from '../../src/renderer/App'

test('a casca não tem Nino no canto: ele só aparece nas telas que o convidam', async () => {
  const { container } = render(<App />)
  await screen.findByRole('heading', { name: 'Tela de início' })
  expect(screen.queryByRole('img', { name: 'Nino' })).not.toBeInTheDocument()
  expect(container.querySelector('main img, main [data-nino], main [class*="corner"]')).toBeNull()
})
