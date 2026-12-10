import { expect, test, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'

vi.hoisted(() => {
  ;(window as unknown as { grao: unknown }).grao = { window: { titleBar: () => Promise.resolve() } }
})

vi.mock('../../src/renderer/screens/Inicio', () => ({ Inicio: () => <h1>Tela de início</h1> }))
vi.mock('../../src/renderer/screens/Lancamentos', () => ({ Lancamentos: () => <h1>Tela de lançamentos</h1> }))
vi.mock('../../src/renderer/screens/Contas', () => ({ Contas: () => null }))
vi.mock('../../src/renderer/screens/Configuracoes', () => ({ Configuracoes: () => null }))
vi.mock('../../src/renderer/ui/Sidebar', () => ({ Sidebar: () => <nav /> }))
vi.mock('../../src/renderer/features/transaction-form/QuickEntry', () => ({ QuickEntry: () => null }))
vi.mock('../../src/renderer/features/settings/motionPref', () => ({ SavedMotionPref: () => null }))
vi.mock('../../src/renderer/features/settings/themePref', () => ({ SavedThemePref: () => null }))

import { App } from '../../src/renderer/App'
import { go } from '../../src/renderer/nav'

test('a casca não tem Nino no canto: ele só aparece nas telas que o convidam', async () => {
  const { container } = render(<App />)
  await screen.findByRole('heading', { name: 'Tela de início' })
  expect(screen.queryByRole('img', { name: 'Nino' })).not.toBeInTheDocument()
  expect(container.querySelector('main img, main [data-nino], main [class*="corner"]')).toBeNull()
})

test('trocar de tela volta a rolagem do conteúdo para o alto', async () => {
  const { container } = render(<App />)
  await screen.findByRole('heading', { name: 'Tela de início' })
  const scroll = container.querySelector('main > div') as HTMLDivElement
  scroll.scrollTop = 640
  expect(scroll.scrollTop).toBe(640)
  act(() => go('lancamentos'))
  await screen.findByRole('heading', { name: 'Tela de lançamentos' })
  expect(scroll.scrollTop).toBe(0)
  act(() => go('inicio'))
})
