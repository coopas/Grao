import { expect, test } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MOTION_MIRROR_KEY, MotionPrefsProvider, useMotionPrefs } from '../../../src/renderer/ui/motion'

function Toggle() {
  const { reduceMotion, setReduceMotion } = useMotionPrefs()
  return (
    <button type="button" onClick={() => setReduceMotion(!reduceMotion)}>
      alternar
    </button>
  )
}

test('a raiz do documento acompanha o ajuste "Reduzir movimento"', async () => {
  const { unmount } = render(
    <MotionPrefsProvider>
      <Toggle />
    </MotionPrefsProvider>
  )
  const root = document.documentElement
  expect(root).not.toHaveAttribute('data-reduced-motion')

  await userEvent.click(screen.getByRole('button', { name: 'alternar' }))
  expect(root).toHaveAttribute('data-reduced-motion', 'true')

  await userEvent.click(screen.getByRole('button', { name: 'alternar' }))
  expect(root).not.toHaveAttribute('data-reduced-motion')
  act(() => unmount())
})

test('com o espelho salvo, a raiz já abre com movimento reduzido no primeiro render', () => {
  localStorage.setItem(MOTION_MIRROR_KEY, 'true')
  const { unmount } = render(
    <MotionPrefsProvider>
      <Toggle />
    </MotionPrefsProvider>
  )
  expect(document.documentElement).toHaveAttribute('data-reduced-motion', 'true')
  act(() => unmount())
  delete document.documentElement.dataset.reducedMotion
})

test('mudar o ajuste atualiza o espelho', async () => {
  const { unmount } = render(
    <MotionPrefsProvider>
      <Toggle />
    </MotionPrefsProvider>
  )
  await userEvent.click(screen.getByRole('button', { name: 'alternar' }))
  expect(localStorage.getItem(MOTION_MIRROR_KEY)).toBe('true')
  await userEvent.click(screen.getByRole('button', { name: 'alternar' }))
  expect(localStorage.getItem(MOTION_MIRROR_KEY)).toBe('false')
  act(() => unmount())
})
