import { expect, test } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MotionPrefsProvider, useMotionPrefs } from '../../src/renderer/ui/motion'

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
